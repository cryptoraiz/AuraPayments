import { ethers } from 'ethers';
import {
  UNISWAP_V3_ROUTER_ARC,
  UNISWAP_V3_QUOTER_ARC,
} from '../config/constants';
import { getTokenBySymbol } from '../config/tokens';
import { ERC20_ABI } from './abis';
import { toRaw } from './chainUtils';

const ARC_RPC_URLS = [
  'https://rpc.mainnet.arc.io',
  'https://5042.rpc.thirdweb.com'
];

const USDC_ARC = '0x3600000000000000000000000000000000000000';

const QUOTER_ABI = [
  'function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) external returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
  'function quoteExactInput(bytes path, uint256 amountIn) external returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)'
];

const SWAP_ROUTER_ABI = [
  'function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96)) external payable returns (uint256 amountOut)',
  'function exactInput((bytes path, address recipient, uint256 amountIn, uint256 amountOutMinimum)) external payable returns (uint256 amountOut)'
];

function getProvider() {
  return new ethers.JsonRpcProvider(ARC_RPC_URLS[0]);
}

function encodePath(tokens, fees) {
  let path = '0x';
  for (let i = 0; i < fees.length; i++) {
    path += tokens[i].slice(2).toLowerCase();
    path += fees[i].toString(16).padStart(6, '0');
  }
  path += tokens[tokens.length - 1].slice(2).toLowerCase();
  return path;
}

/**
 * Fetch direct on-chain quote from Uniswap V3 Quoter on Arc Mainnet
 * Supports single-pool direct quotes and multi-hop routing via USDC
 */
export async function fetchUniswapArcQuote({ tokenIn, tokenOut, amountInRaw, slippage = 0.5 }) {
  if (!tokenIn?.address || !tokenOut?.address || !amountInRaw) return null;

  try {
    const tokenInAddr = ethers.getAddress(tokenIn.address);
    const tokenOutAddr = ethers.getAddress(tokenOut.address);
    const rawIn = BigInt(amountInRaw);

    if (rawIn <= 0n) return null;

    const provider = getProvider();
    const quoterContract = new ethers.Contract(UNISWAP_V3_QUOTER_ARC, QUOTER_ABI, provider);

    // 1. Single-hop: check all standard fee tiers (0.01%, 0.05%, 0.3%, 1%)
    const feeTiers = [100, 500, 3000, 10000];
    const quotePromises = feeTiers.map(async (fee) => {
      try {
        const res = await quoterContract.quoteExactInputSingle.staticCall({
          tokenIn: tokenInAddr,
          tokenOut: tokenOutAddr,
          amountIn: rawIn,
          fee,
          sqrtPriceLimitX96: 0
        });
        const rawOut = res?.[0];
        if (rawOut && rawOut > 0n) {
          return { fee, rawOut };
        }
        return null;
      } catch {
        return null;
      }
    });

    const results = await Promise.all(quotePromises);
    const validQuotes = results.filter(Boolean);

    if (validQuotes.length > 0) {
      validQuotes.sort((a, b) => (b.rawOut > a.rawOut ? 1 : -1));
      const best = validQuotes[0];

      const decimals = tokenOut.decimals || 6;
      const maxDec = decimals <= 6 ? 4 : 8;
      const formatted = parseFloat((Number(best.rawOut) / (10 ** decimals)).toFixed(maxDec)).toString();

      return {
        success: true,
        amountOutRaw: best.rawOut.toString(),
        amountOutFormatted: formatted,
        fee: best.fee,
        priceImpact: (best.fee / 10000).toFixed(2),
        routeString: `Uniswap V3 (${best.fee / 10000}%)`,
        provider: 'uniswap',
        isMultihop: false
      };
    }

    // 2. Multi-hop: route via USDC if no direct pool exists
    const usdcAddr = ethers.getAddress(USDC_ARC);
    if (tokenInAddr !== usdcAddr && tokenOutAddr !== usdcAddr) {
      const hopFeeCombos = [
        [500, 100],
        [100, 500],
        [500, 10000],
        [10000, 500],
        [3000, 100],
        [100, 3000],
        [500, 500]
      ];

      for (const fees of hopFeeCombos) {
        try {
          const path = encodePath([tokenInAddr, usdcAddr, tokenOutAddr], fees);
          const res = await quoterContract.quoteExactInput.staticCall(path, rawIn);
          const rawOut = res?.[0];
          if (rawOut && rawOut > 0n) {
            const decimals = tokenOut.decimals || 6;
            const maxDec = decimals <= 6 ? 4 : 8;
            const formatted = parseFloat((Number(rawOut) / (10 ** decimals)).toFixed(maxDec)).toString();
            return {
              success: true,
              amountOutRaw: rawOut.toString(),
              amountOutFormatted: formatted,
              path,
              priceImpact: ((fees[0] + fees[1]) / 10000).toFixed(2),
              routeString: 'Uniswap V3 (Multi-hop via USDC)',
              provider: 'uniswap',
              isMultihop: true
            };
          }
        } catch {
          // Continue to next combination
        }
      }
    }

    return null;
  } catch (err) {
    console.warn('[fetchUniswapArcQuote Error]', err);
    return null;
  }
}

/**
 * Check if the user has approved enough token allowance for Uniswap Router
 */
export async function getUniswapAllowance(tokenAddress, ownerAddress) {
  if (!tokenAddress || !ownerAddress) return 0n;
  try {
    const provider = getProvider();
    const tokenContract = new ethers.Contract(tokenAddress, ERC20_ABI, provider);
    const allowance = await tokenContract.allowance(ownerAddress, UNISWAP_V3_ROUTER_ARC);
    return BigInt(allowance.toString());
  } catch {
    return 0n;
  }
}

/**
 * Build approve transaction for Uniswap Router
 */
export function buildUniswapApproveTx(tokenAddress, amountRaw) {
  const iface = new ethers.Interface(ERC20_ABI);
  // Default to max uint256 or exact amount
  const data = iface.encodeFunctionData('approve', [
    UNISWAP_V3_ROUTER_ARC,
    amountRaw ? BigInt(amountRaw) : ethers.MaxUint256
  ]);
  return {
    to: tokenAddress,
    data,
    value: '0x0'
  };
}

/**
 * Build swap transaction calldata for SwapRouter02 on Arc Mainnet
 */
export function buildUniswapSwapTx({
  tokenInAddress,
  tokenOutAddress,
  fee = 500,
  recipient,
  amountInRaw,
  amountOutRaw,
  slippage = 0.5,
  path,
  isMultihop = false
}) {
  const iface = new ethers.Interface(SWAP_ROUTER_ABI);
  const rawIn = BigInt(amountInRaw);
  let minOut = 0n;

  if (amountOutRaw) {
    const rawOut = BigInt(amountOutRaw);
    const slippageBps = BigInt(Math.floor(Number(slippage || 0.5) * 100));
    minOut = (rawOut * (10000n - slippageBps)) / 10000n;
  }

  let data;
  if (isMultihop && path) {
    data = iface.encodeFunctionData('exactInput', [{
      path,
      recipient: ethers.getAddress(recipient),
      amountIn: rawIn,
      amountOutMinimum: minOut
    }]);
  } else {
    data = iface.encodeFunctionData('exactInputSingle', [{
      tokenIn: ethers.getAddress(tokenInAddress),
      tokenOut: ethers.getAddress(tokenOutAddress),
      fee: Number(fee || 500),
      recipient: ethers.getAddress(recipient),
      amountIn: rawIn,
      amountOutMinimum: minOut,
      sqrtPriceLimitX96: 0
    }]);
  }

  return {
    to: UNISWAP_V3_ROUTER_ARC,
    data,
    value: '0x0'
  };
}

const SPOT_PAIR_MAP = {
  EURC: 'EUR-USD',
  CIRBTC: 'BTC-USD',
};

async function fetchSpotRateInUsd(symUpper) {
  const pair = SPOT_PAIR_MAP[symUpper];
  if (!pair) return null;
  try {
    const res = await fetch(`https://api.coinbase.com/v2/prices/${pair}/spot`, {
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return null;
    const json = await res.json();
    const rate = Number(json?.data?.amount);
    return Number.isFinite(rate) && rate > 0 ? rate : null;
  } catch (_) {
    return null;
  }
}

/**
 * Estimates the real USDC-equivalent value of an asset amount using Arc Mainnet Uniswap V3 pools
 * with live Coinbase spot fallback (fail-closed if neither source is available).
 */
export async function estimateAssetValueInUsdc({ symbol, amount, chainId = 5042 }) {
  const numAmt = Number(amount || 0);
  if (!Number.isFinite(numAmt) || numAmt <= 0) {
    return { usdcValue: 0, priced: true, source: 'zero' };
  }

  const symUpper = String(symbol || 'USDC').toUpperCase();
  if (symUpper === 'USDC' || symUpper === 'USDT') {
    return { usdcValue: numAmt, priced: true, source: '1:1' };
  }

  if (Number(chainId) === 5042) {
    const tokenIn = getTokenBySymbol(symUpper, 5042);
    const usdcOut = getTokenBySymbol('USDC', 5042);
    if (tokenIn?.address && usdcOut?.address) {
      const rawIn = toRaw(numAmt, tokenIn.decimals || 6);
      const quote = await fetchUniswapArcQuote({
        tokenIn,
        tokenOut: usdcOut,
        amountInRaw: rawIn,
        slippage: 0.5,
      });
      const quotedOut = Number(quote?.amountOutFormatted || 0);
      if (Number.isFinite(quotedOut) && quotedOut > 0) {
        return { usdcValue: quotedOut, priced: true, source: 'uniswap_arc' };
      }
    }
  }

  const spotRate = await fetchSpotRateInUsd(symUpper);
  if (spotRate !== null) {
    return { usdcValue: numAmt * spotRate, priced: true, source: 'spot' };
  }

  return { usdcValue: null, priced: false, source: 'unavailable' };
}

/**
 * Fetches 1-unit USDC reference prices for non-USD supported tokens on the active network.
 */
export async function fetchLiveTokenUsdRates(chainId = 5042) {
  const [eurcRes, cirbtcRes] = await Promise.all([
    estimateAssetValueInUsdc({ symbol: 'EURC', amount: 1, chainId }),
    estimateAssetValueInUsdc({ symbol: 'cirBTC', amount: 0.001, chainId }),
  ]);

  return {
    USDC: 1,
    USDT: 1,
    EURC: eurcRes?.priced && eurcRes.usdcValue > 0 ? eurcRes.usdcValue : null,
    cirBTC: cirbtcRes?.priced && cirbtcRes.usdcValue > 0 ? cirbtcRes.usdcValue * 1000 : null,
  };
}
