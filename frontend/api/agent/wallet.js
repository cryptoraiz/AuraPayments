import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { ethers } from 'ethers';
import * as circleDevWallets from '@circle-fin/developer-controlled-wallets';

const require = createRequire(import.meta.url);
const initiateDeveloperControlledWalletsClient =
  circleDevWallets?.initiateDeveloperControlledWalletsClient ||
  circleDevWallets?.default?.initiateDeveloperControlledWalletsClient ||
  require('@circle-fin/developer-controlled-wallets')?.initiateDeveloperControlledWalletsClient;

const WALLET_SET_NAME = 'AuraPayments Agents';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const SIGNATURE_MAX_AGE_MS = 5 * 60 * 1000;
const ERC20_TRANSFER_ABI = [
  'function balanceOf(address owner) view returns (uint256)',
  'function transfer(address to, uint256 value) returns (bool)',
];

const ARC_NETWORKS = {
  5042: {
    chainId: 5042,
    blockchain: 'ARC',
    rpcUrl: 'https://rpc.mainnet.arc.io',
    tokens: [
      { symbol: 'EURC', address: '0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1', decimals: 6 },
      { symbol: 'cirBTC', address: '0x171A4217b86A807A64eB94757Db6849fb4bDbAA0', decimals: 8 },
    ],
    allowedContracts: new Set([
      '0x3600000000000000000000000000000000000000', // Arc USDC
      '0xbef5f6d51cb62b58e6a8f77868681825c6fe21c1', // EURC
      '0x171a4217b86a807a64eb94757db6849fb4bdbaa0', // cirBTC
      '0x53bf6b0684ec7ef91e1387da3d1a1769bc5a6f77', // Uniswap SwapRouter02
      '0x28b5a0e9c621a5badaa536219b3a228c8168cf5d', // CCTP V2 TokenMessenger
    ]),
  },
  5042002: {
    chainId: 5042002,
    blockchain: 'ARC-TESTNET',
    rpcUrl: 'https://rpc.testnet.arc.io',
    tokens: [
      { symbol: 'EURC', address: '0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a', decimals: 6 },
      { symbol: 'cirBTC', address: '0xf0C4a4CE82A5746AbAAd9425360Ab04fbBA432BF', decimals: 8 },
      { symbol: 'USDT', address: '0x175CdB1D338945f0D851A741ccF787D343E57952', decimals: 18 },
    ],
    allowedContracts: new Set([
      '0x3600000000000000000000000000000000000000', // Arc Testnet USDC
      '0x89b50855aa3be2f677cd6303cec089b5f319d72a', // EURC
      '0xf0c4a4ce82a5746abaad9425360ab04fbba432bf', // cirBTC
      '0x175cdb1d338945f0d851a741ccf787d343e57952', // USDT
      '0x8fe6b999dc680ccfdd5bf7eb0974218be2542daa', // CCTP V2 Testnet TokenMessenger
    ]),
  },
};

export function resolveArcNetwork(chainId) {
  return ARC_NETWORKS[Number(chainId)] || ARC_NETWORKS[5042];
}

export function normalizeOwnerAddress(ownerAddress) {
  const checksum = ethers.getAddress(String(ownerAddress || '').trim());
  return { checksum, lower: checksum.toLowerCase() };
}

export function buildSessionMessage({ ownerAddress, timestamp }) {
  const { checksum } = normalizeOwnerAddress(ownerAddress);
  return [
    'Aura Payments — Agent Session',
    `Wallet: ${checksum}`,
    `Timestamp: ${Number(timestamp)}`,
  ].join('\n');
}

function deriveHmacKey(entitySecret) {
  const secretSource = (process.env.AGENT_SESSION_SECRET || '').trim() || String(entitySecret || '').trim();
  if (!secretSource) throw new Error('Missing server signing secret.');
  return crypto.createHmac('sha256', secretSource).update('aura-agent-session-v1').digest();
}

export function createSessionToken({ ownerAddress, chainId = 5042, walletId = '', agentAddress = '', entitySecret }) {
  const { lower } = normalizeOwnerAddress(ownerAddress);
  const now = Date.now();
  const payload = {
    sub: lower,
    chainId: resolveArcNetwork(chainId).chainId,
    wid: String(walletId || ''),
    addr: agentAddress ? ethers.getAddress(agentAddress) : '',
    iat: now,
    exp: now + SESSION_TTL_MS,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', deriveHmacKey(entitySecret))
    .update(encodedPayload)
    .digest('base64url');
  return {
    token: `${encodedPayload}.${sig}`,
    expiresAt: payload.exp,
  };
}

export function verifySessionToken({ token, ownerAddress, entitySecret }) {
  if (!token || typeof token !== 'string' || !token.includes('.')) {
    throw new Error('Missing or malformed Agent session token. Please authorize again.');
  }
  const [encodedPayload, providedSig] = token.split('.');
  if (!encodedPayload || !providedSig) {
    throw new Error('Invalid Agent session token structure.');
  }

  const expectedSig = crypto
    .createHmac('sha256', deriveHmacKey(entitySecret))
    .update(encodedPayload)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    throw new Error('Invalid Agent session signature. Please re-authorize your wallet.');
  }

  const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  if (!payload?.exp || Date.now() > Number(payload.exp)) {
    throw new Error('Agent session expired. Authorize again with one click.');
  }

  const { lower } = normalizeOwnerAddress(ownerAddress);
  if (payload.sub !== lower) {
    throw new Error('Session token does not match connected Main Wallet.');
  }

  return payload;
}

export function isAllowedContract(chainId, contractAddress) {
  try {
    const net = resolveArcNetwork(chainId);
    const normalized = ethers.getAddress(contractAddress).toLowerCase();
    return net.allowedContracts.has(normalized);
  } catch (_) {
    return false;
  }
}

function getCircleCredentials() {
  const apiKey = (process.env.CIRCLE_API_KEY || '').trim();
  const entitySecret = (process.env.CIRCLE_ENTITY_SECRET || '').trim();
  return { apiKey, entitySecret };
}

function createCircleClient({ apiKey, entitySecret }) {
  return initiateDeveloperControlledWalletsClient({ apiKey, entitySecret });
}

async function getOrCreateWalletSet(client) {
  const listRes = await client.listWalletSets({ pageSize: 50 });
  const existing = (listRes?.data?.walletSets || []).find((ws) => ws.name === WALLET_SET_NAME);
  if (existing?.id) return existing.id;

  const created = await client.createWalletSet({ name: WALLET_SET_NAME });
  const walletSetId = created?.data?.walletSet?.id;
  if (!walletSetId) throw new Error('Circle failed to create Wallet Set.');
  return walletSetId;
}

async function findWalletByOwner(client, ownerLower, blockchain) {
  const res = await client.listWallets({
    refId: ownerLower,
    blockchain,
    pageSize: 10,
  });
  const wallets = res?.data?.wallets || [];
  return wallets.find((w) => w.state !== 'FROZEN') || wallets[0] || null;
}

async function ensureAgentWallet(client, ownerLower, blockchain) {
  const existingOnChain = await findWalletByOwner(client, ownerLower, blockchain);
  if (existingOnChain) return existingOnChain;

  // Check if owner already has an EOA on sibling Arc network and derive matching address cleanly
  const siblingChain = blockchain === 'ARC' ? 'ARC-TESTNET' : 'ARC';
  const siblingWallet = await findWalletByOwner(client, ownerLower, siblingChain);
  if (siblingWallet?.id) {
    const derived = await client.deriveWallet({
      id: siblingWallet.id,
      blockchain,
      metadata: {
        name: `Aura Agent ${ownerLower.slice(0, 8)}`,
        refId: ownerLower,
      },
    });
    if (derived?.data?.wallet) return derived.data.wallet;
  }

  const walletSetId = await getOrCreateWalletSet(client);
  const created = await client.createWallets({
    blockchains: [blockchain],
    count: 1,
    walletSetId,
    accountType: 'EOA',
    metadata: [
      {
        name: `Aura Agent ${ownerLower.slice(0, 8)}`,
        refId: ownerLower,
      },
    ],
  });

  const wallet = created?.data?.wallets?.[0];
  if (!wallet?.id || !wallet?.address) {
    throw new Error('Circle did not return the created Agent Wallet.');
  }
  return wallet;
}

async function waitForCircleTxHash(client, txId, timeoutMs = 22000) {
  if (!txId) throw new Error('Missing Circle transaction ID.');
  try {
    const res = await client.getTransaction({
      id: txId,
      waitForTxHash: true,
      pollingInterval: 600,
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res?.data?.transaction || { id: txId };
  } catch (err) {
    const snap = await client.getTransaction({ id: txId }).catch(() => null);
    const tx = snap?.data?.transaction;
    if (tx?.txHash && !['FAILED', 'DENIED', 'CANCELLED', 'STUCK'].includes(tx.state)) {
      return tx;
    }
    throw err;
  }
}

function extractCircleErrorMessage(err) {
  const apiMsg =
    err?.response?.data?.message ||
    err?.response?.data?.error ||
    err?.data?.message ||
    err?.message;
  return apiMsg || 'Circle Programmable Wallets request failed.';
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,POST');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const { action } = body;

  const { apiKey, entitySecret } = getCircleCredentials();
  if (!apiKey || !entitySecret) {
    return res.status(503).json({
      success: false,
      configured: false,
      error: 'Circle Programmable Wallets environment variables (CIRCLE_API_KEY / CIRCLE_ENTITY_SECRET) are not configured on this server.',
    });
  }

  try {
    const { checksum: ownerChecksum, lower: ownerLower } = normalizeOwnerAddress(body.ownerAddress);
    const network = resolveArcNetwork(body.chainId);
    const client = createCircleClient({ apiKey, entitySecret });

    // 1. STATUS: Check if owner already has a Circle Agent Wallet on this Arc network
    if (action === 'status') {
      const wallet = await findWalletByOwner(client, ownerLower, network.blockchain);
      return res.status(200).json({
        success: true,
        configured: true,
        exists: Boolean(wallet),
        agentAddress: wallet?.address || null,
        blockchain: network.blockchain,
        chainId: network.chainId,
      });
    }

    // 2. SESSION: Verify 1-time EIP-191 signature from connected Main Wallet -> issue 24h HMAC sessionToken
    if (action === 'session') {
      const { signature, timestamp } = body;
      const ts = Number(timestamp);
      if (!signature || !Number.isFinite(ts) || Math.abs(Date.now() - ts) > SIGNATURE_MAX_AGE_MS) {
        return res.status(400).json({
          success: false,
          error: 'Authorization signature missing or expired. Please sign again.',
        });
      }

      const expectedMsg = buildSessionMessage({ ownerAddress: ownerChecksum, timestamp: ts });
      const recovered = ethers.verifyMessage(expectedMsg, signature);
      if (recovered.toLowerCase() !== ownerLower) {
        return res.status(401).json({
          success: false,
          error: 'Signature does not match the connected Main Wallet.',
        });
      }

      const wallet = await findWalletByOwner(client, ownerLower, network.blockchain);
      const { token, expiresAt } = createSessionToken({
        ownerAddress: ownerChecksum,
        chainId: network.chainId,
        walletId: wallet?.id || '',
        agentAddress: wallet?.address || '',
        entitySecret,
      });

      return res.status(200).json({
        success: true,
        configured: true,
        sessionToken: token,
        expiresAt,
        exists: Boolean(wallet),
        agentAddress: wallet?.address || null,
        blockchain: network.blockchain,
        chainId: network.chainId,
      });
    }

    // All write actions below strictly require a valid HMAC sessionToken bound to ownerAddress
    const authToken = body.sessionToken || req.headers.authorization?.replace(/^Bearer\s+/i, '');
    verifySessionToken({ token: authToken, ownerAddress: ownerChecksum, entitySecret });

    // 3. CREATE: Provision Circle Developer-Controlled Agent Wallet for this Main Wallet
    if (action === 'create') {
      const wallet = await ensureAgentWallet(client, ownerLower, network.blockchain);
      const { token, expiresAt } = createSessionToken({
        ownerAddress: ownerChecksum,
        chainId: network.chainId,
        walletId: wallet.id,
        agentAddress: wallet.address,
        entitySecret,
      });

      return res.status(200).json({
        success: true,
        configured: true,
        agentAddress: wallet.address,
        blockchain: network.blockchain,
        chainId: network.chainId,
        sessionToken: token,
        expiresAt,
      });
    }

    // Resolve the owner's Circle Agent Wallet (never trust client-supplied walletId or address)
    const wallet = await findWalletByOwner(client, ownerLower, network.blockchain);
    if (!wallet?.id || !wallet?.address) {
      return res.status(404).json({
        success: false,
        error: 'Agent Wallet not found for this account. Create one first.',
      });
    }

    // 4. EXECUTE: Run zero-popup contract call (ERC20 approve, Uniswap SwapRouter02, CCTP depositForBurn)
    if (action === 'execute') {
      const { contractAddress, callData, valueWei } = body;
      if (!contractAddress || !callData || !/^0x([0-9a-fA-F]{2})+$/.test(callData)) {
        return res.status(400).json({
          success: false,
          error: 'Valid contractAddress and hex callData are required.',
        });
      }

      if (!isAllowedContract(network.chainId, contractAddress)) {
        return res.status(403).json({
          success: false,
          error: `Contract ${contractAddress} is outside Aura AI authorized DeFi routers/tokens.`,
        });
      }

      const checksumContract = ethers.getAddress(contractAddress);
      let amountDecimal;
      if (valueWei && BigInt(valueWei) > 0n) {
        amountDecimal = ethers.formatEther(BigInt(valueWei));
      }

      const execRes = await client.createContractExecutionTransaction({
        walletId: wallet.id,
        contractAddress: checksumContract,
        callData,
        ...(amountDecimal ? { amount: amountDecimal } : {}),
        fee: {
          type: 'level',
          config: { feeLevel: 'MEDIUM' },
        },
      });

      const txId = execRes?.data?.id;
      const submittedTx = await waitForCircleTxHash(client, txId);

      return res.status(200).json({
        success: true,
        txId: submittedTx.id || txId,
        txHash: submittedTx.txHash || '',
        state: submittedTx.state || execRes?.data?.state,
      });
    }

    // 5. WITHDRAW: Return selected token+amount OR sweep all ERC-20 tokens + remaining USDC back to verified ownerAddress
    if (action === 'withdraw') {
      const provider = new ethers.JsonRpcProvider(network.rpcUrl);
      const erc20Iface = new ethers.Interface(ERC20_TRANSFER_ABI);
      const txHashes = [];
      const returnedItems = [];

      const requestedSymbol = typeof body.tokenSymbol === 'string' ? body.tokenSymbol.trim() : '';
      const requestedAmountRaw = body.amount !== undefined && body.amount !== null ? String(body.amount).trim() : '';

      const sweepErc20 = async (token, rawToSend = null) => {
        const contract = new ethers.Contract(token.address, ERC20_TRANSFER_ABI, provider);
        const rawBal = await contract.balanceOf(wallet.address).catch(() => 0n);
        if (rawBal <= 0n) return false;

        let transferAmount = rawBal;
        if (rawToSend !== null) {
          if (rawToSend <= 0n) return false;
          // If requested exceeds balance only from display rounding (<0.1%), clamp cleanly to full balance
          transferAmount = rawToSend > rawBal ? rawBal : rawToSend;
        }

        const transferCallData = erc20Iface.encodeFunctionData('transfer', [ownerChecksum, transferAmount]);
        const tokenTxRes = await client.createContractExecutionTransaction({
          walletId: wallet.id,
          contractAddress: token.address,
          callData: transferCallData,
          fee: {
            type: 'level',
            config: { feeLevel: 'MEDIUM' },
          },
        });
        const submitted = await waitForCircleTxHash(client, tokenTxRes?.data?.id);
        if (submitted?.txHash) {
          await provider.waitForTransaction(submitted.txHash, 1, 20000).catch(() => {});
          txHashes.push(submitted.txHash);
        }
        returnedItems.push(`${ethers.formatUnits(transferAmount, token.decimals)} ${token.symbol}`);
        return true;
      };

      const withdrawNativeUsdc = async (requestedUsdcStr = null) => {
        const nativeBalWei = await provider.getBalance(wallet.address);
        if (nativeBalWei <= 0n) return false;

        const feeData = await provider.getFeeData();
        const gasPrice = feeData.maxFeePerGas || feeData.gasPrice || 200_000_000_000n;
        const estGas = await provider.estimateGas({
          from: wallet.address,
          to: ownerChecksum,
          value: 1n,
        }).catch(() => 21_000n);

        // 2x gas buffer ensures native sweep succeeds even during minor fee fluctuations
        const gasReserveWei = estGas * gasPrice * 2n;
        if (nativeBalWei <= gasReserveWei) return false;

        const maxSendableWei = nativeBalWei - gasReserveWei;
        let sendableWei = maxSendableWei;
        if (requestedUsdcStr !== null) {
          const reqWei = ethers.parseEther(Number(requestedUsdcStr).toFixed(6));
          if (reqWei <= 0n) throw new Error('Enter a valid withdrawal amount.');
          sendableWei = reqWei < maxSendableWei ? reqWei : maxSendableWei;
        }

        const sendableTruncated = Math.floor(Number(ethers.formatEther(sendableWei)) * 1_000_000) / 1_000_000;
        if (sendableTruncated <= 0) return false;

        const amountStr = sendableTruncated.toFixed(6).replace(/\.?0+$/, '');
        const transferRes = await client.createTransaction({
          walletId: wallet.id,
          tokenAddress: '',
          blockchain: network.blockchain,
          amount: [amountStr],
          destinationAddress: ownerChecksum,
          fee: {
            type: 'level',
            config: { feeLevel: 'MEDIUM' },
          },
        });
        const submittedNative = await waitForCircleTxHash(client, transferRes?.data?.id);
        if (submittedNative?.txHash) {
          await provider.waitForTransaction(submittedNative.txHash, 1, 20000).catch(() => {});
          txHashes.push(submittedNative.txHash);
        }
        returnedItems.push(`${amountStr} USDC`);
        return true;
      };

      if (requestedSymbol) {
        const symUpper = requestedSymbol.toUpperCase();
        const reqNum = Number(requestedAmountRaw.replace(',', '.'));
        if (!Number.isFinite(reqNum) || reqNum <= 0) {
          return res.status(400).json({ success: false, error: 'Enter a valid withdrawal amount.' });
        }

        if (symUpper === 'USDC') {
          await withdrawNativeUsdc(String(reqNum));
        } else {
          const token = network.tokens.find((t) => t.symbol.toUpperCase() === symUpper);
          if (!token) {
            return res.status(400).json({ success: false, error: `Unsupported token: ${requestedSymbol}` });
          }
          const rawReq = ethers.parseUnits(reqNum.toFixed(token.decimals || 6), token.decimals || 6);
          await sweepErc20(token, rawReq);
        }
      } else {
        // Full sweep: ERC-20 tokens first while native USDC covers gas, then remaining native USDC
        for (const token of network.tokens) {
          await sweepErc20(token);
        }
        await withdrawNativeUsdc(null);
      }

      if (txHashes.length === 0) {
        return res.status(400).json({
          success: false,
          error: 'No transferable balance remaining in Agent Wallet after network gas reserve.',
        });
      }

      return res.status(200).json({
        success: true,
        txHashes,
        primaryTxHash: txHashes[txHashes.length - 1],
        summary: returnedItems.join(', '),
      });
    }

    return res.status(400).json({ success: false, error: `Unknown wallet action: ${action}` });
  } catch (err) {
    console.error('[Circle Agent Wallet API]', err?.response?.data || err);
    const msgLower = String(err?.message || '').toLowerCase();
    const status = msgLower.includes('session') || msgLower.includes('signature')
      ? 401
      : msgLower.includes('invalid address') || msgLower.includes('bad address')
        ? 400
        : (err?.response?.status || 500);
    return res.status(status >= 400 && status < 600 ? status : 500).json({
      success: false,
      configured: true,
      error: extractCircleErrorMessage(err),
    });
  }
}
