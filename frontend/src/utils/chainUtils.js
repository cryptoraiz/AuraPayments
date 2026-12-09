export function toRaw(amount, decimals) {
  if (!amount) return null;
  const sanitized = String(amount).replace(',', '.');
  if (isNaN(Number(sanitized)) || Number(sanitized) <= 0) return null;
  const parts = sanitized.split('.');
  let intPart = parts[0] || '0';
  let fracPart = parts[1] || '';
  if (fracPart.length > decimals) fracPart = fracPart.slice(0, decimals);
  else while (fracPart.length < decimals) fracPart += '0';
  const combined = intPart + fracPart;
  return combined.replace(/^0+(?=\d)/, '') || '0';
}

export function toHexValue(value) {
  if (!value) return '0x0';
  const bi = typeof value === 'string' && /^\d+$/.test(value) ? BigInt(value) : 0n;
  return `0x${bi.toString(16)}`;
}

export function arcGasHeadroom(gasLimit) {
  const floor = 4_000_000n;
  const estimate = typeof gasLimit === 'string' && /^\d+$/.test(gasLimit) ? BigInt(gasLimit) * 2n : 0n;
  return `0x${(estimate > floor ? estimate : floor).toString(16)}`;
}

export async function waitForReceipt(hash) {
  for (let i = 0; i < 60; i++) {
    const receipt = await window.ethereum.request({ method: 'eth_getTransactionReceipt', params: [hash] });
    if (receipt) {
      if (receipt.status != null && BigInt(receipt.status) === 0n) throw new Error('Transaction reverted on chain');
      return;
    }
    await new Promise(r => setTimeout(r, 2000));
  }
  throw new Error('Receipt timeout - transaction not confirmed in 2 minutes');
}

const KNOWN_CHAIN_CONFIGS = {
  5042: {
    chainId: '0x13b2',
    chainName: 'Arc',
    nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 },
    rpcUrls: ['https://rpc.mainnet.arc.io', 'https://5042.rpc.thirdweb.com'],
    blockExplorerUrls: ['https://explorer.arc.io'],
  },
  5042002: {
    chainId: '0x4cef52',
    chainName: 'Arc Network Testnet',
    nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 },
    rpcUrls: ['https://rpc.testnet.arc.io', 'https://5042002.rpc.thirdweb.com'],
    blockExplorerUrls: ['https://testnet.arcscan.app'],
  },
};

/**
 * Ensures the connected browser wallet is on targetChainId before broadcasting a transaction.
 */
export async function ensureWalletChain(targetChainId, switchChainAsync = null) {
  if (typeof window === 'undefined' || !window.ethereum || !targetChainId) return;
  const targetNum = Number(targetChainId);
  const hexTarget = `0x${targetNum.toString(16)}`;

  const readChainId = async () => {
    const hex = await window.ethereum.request({ method: 'eth_chainId' });
    return hex ? parseInt(hex, 16) : null;
  };

  const initialId = await readChainId();
  if (initialId === targetNum) return;

  let switched = false;
  if (typeof switchChainAsync === 'function') {
    try {
      await switchChainAsync({ chainId: targetNum });
      switched = true;
    } catch (err) {
      if (err?.code === 4001) {
        throw new Error('Network switch cancelled in wallet.');
      }
    }
  }

  if (!switched || (await readChainId()) !== targetNum) {
    try {
      await window.ethereum.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: hexTarget }],
      });
    } catch (switchErr) {
      if (switchErr?.code === 4001) {
        throw new Error('Network switch cancelled in wallet.');
      }
      const chainCfg = KNOWN_CHAIN_CONFIGS[targetNum];
      if ((switchErr?.code === 4902 || /unrecognized|not added/i.test(switchErr?.message || '')) && chainCfg) {
        await window.ethereum.request({
          method: 'wallet_addEthereumChain',
          params: [chainCfg],
        });
      } else {
        throw switchErr;
      }
    }
  }

  for (let i = 0; i < 8; i++) {
    if ((await readChainId()) === targetNum) return;
    await new Promise(r => setTimeout(r, 400));
  }

  const chainLabel = KNOWN_CHAIN_CONFIGS[targetNum]?.chainName || `Chain ${targetNum}`;
  throw new Error(`Please confirm switching your wallet to ${chainLabel} before continuing.`);
}
