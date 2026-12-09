import { ethers } from 'ethers';
import { getTokenBySymbol } from '../config/tokens';
import { ERC20_ABI } from './abis';
import { ensureWalletChain, waitForReceipt } from './chainUtils';
import {
  fetchUniswapArcQuote,
  getUniswapAllowance,
  buildUniswapApproveTx,
  buildUniswapSwapTx,
} from './uniswapArc';

const SESSION_STORAGE_PREFIX = 'aura_circle_agent_session_v1_';

const ARC_RPCS = {
  5042: ['https://rpc.mainnet.arc.io', 'https://5042.rpc.thirdweb.com'],
  5042002: ['https://rpc.testnet.arc.io', 'https://arc-testnet-rpc.publicnode.com', 'https://5042002.rpc.thirdweb.com'],
};

export function getArcRpcUrls(chainId = 5042) {
  return ARC_RPCS[Number(chainId)] || ARC_RPCS[5042];
}

export function getArcRpcProvider(chainId = 5042) {
  const urls = getArcRpcUrls(chainId);
  return new ethers.JsonRpcProvider(urls[0], Number(chainId), { staticNetwork: true });
}

function getSessionKey(ownerAddress) {
  if (!ownerAddress) return null;
  return `${SESSION_STORAGE_PREFIX}${ownerAddress.toLowerCase()}`;
}

export function buildAgentSessionMessage({ ownerAddress, timestamp }) {
  const checksum = ethers.getAddress(ownerAddress);
  return [
    'Aura Payments — Agent Session',
    `Wallet: ${checksum}`,
    `Timestamp: ${Number(timestamp)}`,
  ].join('\n');
}

export function getCachedAgentSession(ownerAddress, chainId = null) {
  if (typeof window === 'undefined' || !ownerAddress) return null;
  try {
    const raw = sessionStorage.getItem(getSessionKey(ownerAddress));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.sessionToken || !parsed?.address || !parsed?.expiresAt) return null;
    if (Date.now() > Number(parsed.expiresAt) - 30_000) {
      sessionStorage.removeItem(getSessionKey(ownerAddress));
      return null;
    }
    if (chainId && parsed.chainId && Number(parsed.chainId) !== Number(chainId)) {
      return null;
    }
    return parsed;
  } catch (_) {
    return null;
  }
}

export function saveCachedAgentSession(ownerAddress, sessionData) {
  if (typeof window === 'undefined' || !ownerAddress || !sessionData?.sessionToken) return;
  try {
    sessionStorage.setItem(getSessionKey(ownerAddress), JSON.stringify(sessionData));
  } catch (_) {}
}

export function clearCachedAgentSession(ownerAddress) {
  if (typeof window === 'undefined' || !ownerAddress) return;
  try {
    sessionStorage.removeItem(getSessionKey(ownerAddress));
  } catch (_) {}
}

async function postAgentWalletApi(payload) {
  const res = await fetch('/api/agent/wallet', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.success === false) {
    const err = new Error(data?.error || `Agent Wallet request failed (${res.status})`);
    err.status = res.status;
    err.configured = data?.configured !== false;
    throw err;
  }
  return data;
}

/**
 * Checks whether the connected Main Wallet already has a Circle Developer-Controlled Agent Wallet.
 */
export async function fetchCircleAgentStatus(ownerAddress, chainId = 5042) {
  if (!ownerAddress) {
    return { configured: true, exists: false, agentAddress: null };
  }
  try {
    return await postAgentWalletApi({
      action: 'status',
      ownerAddress,
      chainId,
    });
  } catch (err) {
    return {
      configured: err?.configured !== false,
      exists: false,
      agentAddress: null,
      error: err?.message,
    };
  }
}

/**
 * Requests a single EIP-191 signature from the connected Main Wallet to unlock a 24h zero-popup Circle Agent session.
 */
export async function authorizeCircleAgentSession({ ownerAddress, chainId = 5042 }) {
  if (!ownerAddress) throw new Error('Connect your Main Wallet first.');
  if (typeof window === 'undefined' || !window.ethereum) {
    throw new Error('Wallet extension not detected.');
  }

  const checksum = ethers.getAddress(ownerAddress);
  const timestamp = Date.now();
  const message = buildAgentSessionMessage({ ownerAddress: checksum, timestamp });
  const msgHex = ethers.hexlify(ethers.toUtf8Bytes(message));

  const signature = await window.ethereum.request({
    method: 'personal_sign',
    params: [msgHex, checksum],
  });

  const res = await postAgentWalletApi({
    action: 'session',
    ownerAddress: checksum,
    chainId,
    signature,
    timestamp,
  });

  if (res.exists && res.agentAddress) {
    saveCachedAgentSession(checksum, {
      sessionToken: res.sessionToken,
      expiresAt: res.expiresAt,
      address: res.agentAddress,
      chainId: Number(chainId),
    });
  }

  return res;
}

/**
 * Provisions (or retrieves) the user's cloud Circle Developer-Controlled Agent Wallet on Arc.
 */
export async function createCircleAgentWallet({ ownerAddress, chainId = 5042, sessionToken = null }) {
  if (!ownerAddress) throw new Error('Connect your Main Wallet first.');
  const checksum = ethers.getAddress(ownerAddress);

  let activeToken = sessionToken;
  if (!activeToken) {
    const auth = await authorizeCircleAgentSession({ ownerAddress: checksum, chainId });
    activeToken = auth.sessionToken;
  }

  const created = await postAgentWalletApi({
    action: 'create',
    ownerAddress: checksum,
    chainId,
    sessionToken: activeToken,
  });

  const sessionObj = {
    sessionToken: created.sessionToken,
    expiresAt: created.expiresAt,
    address: created.agentAddress,
    chainId: Number(chainId),
  };
  saveCachedAgentSession(checksum, sessionObj);
  return sessionObj;
}

/**
 * Sends a zero-popup contract execution through the authenticated Circle Agent Wallet.
 */
export async function executeCircleContractTx({
  ownerAddress,
  chainId = 5042,
  sessionToken,
  contractAddress,
  callData,
  valueWei = '0',
}) {
  if (!ownerAddress || !sessionToken) {
    throw new Error('Agent session locked. Please authorize with one click.');
  }

  const res = await postAgentWalletApi({
    action: 'execute',
    ownerAddress,
    chainId,
    sessionToken,
    contractAddress,
    callData,
    valueWei: String(valueWei || '0'),
  });

  if (!res?.txHash) {
    throw new Error('Circle did not return an on-chain transaction hash.');
  }
  return res;
}

/**
 * Fetches live native USDC + supported ERC-20 balances held by the Agent Wallet on the active Arc network.
 * Automatically fails over across configured RPC endpoints if any node rate-limits (HTTP 429) or errors.
 */
export async function fetchAgentBalances(agentAddress, chainId = 5042) {
  const empty = { USDC: 0, EURC: 0, cirBTC: 0, USDT: 0 };
  if (!agentAddress) return empty;

  const eurc = getTokenBySymbol('EURC', chainId);
  const cirbtc = getTokenBySymbol('cirBTC', chainId);
  const usdt = Number(chainId) === 5042002 ? getTokenBySymbol('USDT', chainId) : null;
  const rpcUrls = getArcRpcUrls(chainId);

  const readErc20 = async (provider, token) => {
    if (!token?.address) return 0;
    try {
      const c = new ethers.Contract(token.address, ERC20_ABI, provider);
      const raw = await c.balanceOf(agentAddress);
      return Number(ethers.formatUnits(raw, token.decimals || 6));
    } catch (_) {
      return 0;
    }
  };

  for (const url of rpcUrls) {
    try {
      const provider = new ethers.JsonRpcProvider(url, Number(chainId), { staticNetwork: true });
      const [nativeWei, eurcBal, cirbtcBal, usdtBal] = await Promise.all([
        provider.getBalance(agentAddress),
        readErc20(provider, eurc),
        readErc20(provider, cirbtc),
        readErc20(provider, usdt),
      ]);

      return {
        USDC: Number(ethers.formatEther(nativeWei)),
        EURC: eurcBal,
        cirBTC: cirbtcBal,
        USDT: usdtBal,
      };
    } catch (_) {
      // Try next healthy RPC node if this one rate-limited or timed out
    }
  }

  return empty;
}

/**
 * Sends USDC (native) or ERC-20 token (EURC, cirBTC, USDT) from the connected Main Wallet into the Circle Agent Wallet.
 */
export async function fundAgentFromMainWallet({
  mainAddress,
  agentAddress,
  amountUsdc,
  amount,
  tokenSymbol = 'USDC',
  chainId = 5042,
  switchChainAsync,
}) {
  if (!mainAddress || !agentAddress) throw new Error('Wallet addresses are required.');
  const rawAmt = amount !== undefined ? amount : amountUsdc;
  const num = Number(rawAmt);
  if (!Number.isFinite(num) || num <= 0) throw new Error('Enter a valid amount.');

  await ensureWalletChain(chainId, switchChainAsync);

  const symUpper = String(tokenSymbol || 'USDC').toUpperCase();
  let txHash;

  if (symUpper === 'USDC') {
    const wei = ethers.parseEther(num.toFixed(6));
    txHash = await window.ethereum.request({
      method: 'eth_sendTransaction',
      params: [{
        from: mainAddress,
        to: agentAddress,
        value: '0x' + wei.toString(16),
      }],
    });
  } else {
    const token = getTokenBySymbol(tokenSymbol, chainId);
    if (!token?.address) throw new Error(`Token ${tokenSymbol} is not available on this network.`);
    const decimals = Number(token.decimals || 6);
    const rawUnits = ethers.parseUnits(num.toFixed(decimals), decimals);
    const iface = new ethers.Interface(['function transfer(address to, uint256 value) returns (bool)']);
    const data = iface.encodeFunctionData('transfer', [agentAddress, rawUnits]);

    txHash = await window.ethereum.request({
      method: 'eth_sendTransaction',
      params: [{
        from: mainAddress,
        to: token.address,
        data,
      }],
    });
  }

  await waitForReceipt(txHash);
  return txHash;
}

/**
 * Executes a zero-popup Uniswap V3 swap via the Circle Developer-Controlled Agent Wallet on Arc Mainnet.
 */
export async function executeAgentUniswapSwap({
  ownerAddress,
  agentAddress,
  sessionToken,
  chainId = 5042,
  tokenIn,
  tokenOut,
  rawIn,
  onLog,
}) {
  const provider = getArcRpcProvider(chainId);

  const quote = await fetchUniswapArcQuote({
    tokenIn,
    tokenOut,
    amountInRaw: rawIn,
    slippage: 0.5,
  });
  const calculatedOut = quote?.amountOutFormatted || '';

  const currentAllowance = await getUniswapAllowance(tokenIn.address, agentAddress);
  if (currentAllowance < BigInt(rawIn)) {
    onLog?.(`[AUTONOMOUS] Approving ${tokenIn.symbol} allowance via Circle Agent Wallet...`);
    const approveTx = buildUniswapApproveTx(tokenIn.address, rawIn);
    const approveRes = await executeCircleContractTx({
      ownerAddress,
      chainId,
      sessionToken,
      contractAddress: approveTx.to,
      callData: approveTx.data,
      valueWei: '0',
    });
    onLog?.(`[TX] Approval broadcasted: ${approveRes.txHash.slice(0, 10)}...`);
    await provider.waitForTransaction(approveRes.txHash, 1, 25000);
    onLog?.(`[TX] Allowance confirmed on-chain ✅`);
  }

  onLog?.(`[AUTONOMOUS] Executing swap via Circle Wallet + SwapRouter02 (zero-popup)...`);
  const swapTx = buildUniswapSwapTx({
    tokenInAddress: tokenIn.address,
    tokenOutAddress: tokenOut.address,
    fee: quote?.fee || 500,
    recipient: agentAddress,
    amountInRaw: rawIn,
    amountOutRaw: quote?.amountOutRaw,
    slippage: 0.5,
    path: quote?.path,
    isMultihop: quote?.isMultihop,
  });

  const swapRes = await executeCircleContractTx({
    ownerAddress,
    chainId,
    sessionToken,
    contractAddress: swapTx.to,
    callData: swapTx.data,
    valueWei: '0',
  });

  onLog?.(`[TX] Swap broadcasted! Hash: ${swapRes.txHash.slice(0, 10)}...${swapRes.txHash.slice(-6)}`);
  onLog?.(`[AUTONOMOUS] Waiting for block finalization on Arc Network...`);

  const receipt = await provider.waitForTransaction(swapRes.txHash, 1, 30000);
  if (receipt && receipt.status === 0) {
    throw new Error('Autonomous swap reverted on-chain.');
  }

  return {
    txHash: swapRes.txHash,
    calculatedOut,
  };
}

/**
 * Returns a CCTP-compatible tx executor backed by Circle Developer-Controlled Wallets.
 */
export function createCircleAgentCctpExecutor({ ownerAddress, agentAddress, sessionToken }) {
  return {
    senderAddress: agentAddress,
    executeTx: async ({ chainId, to, data, value = '0' }) => {
      const res = await executeCircleContractTx({
        ownerAddress,
        chainId,
        sessionToken,
        contractAddress: to,
        callData: data,
        valueWei: value || '0',
      });
      return res.txHash;
    },
  };
}

/**
 * Withdraws a specific token+amount OR sweeps all ERC-20 tokens and remaining USDC from the Circle Agent Wallet to Main Wallet.
 */
export async function withdrawAgentToMainWallet({
  ownerAddress,
  sessionToken,
  tokenSymbol = null,
  amount = null,
  chainId = 5042,
  onLog,
}) {
  if (!ownerAddress || !sessionToken) {
    throw new Error('Authorize your Agent Wallet session first.');
  }
  const msg = tokenSymbol
    ? `[AUTONOMOUS] Withdrawing ${amount} ${tokenSymbol} to Main Wallet via Circle...`
    : '[AUTONOMOUS] Sweeping all tokens and USDC back to Main Wallet via Circle...';
  onLog?.(msg);
  const res = await postAgentWalletApi({
    action: 'withdraw',
    ownerAddress,
    chainId,
    sessionToken,
    ...(tokenSymbol ? { tokenSymbol, amount: String(amount) } : {}),
  });
  return {
    txHashes: res.txHashes || [],
    primaryTxHash: res.primaryTxHash || '',
    summary: res.summary || 'Funds',
  };
}
