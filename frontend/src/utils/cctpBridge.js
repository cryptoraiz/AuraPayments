import { encodeFunctionData, getAddress } from 'viem';
import { ERC20_ABI } from './abis';
import { BRIDGE_FEE } from '../config/constants';
import { CHAINS } from '../config/chains';
import { getTokenBySymbol } from '../config/tokens';
import { createAgentCircleAdapter } from '../config/circleKit';
import { saveTrade, savePendingBridge, clearPendingBridge, updateTradeByHash } from './localStorage';
import { ensureWalletChain } from './chainUtils';

// CCTP v2 Arc Testnet Contracts
const TOKEN_MESSENGER_V2 = '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA';
const MESSAGE_TRANSMITTER_V2 = '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275';

// Official CCTP V2 Mainnet Contract Deployments (Shared across EVM chains)
const CCTP_V2_MAINNET_MESSENGER = '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d';
const CCTP_V2_MAINNET_TRANSMITTER = '0x81D40F21F12A8F0E3252Bccb954D722d4c464B64';

const DEPOSIT_FOR_BURN_ABI = [{
  name: 'depositForBurn',
  type: 'function',
  inputs: [
    { name: 'amount', type: 'uint256' },
    { name: 'destinationDomain', type: 'uint32' },
    { name: 'mintRecipient', type: 'bytes32' },
    { name: 'burnToken', type: 'address' },
    { name: 'destinationCaller', type: 'bytes32' },
    { name: 'maxFee', type: 'uint256' },
    { name: 'minFinalityThreshold', type: 'uint32' },
  ],
}];

const APPROVE_ABI = [{
  name: 'approve',
  type: 'function',
  inputs: [
    { name: 'spender', type: 'address' },
    { name: 'amount', type: 'uint256' },
  ],
}];

const RECEIVE_MESSAGE_ABI = [{
  name: 'receiveMessage',
  type: 'function',
  inputs: [
    { name: 'message', type: 'bytes' },
    { name: 'attestation', type: 'bytes' },
  ],
}];

export const CHAIN_DOMAIN_MAP = {
  // Testnet
  5042002: 26,  // Arc Testnet
  11155111: 0,  // Ethereum Sepolia
  84532: 6,     // Base Sepolia
  421614: 3,    // Arbitrum Sepolia
  11155420: 2,  // Optimism Sepolia
  // Mainnet
  5042: 26,     // Arc Mainnet
  1: 0,         // Ethereum Mainnet
  10: 2,        // Optimism Mainnet
  42161: 3,     // Arbitrum One
  8453: 6,      // Base Mainnet
  137: 7,       // Polygon PoS
};

export const CHAIN_MESSENGER_MAP = {
  11155111: '0x9f3B8679c73C2Fef8b59B4f3444d4e156fb70AA5',
  84532: '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA',
  421614: '0x9f3B8679c73C2Fef8b59B4f3444d4e156fb70AA5',
  11155420: '0x9f3B8679c73C2Fef8b59B4f3444d4e156fb70AA5',
  5042002: TOKEN_MESSENGER_V2,
  5042: CCTP_V2_MAINNET_MESSENGER,
  8453: CCTP_V2_MAINNET_MESSENGER,
  42161: CCTP_V2_MAINNET_MESSENGER,
  10: CCTP_V2_MAINNET_MESSENGER,
  1: CCTP_V2_MAINNET_MESSENGER,
  137: CCTP_V2_MAINNET_MESSENGER,
};

export const CHAIN_TRANSMITTER_MAP = {
  11155111: MESSAGE_TRANSMITTER_V2,
  84532: MESSAGE_TRANSMITTER_V2,
  421614: MESSAGE_TRANSMITTER_V2,
  11155420: MESSAGE_TRANSMITTER_V2,
  64165: MESSAGE_TRANSMITTER_V2,
  5042002: MESSAGE_TRANSMITTER_V2,
  5042: CCTP_V2_MAINNET_TRANSMITTER,
  8453: CCTP_V2_MAINNET_TRANSMITTER,
  42161: CCTP_V2_MAINNET_TRANSMITTER,
  10: CCTP_V2_MAINNET_TRANSMITTER,
  1: CCTP_V2_MAINNET_TRANSMITTER,
  137: CCTP_V2_MAINNET_TRANSMITTER,
};

const MAINNET_CHAIN_IDS = new Set([5042, 1, 8453, 42161, 10, 137]);

function addressToBytes32(address) {
  return '0x' + address.replace('0x', '').toLowerCase().padStart(64, '0');
}

function encodeDepositForBurn(amount, destinationDomain, mintRecipient, burnToken, maxFee = 0n, minFinalityThreshold = 1000) {
  return encodeFunctionData({
    abi: DEPOSIT_FOR_BURN_ABI,
    functionName: 'depositForBurn',
    args: [
      BigInt(amount),
      destinationDomain,
      mintRecipient,
      getAddress(burnToken),
      '0x' + '0'.repeat(64),
      BigInt(maxFee),
      minFinalityThreshold,
    ],
  });
}

function encodeApprove(spender, amount) {
  return encodeFunctionData({
    abi: APPROVE_ABI,
    functionName: 'approve',
    args: [getAddress(spender), BigInt(amount)],
  });
}

function encodeReceiveMessage(messageHex, attestationHex) {
  return encodeFunctionData({
    abi: RECEIVE_MESSAGE_ABI,
    functionName: 'receiveMessage',
    args: [messageHex, attestationHex],
  });
}

const DEST_RPC_MAP = {
  5042: 'https://rpc.mainnet.arc.io',
  8453: 'https://mainnet.base.org',
  42161: 'https://arb1.arbitrum.io/rpc',
  10: 'https://mainnet.optimism.io',
  1: 'https://ethereum-rpc.publicnode.com',
  137: 'https://polygon-bor-rpc.publicnode.com',
  5042002: 'https://rpc.testnet.arc.io',
  84532: 'https://sepolia.base.org',
  421614: 'https://sepolia-rollup.arbitrum.io/rpc',
  11155420: 'https://sepolia.optimism.io',
  11155111: 'https://ethereum-sepolia-rpc.publicnode.com',
};

const CHAIN_RPC_FALLBACKS = {
  5042: ['https://rpc.mainnet.arc.io', 'https://5042.rpc.thirdweb.com'],
  8453: ['https://mainnet.base.org', 'https://base-rpc.publicnode.com'],
  42161: ['https://arb1.arbitrum.io/rpc', 'https://arbitrum-one-rpc.publicnode.com'],
  10: ['https://mainnet.optimism.io', 'https://optimism-rpc.publicnode.com'],
  1: ['https://ethereum-rpc.publicnode.com', 'https://1rpc.io/eth'],
  137: ['https://polygon-bor-rpc.publicnode.com', 'https://1rpc.io/matic'],
  5042002: ['https://rpc.testnet.arc.io', 'https://arc-testnet-rpc.publicnode.com'],
  84532: ['https://sepolia.base.org', 'https://base-sepolia-rpc.publicnode.com'],
  421614: ['https://sepolia-rollup.arbitrum.io/rpc', 'https://arbitrum-sepolia-rpc.publicnode.com'],
  11155420: ['https://sepolia.optimism.io', 'https://optimism-sepolia-rpc.publicnode.com'],
  11155111: ['https://ethereum-sepolia-rpc.publicnode.com'],
};

/**
 * Reads an ERC-20 token balance directly via CORS-enabled public RPCs without switching the user wallet network.
 */
export async function fetchChainErc20Balance(chainId, tokenAddress, userAddress, decimals = 6) {
  if (!chainId || !tokenAddress || !userAddress) return null;
  const rpcs = CHAIN_RPC_FALLBACKS[Number(chainId)] || [DEST_RPC_MAP[Number(chainId)]].filter(Boolean);
  if (rpcs.length === 0) return null;

  const callData = encodeFunctionData({
    abi: ERC20_ABI,
    functionName: 'balanceOf',
    args: [getAddress(userAddress)],
  });

  for (const rpcUrl of rpcs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2800);
    try {
      const res = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'eth_call',
          params: [{ to: getAddress(tokenAddress), data: callData }, 'latest'],
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      const json = await res.json();
      if (!json?.result || json.error) continue;
      const raw = BigInt(json.result);
      const formatted = Number(raw) / (10 ** decimals);
      return { raw, formatted };
    } catch (_) {
      clearTimeout(timer);
    }
  }
  return null;
}

/**
 * Fetches the user's USDC balances across all supported source networks (excluding Arc) for inbound bridge checks.
 */
export async function fetchExternalUsdcBalances(userAddress, isTestnet = false) {
  if (!userAddress) return {};
  const externalChains = CHAINS.filter((c) => c.isTestnet === isTestnet && c.id !== 5042 && c.id !== 5042002);
  const results = await Promise.all(
    externalChains.map(async (c) => {
      const tok = getTokenBySymbol('USDC', c.id);
      if (!tok?.address) return [c.name, null];
      const bal = await fetchChainErc20Balance(c.id, tok.address, userAddress, tok.decimals ?? 6);
      return [c.name, bal ? bal.formatted : null];
    })
  );
  const out = {};
  for (const [name, val] of results) {
    if (typeof val === 'number' && Number.isFinite(val)) {
      out[name] = val;
    }
  }
  return out;
}

async function waitForTxReceipt(hash, rpcProvider = null, attempts = 90) {
  for (let i = 0; i < attempts; i++) {
    try {
      const receipt = rpcProvider
        ? await rpcProvider.getTransactionReceipt(hash)
        : await window.ethereum.request({
            method: 'eth_getTransactionReceipt',
            params: [hash],
          });
      if (receipt) {
        const failed = typeof receipt.status === 'number'
          ? receipt.status === 0
          : parseInt(receipt.status, 16) === 0;
        if (failed) throw new Error('Transaction reverted on chain.');
        return;
      }
    } catch (err) {
      if (err.message?.includes('reverted') || err.message?.includes('revertida')) throw err;
    }
    await new Promise(r => setTimeout(r, 2000));
  }
  throw new Error('Timeout waiting for transaction confirmation.');
}

async function getCctpFastTransferParams(fromChainId, toChainId, rawAmount) {
  const isMainnet = MAINNET_CHAIN_IDS.has(fromChainId);
  const srcDomain = CHAIN_DOMAIN_MAP[fromChainId] ?? 26;
  const dstDomain = CHAIN_DOMAIN_MAP[toChainId] ?? 6;
  const baseUrl = isMainnet ? 'https://iris-api.circle.com' : 'https://iris-api-sandbox.circle.com';

  let maxFee = 0n;
  const minFinalityThreshold = 1000;

  try {
    const res = await fetch(`${baseUrl}/v2/burn/USDC/fees/${srcDomain}/${dstDomain}`);
    if (res.ok) {
      const data = await res.json();
      const fastTier = Array.isArray(data) ? data.find(t => t.finalityThreshold === 1000) : null;
      if (fastTier && typeof fastTier.minimumFee === 'number' && fastTier.minimumFee > 0) {
        const multiplier = BigInt(Math.ceil(fastTier.minimumFee * 1500));
        maxFee = (BigInt(rawAmount) * multiplier) / 10000000n;
        if (maxFee === 0n && fastTier.minimumFee > 0) maxFee = 100n;
      }
    }
  } catch (err) {
    console.warn('[CCTP Fast Transfer] Failed to fetch fee, using fallback:', err);
    maxFee = BigInt(rawAmount) / 10000n;
  }

  return { maxFee, minFinalityThreshold };
}

async function pollAttestation(txHash, fromChainId, onProgress = null, maxAttempts = 360) {
  const isMainnet = MAINNET_CHAIN_IDS.has(fromChainId);
  const primaryDomain = CHAIN_DOMAIN_MAP[fromChainId] ?? 26;
  const baseUrl = isMainnet ? 'https://iris-api.circle.com' : 'https://iris-api-sandbox.circle.com';
  const candidateDomains = [primaryDomain, 26, 6, 0, 3, 2, 7].filter((v, i, a) => a.indexOf(v) === i);

  const startTime = Date.now();
  for (let i = 0; i < maxAttempts; i++) {
    if (i > 0) await new Promise(r => setTimeout(r, 3500));
    const elapsedSec = Math.floor((Date.now() - startTime) / 1000);
    const timeStr = `${Math.floor(elapsedSec / 60).toString().padStart(2, '0')}:${(elapsedSec % 60).toString().padStart(2, '0')}`;

    for (const domain of candidateDomains) {
      try {
        const res = await fetch(`${baseUrl}/v2/messages/${domain}?transactionHash=${txHash}`);
        if (!res.ok) continue;
        const data = await res.json();
        const msg = data?.messages?.[0];
        if (msg?.status === 'complete' && msg?.attestation && msg?.message) {
          onProgress?.({ status: 'complete', timeStr, elapsedSec });
          return { attestation: msg.attestation, message: msg.message };
        } else if (msg) {
          onProgress?.({ status: msg?.status || 'pending_confirmations', timeStr, elapsedSec });
          break;
        }
      } catch (_) {}
    }
    onProgress?.({ status: 'connecting', timeStr, elapsedSec });
  }
  throw new Error('Circle verification timeout. The transaction is still being validated on-chain. You can safely retry or resume anytime.');
}

async function estimateGasWithBuffer(txParams, fallbackHex = '0x493E0') {
  try {
    const estGas = await window.ethereum.request({ method: 'eth_estimateGas', params: [txParams] });
    if (estGas) return '0x' + ((BigInt(estGas) * 125n) / 100n).toString(16);
  } catch (_) {}
  return fallbackHex;
}

/**
 * Shared Circle CCTP V2 cross-chain bridge execution flow used by both BridgeModal and Autonomous AI Mode.
 */
export async function executeCctpBridge({
  amount,
  fromChain,
  toChain,
  token,
  userAddress,
  receiverAddress,
  agentPrivateKey = null,
  agentExecutor = null,
  existingBurnHash = null,
  switchChainAsync,
  onStep,
  onLog,
  onBurnHash,
  onReceiveHash,
  onAttestationProgress,
}) {
  if (!userAddress) throw new Error('Wallet not connected.');
  const fromChainId = fromChain?.id || 5042002;
  const toChainId = toChain?.id || 11155111;

  const { ethers } = await import('ethers');
  let agentSigner = null;
  let srcProvider = null;
  const srcRpc = DEST_RPC_MAP[fromChainId] || fromChain?.rpcUrls?.default?.http?.[0] || 'https://rpc.mainnet.arc.io';
  if (agentExecutor?.senderAddress && typeof agentExecutor.executeTx === 'function') {
    srcProvider = new ethers.JsonRpcProvider(srcRpc);
  } else if (agentPrivateKey) {
    createAgentCircleAdapter(agentPrivateKey);
    srcProvider = new ethers.JsonRpcProvider(srcRpc);
    agentSigner = new ethers.Wallet(agentPrivateKey, srcProvider);
  }
  const hasAutonomousSender = Boolean(agentExecutor || agentSigner);
  const activeSenderAddress = agentExecutor?.senderAddress || agentSigner?.address || userAddress;
  const historyOwnerAddress = receiverAddress || userAddress;

  const srcMessenger = CHAIN_MESSENGER_MAP[fromChainId] || TOKEN_MESSENGER_V2;
  const dstTransmitter = CHAIN_TRANSMITTER_MAP[toChainId] || MESSAGE_TRANSMITTER_V2;
  const destinationDomain = CHAIN_DOMAIN_MAP[toChainId];
  if (destinationDomain === undefined) throw new Error(`Destination network not supported (chainId ${toChainId})`);

  const amtNum = Number(amount || 0);
  const hasFee = BRIDGE_FEE > 0 && amtNum > BRIDGE_FEE;
  const netBridgeAmt = hasFee ? (amtNum - BRIDGE_FEE) : amtNum;

  let activeBurnHash = existingBurnHash || null;
  let finalReceiveHash = '';

  // STEP 0 & 1: APPROVE AND BURN
  if (!activeBurnHash) {
    if (!token || typeof token.decimals !== 'number') throw new Error('Invalid token.');
    const decimals = token.decimals;
    const [intPart, decPart = ''] = String(netBridgeAmt.toFixed(6)).replace(/0+$/, '').split('.');
    const decPadded = (decPart + '0'.repeat(decimals)).slice(0, decimals);
    const rawAmount = (BigInt(intPart) * BigInt(10 ** decimals) + BigInt(decPadded || '0')).toString();

    // Pre-check external ERC-20 balance BEFORE prompting wallet network switch or Approve tx
    if (fromChainId !== 5042 && fromChainId !== 5042002 && !token.isNative) {
      const preflightBal = await fetchChainErc20Balance(fromChainId, token.address, activeSenderAddress, decimals);
      if (preflightBal && preflightBal.raw < BigInt(rawAmount)) {
        const balStr = preflightBal.formatted.toFixed(2);
        throw new Error(
          `Insufficient ${token.symbol || 'USDC'} on ${fromChain?.name || 'source network'} (${balStr} available, ${netBridgeAmt} required).`
        );
      }
    }

    // Ensure browser wallet is on source chain only when signing via extension
    if (!hasAutonomousSender) {
      await ensureWalletChain(fromChainId, switchChainAsync);
    }

    // Check allowance
    let currentAllowance = 0n;
    try {
      const allowanceCallData = encodeFunctionData({
        abi: ERC20_ABI,
        functionName: 'allowance',
        args: [getAddress(activeSenderAddress), getAddress(srcMessenger)],
      });
      const allowanceHex = srcProvider
        ? await srcProvider.call({ to: token.address, data: allowanceCallData })
        : await window.ethereum.request({
            method: 'eth_call',
            params: [{ to: token.address, data: allowanceCallData }, 'latest'],
          });
      if (allowanceHex && allowanceHex !== '0x') currentAllowance = BigInt(allowanceHex);
    } catch (allowanceErr) {
      console.warn('[CCTP Bridge] Allowance check fallback:', allowanceErr);
    }

    if (currentAllowance < BigInt(rawAmount)) {
      onStep?.(0);
      onLog?.(`Approving ${token.symbol || 'USDC'} allowance for Circle TokenMessenger...`);
      const MAX_UINT256_HEX = '0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff';
      const approveData = encodeApprove(srcMessenger, MAX_UINT256_HEX);
      let approveHash;
      if (agentExecutor) {
        approveHash = await agentExecutor.executeTx({
          chainId: fromChainId,
          to: token.address,
          data: approveData,
          value: '0',
        });
      } else if (agentSigner) {
        const estApprove = await srcProvider.estimateGas({
          from: activeSenderAddress,
          to: token.address,
          data: approveData,
        }).catch(() => 120_000n);
        const txRes = await agentSigner.sendTransaction({
          to: token.address,
          data: approveData,
          value: 0n,
          gasLimit: (estApprove * 130n) / 100n,
        });
        approveHash = txRes.hash;
      } else {
        approveHash = await window.ethereum.request({
          method: 'eth_sendTransaction',
          params: [{ from: activeSenderAddress, to: token.address, data: approveData }],
        });
      }
      await waitForTxReceipt(approveHash, srcProvider);
      onLog?.(`Approval confirmed on-chain ✅`);
    }

    onStep?.(1);
    onLog?.(`Executing CCTP Burn (${amount} ${token.symbol || 'USDC'}) on ${fromChain?.name || 'Source'}...`);
    const mintRecipient = addressToBytes32(receiverAddress || userAddress);
    const { maxFee, minFinalityThreshold } = await getCctpFastTransferParams(fromChainId, toChainId, rawAmount);
    const burnData = encodeDepositForBurn(rawAmount, destinationDomain, mintRecipient, token.address, maxFee, minFinalityThreshold);

    if (agentExecutor) {
      activeBurnHash = await agentExecutor.executeTx({
        chainId: fromChainId,
        to: srcMessenger,
        data: burnData,
        value: '0',
      });
    } else if (agentSigner) {
      const estBurn = await srcProvider.estimateGas({
        from: activeSenderAddress,
        to: srcMessenger,
        data: burnData,
      }).catch(() => 300_000n);
      const txRes = await agentSigner.sendTransaction({
        to: srcMessenger,
        data: burnData,
        value: 0n,
        gasLimit: (estBurn * 130n) / 100n,
      });
      activeBurnHash = txRes.hash;
    } else {
      const gasLimitHex = await estimateGasWithBuffer({ from: activeSenderAddress, to: srcMessenger, data: burnData });
      activeBurnHash = await window.ethereum.request({
        method: 'eth_sendTransaction',
        params: [{ from: activeSenderAddress, to: srcMessenger, data: burnData, gas: gasLimitHex }],
      });
    }
    onBurnHash?.(activeBurnHash);
    onLog?.(`Burn broadcasted! Hash: ${activeBurnHash.slice(0, 10)}...${activeBurnHash.slice(-6)}`);
    await waitForTxReceipt(activeBurnHash, srcProvider);

    savePendingBridge({
      burnHash: activeBurnHash,
      fromChainId,
      toChainId,
      fromChainName: fromChain?.name,
      toChainName: toChain?.name,
      amount,
      tokenSymbol: token?.symbol,
      userAddress: historyOwnerAddress,
      receiverAddress: historyOwnerAddress,
      timestamp: Date.now(),
    });

    saveTrade({
      id: activeBurnHash,
      type: 'Bridge',
      status: 'pending_attestation',
      walletAddress: historyOwnerAddress,
      chainId: fromChainId,
      tokenIn: token?.symbol,
      tokenOut: token?.symbol,
      amountIn: amount,
      amountOut: netBridgeAmt,
      fromChain: fromChain?.name,
      toChain: toChain?.name,
      txHash: activeBurnHash,
      hash: activeBurnHash,
    });
  } else {
    onBurnHash?.(activeBurnHash);
  }

  // STEP 2 & 3: FETCH ATTESTATION
  onStep?.(2);
  onLog?.(`Waiting for Circle CCTP attestation...`);
  onAttestationProgress?.({ status: 'pending_confirmations', timeStr: '00:00' });
  const { attestation, message } = await pollAttestation(activeBurnHash, fromChainId, (progress) => {
    onAttestationProgress?.(progress);
    if (progress.elapsedSec >= 4) onStep?.(3);
  });

  // STEP 4: MINT ON DESTINATION CHAIN
  onStep?.(4);
  onLog?.(`Attestation received! Completing mint on ${toChain?.name || 'destination'}...`);

  const msgBytes = ethers.getBytes(message);
  const parsedDstDomain = ethers.getNumber(ethers.dataSlice(msgBytes, 8, 12));
  const DOMAIN_TO_CHAIN = { 6: 8453, 26: 5042, 3: 42161, 2: 10, 0: 1, 7: 137 };
  const actualToChainId = DOMAIN_TO_CHAIN[parsedDstDomain] || toChainId;
  const actualDstTransmitter = CHAIN_TRANSMITTER_MAP[actualToChainId] || dstTransmitter;

  let alreadyMinted = false;
  const DEST_USDC_MAP = {
    5042: '0x3600000000000000000000000000000000000000',
    8453: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    42161: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
    10: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85',
    1: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    137: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
    84532: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    421614: '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d',
    11155420: '0x5fd84259d66Cd46123540766Be93DFE6D43130D7',
    11155111: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238',
  };
  const destRpc = DEST_RPC_MAP[actualToChainId] || toChain?.rpcUrls?.default?.http?.[0] || 'https://mainnet.base.org';
  const destProvider = new ethers.JsonRpcProvider(destRpc);
  try {
    const transmitterContract = new ethers.Contract(actualDstTransmitter, ['function usedNonces(bytes32) view returns (uint256)'], destProvider);
    const sourceDomain = ethers.getNumber(ethers.dataSlice(msgBytes, 4, 8));
    const nonce = ethers.toBigInt(ethers.dataSlice(msgBytes, 12, 20));
    const sourceAndNonce = ethers.keccak256(ethers.solidityPacked(['uint32', 'uint64'], [sourceDomain, nonce]));
    if (Number(await transmitterContract.usedNonces(sourceAndNonce)) > 0) alreadyMinted = true;
  } catch (_) {}

  if (!alreadyMinted) {
    let relayerWorked = false;
    try {
      const relayerRes = await fetch('/api/relayer/bridge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, attestation, destinationChainId: actualToChainId, dstTransmitter: actualDstTransmitter }),
      });
      const data = await relayerRes.json().catch(() => null);
      if (data?.txHash) {
        finalReceiveHash = data.txHash;
        onReceiveHash?.(data.txHash);
        relayerWorked = true;
        alreadyMinted = true;
      } else if (data?.alreadyMinted) {
        relayerWorked = true;
        alreadyMinted = true;
      }
    } catch (_) {}

    if (!relayerWorked && !alreadyMinted) {
      const receiveData = encodeReceiveMessage(message, attestation);
      await ensureWalletChain(actualToChainId, switchChainAsync);

      const gasLimitHex = await estimateGasWithBuffer({ from: historyOwnerAddress, to: actualDstTransmitter, data: receiveData });
      finalReceiveHash = await window.ethereum.request({
        method: 'eth_sendTransaction',
        params: [{ from: historyOwnerAddress, to: actualDstTransmitter, data: receiveData, gas: gasLimitHex }],
      });
      onReceiveHash?.(finalReceiveHash);
      await waitForTxReceipt(finalReceiveHash);
    }
  }

  // If Circle's fast relayer already minted on destination before our relayer ran, try resolving the mint tx hash
  if (alreadyMinted && !finalReceiveHash && DEST_USDC_MAP[actualToChainId]) {
    try {
      const targetAddr = getAddress(receiverAddress || userAddress);
      const latestBlock = await Promise.race([
        destProvider.getBlockNumber(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3500)),
      ]);
      const transferTopic = ethers.id('Transfer(address,address,uint256)');
      const paddedTo = ethers.zeroPadValue(targetAddr, 32);
      const logs = await Promise.race([
        destProvider.getLogs({
          address: DEST_USDC_MAP[actualToChainId],
          topics: [transferTopic, null, paddedTo],
          fromBlock: Math.max(0, latestBlock - 60),
          toBlock: latestBlock,
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3500)),
      ]);
      if (Array.isArray(logs) && logs.length > 0) {
        finalReceiveHash = logs[logs.length - 1].transactionHash || '';
        if (finalReceiveHash) onReceiveHash?.(finalReceiveHash);
      }
    } catch (_) {}
  }

  clearPendingBridge(historyOwnerAddress);
  updateTradeByHash(activeBurnHash, { status: 'Completed' });
  window.dispatchEvent(new Event('aura:bridge-complete'));

  return { burnTxHash: activeBurnHash, receiveTxHash: finalReceiveHash, netAmount: netBridgeAmt };
}
