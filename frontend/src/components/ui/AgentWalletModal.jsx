import { useState, useEffect, useMemo, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { getTokenBySymbol } from '../../config/tokens';
import {
  authorizeCircleAgentSession,
  createCircleAgentWallet,
  fundAgentFromMainWallet,
  withdrawAgentToMainWallet,
} from '../../utils/agentWallet';

function formatBalanceDisplay(val, symbol) {
  const num = Number(val || 0);
  const sym = String(symbol || '').toUpperCase();
  if (sym === 'CIRBTC') {
    if (!Number.isFinite(num) || num <= 0) return '0.00000000';
    const floored8 = Math.floor((num + 1e-12) * 100000000) / 100000000;
    if (floored8 <= 0) return '0.00000000';
    if (floored8 < 1) return floored8.toFixed(8);
    return floored8.toFixed(8).replace(/(\.\d{4,}?)0+$/, '$1');
  }
  if (!Number.isFinite(num) || num <= 0) {
    return '0.00';
  }
  const floored2 = Math.floor((num + 1e-12) * 100) / 100;
  return floored2 < 0.01 ? '0.00' : floored2.toFixed(2);
}

function formatAmountInput(val, symbol) {
  const num = Number(val || 0);
  if (!Number.isFinite(num) || num <= 0) return '';
  const maxDecimals = String(symbol).toUpperCase() === 'CIRBTC' ? 8 : 2;
  const factor = 10 ** maxDecimals;
  const floored = Math.floor((num + 1e-12) * factor) / factor;
  return floored > 0 ? floored.toFixed(maxDecimals).replace(/\.?0+$/, '') : '';
}

function isUsableAssetBalance(val, symbol) {
  const bal = Number(val || 0);
  const sym = String(symbol || '').toUpperCase();
  const minUnits = sym === 'CIRBTC' ? 10000000 : 100;
  return Number.isFinite(bal) && Math.floor((bal + 1e-12) * minUnits) >= 1;
}

function getSupportedAssetsWithBalances(balances, chainId) {
  const symbols = Number(chainId) === 5042002 ? ['USDC', 'EURC', 'cirBTC', 'USDT'] : ['USDC', 'EURC', 'cirBTC'];
  return symbols
    .map((sym) => {
      const token = getTokenBySymbol(sym, chainId);
      if (!token) return null;
      const bal = Number(balances?.[sym] || 0);
      const hasBalance = isUsableAssetBalance(bal, sym);
      return {
        symbol: token.symbol,
        name: token.name,
        iconImg: token.iconImg,
        decimals: token.decimals ?? 6,
        balance: hasBalance ? bal : 0,
        hasBalance,
      };
    })
    .filter(Boolean)
    .sort((a, b) => Number(b.hasBalance) - Number(a.hasBalance));
}

function AssetSelector({ assets, selectedSymbol, onSelect, accent = 'emerald', emptyLabel }) {
  const selectedIndex = Math.max(0, assets.findIndex((a) => a.symbol === selectedSymbol));

  if (assets.length === 0) {
    return (
      <div className="p-3 rounded-xl bg-[#080d16] border border-white/5 text-center text-xs text-dark-muted">
        {emptyLabel}
      </div>
    );
  }

  const maxVisible = 3;
  const windowStart =
    assets.length <= maxVisible
      ? 0
      : Math.max(0, Math.min(selectedIndex - 1, assets.length - maxVisible));
  const visibleAssets = assets.slice(windowStart, windowStart + maxVisible);

  const activeBorder =
    accent === 'blue'
      ? 'bg-blue-500/12 border-blue-400/70 text-white shadow-sm shadow-blue-500/10'
      : 'bg-emerald-500/12 border-emerald-400/70 text-white shadow-sm shadow-emerald-500/10';

  const renderCard = (asset, extraClass = '') => {
    const isSelected = asset.symbol === assets[selectedIndex]?.symbol;
    return (
      <button
        key={asset.symbol}
        type="button"
        onClick={() => onSelect(asset.symbol)}
        className={`px-1.5 py-2.5 rounded-xl border transition-all flex items-center gap-1 text-left ${extraClass} ${
          isSelected
            ? activeBorder
            : asset.hasBalance
              ? 'bg-[#080d16] border-white/10 text-gray-300 hover:border-white/25 hover:text-white'
              : 'bg-[#080d16] border-white/5 text-gray-500 opacity-60 hover:opacity-90 hover:border-white/15 hover:text-gray-300'
        }`}
      >
        {asset.iconImg && (
          <img
            src={asset.iconImg}
            alt={asset.symbol}
            className="w-[18px] h-[18px] rounded-full shrink-0 bg-white/5"
          />
        )}
        <div className="min-w-0 flex-1">
          <div className="text-xs font-bold leading-tight truncate">{asset.symbol}</div>
          <div className="text-[10px] leading-tight tracking-tight tabular-nums font-medium text-dark-muted whitespace-nowrap overflow-hidden text-ellipsis">
            {formatBalanceDisplay(asset.balance, asset.symbol)}
          </div>
        </div>
      </button>
    );
  };

  const moveBy = (delta) => {
    if (assets.length <= 1) return;
    const nextIdx = (selectedIndex + delta + assets.length) % assets.length;
    const target = assets[nextIdx];
    if (target) onSelect(target.symbol);
  };

  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        disabled={assets.length <= 1}
        onClick={() => moveBy(-1)}
        aria-label="Previous asset"
        className="w-6 h-12 rounded-xl bg-[#080d16] border border-white/10 hover:border-white/25 text-gray-300 hover:text-white flex items-center justify-center shrink-0 transition-all disabled:opacity-30 disabled:cursor-default"
      >
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
        </svg>
      </button>

      <div className="flex-1 min-w-0 flex items-center gap-1.5 overflow-hidden py-0.5">
        {visibleAssets.map((asset) => renderCard(asset, 'w-[calc((100%-12px)/3)] shrink-0'))}
      </div>

      <button
        type="button"
        disabled={assets.length <= 1}
        onClick={() => moveBy(1)}
        aria-label="Next asset"
        className="w-6 h-12 rounded-xl bg-[#080d16] border border-white/10 hover:border-white/25 text-gray-300 hover:text-white flex items-center justify-center shrink-0 transition-all disabled:opacity-30 disabled:cursor-default"
      >
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
        </svg>
      </button>
    </div>
  );
}

export default function AgentWalletModal({
  isOpen,
  onClose,
  mainAddress,
  mainUsdcBalance = 0,
  mainBalances = null,
  tokenUsdRates = null,
  chainId,
  networkName,
  switchChainAsync,
  hasKeystore,
  storedAgentAddress,
  unlockedAgent,
  agentBalances,
  initialSection = 'auto', // 'auto' | 'create' | 'unlock' | 'fund' | 'return'
  initialAsset = null,
  initialAmount = null,
  explorerUrl = null,
  onAgentUnlocked,
  onAgentLocked,
  onRefreshBalances,
  onTxCompleted,
  onLog,
}) {
  const [view, setView] = useState('create'); // 'create' | 'unlock' | 'manage'
  const [manageTab, setManageTab] = useState('fund'); // 'fund' | 'return'
  const [copiedAddress, setCopiedAddress] = useState(false);

  const [selectedFundAsset, setSelectedFundAsset] = useState('USDC');
  const [fundAmount, setFundAmount] = useState('');
  const [selectedWithdrawAsset, setSelectedWithdrawAsset] = useState('USDC');
  const [withdrawAmount, setWithdrawAmount] = useState('');

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [txDelta, setTxDelta] = useState(null); // { type: 'add' | 'withdraw', amount: string, symbol: string }
  const [btnSuccessLabel, setBtnSuccessLabel] = useState(null);
  const [lastTx, setLastTx] = useState(null); // { hash: string, type: 'add' | 'withdraw', amount: string, symbol: string }
  const [copiedTxHash, setCopiedTxHash] = useState(false);
  const feedbackTimerRef = useRef(null);

  const resolvedExplorerUrl = explorerUrl || (Number(chainId) === 5042002 ? 'https://testnet.arcscan.app' : 'https://explorer.arc.io');

  const showInlineFeedback = ({ type, amount, symbol, label }) => {
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    setTxDelta(amount ? { type, amount, symbol } : null);
    setBtnSuccessLabel(label);
    feedbackTimerRef.current = setTimeout(() => {
      setTxDelta(null);
      setBtnSuccessLabel(null);
    }, 3200);
  };

  useEffect(() => () => {
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
  }, []);

  const effectiveMainBalances = useMemo(
    () => mainBalances || { USDC: mainUsdcBalance, EURC: 0, cirBTC: 0, USDT: 0 },
    [mainBalances, mainUsdcBalance]
  );

  const mainFundedAssets = useMemo(
    () => getSupportedAssetsWithBalances(effectiveMainBalances, chainId),
    [effectiveMainBalances, chainId]
  );

  const agentFundedAssets = useMemo(
    () => getSupportedAssetsWithBalances(agentBalances, chainId),
    [agentBalances, chainId]
  );

  const activeFundAsset = useMemo(
    () => mainFundedAssets.find((a) => a.symbol === selectedFundAsset) || mainFundedAssets.find((a) => a.hasBalance) || mainFundedAssets[0] || null,
    [mainFundedAssets, selectedFundAsset]
  );

  const activeWithdrawAsset = useMemo(
    () => agentFundedAssets.find((a) => a.symbol === selectedWithdrawAsset) || agentFundedAssets.find((a) => a.hasBalance) || agentFundedAssets[0] || null,
    [agentFundedAssets, selectedWithdrawAsset]
  );

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg('');
    setTxDelta(null);
    setBtnSuccessLabel(null);
    setLastTx(null);
    setCopiedTxHash(false);

    const targetSym = initialAsset ? String(initialAsset).toUpperCase() : null;
    const hasPrefillAmt = initialAmount !== null && initialAmount !== undefined && Number(initialAmount) > 0;
    const prefillAmtStr = hasPrefillAmt ? String(initialAmount).replace(',', '.') : null;

    if (initialSection === 'return') {
      const matchedW = targetSym
        ? agentFundedAssets.find((a) => a.symbol.toUpperCase() === targetSym)
        : agentFundedAssets.find((a) => a.hasBalance) || agentFundedAssets[0];
      if (matchedW) {
        setSelectedWithdrawAsset(matchedW.symbol);
        setWithdrawAmount(prefillAmtStr || (matchedW.hasBalance ? formatAmountInput(matchedW.balance, matchedW.symbol) : ''));
      }
    } else if (initialSection === 'fund') {
      const matchedF = targetSym
        ? mainFundedAssets.find((a) => a.symbol.toUpperCase() === targetSym)
        : mainFundedAssets.find((a) => a.hasBalance) || mainFundedAssets[0];
      if (matchedF) {
        setSelectedFundAsset(matchedF.symbol);
        setFundAmount(prefillAmtStr || (matchedF.hasBalance ? formatAmountInput(matchedF.balance * 0.5, matchedF.symbol) : ''));
      }
    }

    if (unlockedAgent?.sessionToken && unlockedAgent?.address) {
      setView('manage');
      setManageTab(initialSection === 'return' ? 'return' : 'fund');
    } else if (hasKeystore || storedAgentAddress) {
      setView('unlock');
    } else {
      setView('create');
    }
  }, [isOpen, unlockedAgent, hasKeystore, storedAgentAddress, initialSection, initialAsset, initialAmount]);

  // Keep selected assets synced with supported tokens
  useEffect(() => {
    if (!isOpen) return;
    const firstFund = mainFundedAssets.find((a) => a.hasBalance) || mainFundedAssets[0];
    if (firstFund && !mainFundedAssets.some((a) => a.symbol === selectedFundAsset)) {
      setSelectedFundAsset(firstFund.symbol);
      setFundAmount(firstFund.hasBalance ? formatAmountInput(firstFund.balance * 0.5, firstFund.symbol) : '');
    } else if (activeFundAsset && !fundAmount && activeFundAsset.hasBalance) {
      setFundAmount(formatAmountInput(activeFundAsset.balance * 0.5, activeFundAsset.symbol));
    }
  }, [isOpen, mainFundedAssets, selectedFundAsset]);

  useEffect(() => {
    if (!isOpen) return;
    const firstW = agentFundedAssets.find((a) => a.hasBalance) || agentFundedAssets[0];
    if (firstW && !agentFundedAssets.some((a) => a.symbol === selectedWithdrawAsset)) {
      setSelectedWithdrawAsset(firstW.symbol);
      setWithdrawAmount(firstW.hasBalance ? formatAmountInput(firstW.balance, firstW.symbol) : '');
    } else if (activeWithdrawAsset && !withdrawAmount && activeWithdrawAsset.hasBalance) {
      setWithdrawAmount(formatAmountInput(activeWithdrawAsset.balance, activeWithdrawAsset.symbol));
    }
  }, [isOpen, agentFundedAssets, selectedWithdrawAsset]);

  if (!isOpen) return null;

  const formatUserError = (err, fallback) => {
    if (err?.code === 4001) return 'Signature cancelled in wallet.';
    if (err?.configured === false) {
      return 'Circle Cloud Wallets keys are active only after deploying to Vercel.';
    }
    return err?.message || fallback;
  };

  const clearFeedback = () => {
    setErrorMsg('');
    setBtnSuccessLabel(null);
  };

  const switchManageTab = (nextTab) => {
    if (busy || manageTab === nextTab) return;
    clearFeedback();
    setTxDelta(null);
    setLastTx(null);
    setCopiedTxHash(false);
    setManageTab(nextTab);
  };

  const handleSelectFundAsset = (symbol) => {
    clearFeedback();
    setSelectedFundAsset(symbol);
    const asset = mainFundedAssets.find((a) => a.symbol === symbol);
    setFundAmount(asset ? formatAmountInput(asset.balance * 0.5, asset.symbol) : '');
  };

  const handleSelectWithdrawAsset = (symbol) => {
    clearFeedback();
    setSelectedWithdrawAsset(symbol);
    const asset = agentFundedAssets.find((a) => a.symbol === symbol);
    setWithdrawAmount(asset ? formatAmountInput(asset.balance, asset.symbol) : '');
  };

  const handleCreateWallet = async () => {
    setErrorMsg('');
    setBusy(true);
    try {
      onLog?.('[CIRCLE WALLET] Requesting owner authorization signature...');
      const created = await createCircleAgentWallet({
        ownerAddress: mainAddress,
        chainId,
      });
      onLog?.(`[CIRCLE WALLET] Agent ready: ${created.address.slice(0, 8)}...`);
      onAgentUnlocked?.(created, true);
      setView('manage');
      setManageTab('fund');
    } catch (err) {
      const msg = formatUserError(err, 'Failed to create Circle Agent Wallet.');
      setErrorMsg(msg);
      onLog?.(`[CIRCLE WALLET] ${msg}`);
    } finally {
      setBusy(false);
    }
  };

  const handleAuthorizeSession = async () => {
    setErrorMsg('');
    setBusy(true);
    try {
      onLog?.('[CIRCLE WALLET] Requesting session authorization...');
      const session = await authorizeCircleAgentSession({
        ownerAddress: mainAddress,
        chainId,
      });

      if (!session.exists || !session.agentAddress) {
        const created = await createCircleAgentWallet({
          ownerAddress: mainAddress,
          chainId,
          sessionToken: session.sessionToken,
        });
        onLog?.(`[CIRCLE WALLET] Agent ready: ${created.address.slice(0, 8)}...`);
        onAgentUnlocked?.(created, true);
        setView('manage');
        setManageTab('fund');
        return;
      }

      const unlocked = {
        address: session.agentAddress,
        sessionToken: session.sessionToken,
        expiresAt: session.expiresAt,
        chainId: Number(chainId),
      };
      onLog?.(`[CIRCLE WALLET] Session active (${unlocked.address.slice(0, 8)}...).`);
      onAgentUnlocked?.(unlocked, false);

      if (initialSection === 'fund' || initialSection === 'return') {
        setView('manage');
        setManageTab(initialSection);
      } else {
        onClose();
      }
    } catch (err) {
      const msg = formatUserError(err, 'Authorization failed.');
      setErrorMsg(msg);
      onLog?.(`[CIRCLE WALLET] ${msg}`);
    } finally {
      setBusy(false);
    }
  };

  const handleFundAgent = async () => {
    clearFeedback();
    if (!activeFundAsset) {
      setErrorMsg('No asset balance available in Main Wallet.');
      return;
    }

    const amt = Number(String(fundAmount).replace(',', '.'));
    if (!Number.isFinite(amt) || amt <= 0) {
      setErrorMsg('Enter a valid amount.');
      return;
    }
    if (amt > activeFundAsset.balance + 1e-12) {
      setErrorMsg(
        `Insufficient ${activeFundAsset.symbol} in Main Wallet (${formatBalanceDisplay(activeFundAsset.balance, activeFundAsset.symbol)} available).`
      );
      return;
    }

    setBusy(true);
    setLastTx(null);
    try {
      onLog?.(`[AGENT WALLET] Sending ${amt} ${activeFundAsset.symbol} to Agent...`);
      const txHash = await fundAgentFromMainWallet({
        mainAddress,
        agentAddress: unlockedAgent.address,
        amount: amt,
        tokenSymbol: activeFundAsset.symbol,
        chainId,
        switchChainAsync,
      });
      onLog?.(`[CONFIRMED] Added ${amt} ${activeFundAsset.symbol} (${txHash.slice(0, 10)}...) ✅`);
      const sym = activeFundAsset.symbol;
      const amtLabel = formatAmountInput(amt, sym) || String(amt);
      if (txHash) {
        setLastTx({ hash: txHash, type: 'add', amount: amtLabel, symbol: sym });
      }
      onTxCompleted?.({ type: 'add', amount: amtLabel, symbol: sym, txHash });
      await onRefreshBalances?.();
      showInlineFeedback({
        type: 'add',
        amount: amtLabel,
        symbol: sym,
        label: `✓ Added ${amtLabel} ${sym}`,
      });
    } catch (err) {
      const msg = formatUserError(err, `Failed to deposit ${activeFundAsset.symbol}.`);
      setErrorMsg(msg);
      onLog?.(`[AGENT WALLET] ${msg}`);
    } finally {
      setBusy(false);
    }
  };

  const handleWithdrawSelected = async () => {
    clearFeedback();
    if (!activeWithdrawAsset) {
      setErrorMsg('No asset balance available to withdraw.');
      return;
    }

    const amt = Number(String(withdrawAmount).replace(',', '.'));
    if (!Number.isFinite(amt) || amt <= 0) {
      setErrorMsg('Enter a valid withdrawal amount.');
      return;
    }
    if (amt > activeWithdrawAsset.balance + 1e-12) {
      setErrorMsg(
        `Insufficient ${activeWithdrawAsset.symbol} in Agent Wallet (${formatBalanceDisplay(activeWithdrawAsset.balance, activeWithdrawAsset.symbol)} available).`
      );
      return;
    }

    setBusy(true);
    setLastTx(null);
    try {
      const res = await withdrawAgentToMainWallet({
        ownerAddress: mainAddress,
        sessionToken: unlockedAgent.sessionToken,
        tokenSymbol: activeWithdrawAsset.symbol,
        amount: amt,
        chainId,
        onLog,
      });
      onLog?.(`[CONFIRMED] Withdrew ${res.summary} to Main Wallet ✅`);
      const sym = activeWithdrawAsset.symbol;
      const amtLabel = formatAmountInput(amt, sym) || String(amt);
      const txHash = res?.primaryTxHash || res?.txHashes?.[0] || null;
      if (txHash) {
        setLastTx({ hash: txHash, type: 'withdraw', amount: amtLabel, symbol: sym });
      }
      onTxCompleted?.({ type: 'withdraw', amount: amtLabel, symbol: sym, txHash });
      await onRefreshBalances?.();
      showInlineFeedback({
        type: 'withdraw',
        amount: amtLabel,
        symbol: sym,
        label: `✓ Withdrew ${amtLabel} ${sym}`,
      });
    } catch (err) {
      const msg = formatUserError(err, `Failed to withdraw ${activeWithdrawAsset.symbol}.`);
      setErrorMsg(msg);
      onLog?.(`[AGENT WALLET ERROR] ${msg}`);
    } finally {
      setBusy(false);
    }
  };

  const ratioButtons = [
    { label: '25%', factor: 0.25 },
    { label: '50%', factor: 0.5 },
    { label: '75%', factor: 0.75 },
    { label: 'MAX', factor: 1 },
  ];

  const getUsdRate = (symbol) => {
    const sym = String(symbol || 'USDC').toUpperCase();
    if (sym === 'USDC' || sym === 'USDT') return 1;
    const key = sym === 'CIRBTC' ? 'cirBTC' : sym;
    const rate = Number(tokenUsdRates?.[key] || 0);
    return Number.isFinite(rate) && rate > 0 ? rate : null;
  };

  const isWithdrawMode = manageTab === 'return';
  const currentAssets = isWithdrawMode ? agentFundedAssets : mainFundedAssets;
  const currentSelected = isWithdrawMode ? activeWithdrawAsset : activeFundAsset;
  const activeSymbol = currentSelected?.symbol || (isWithdrawMode ? selectedWithdrawAsset : selectedFundAsset) || 'USDC';

  const rawMainBal = Number(effectiveMainBalances?.[activeSymbol] || 0);
  const rawAgentBal = Number(agentBalances?.[activeSymbol] || 0);
  const mainBalForActive = isUsableAssetBalance(rawMainBal, activeSymbol) ? rawMainBal : 0;
  const agentBalForActive = isUsableAssetBalance(rawAgentBal, activeSymbol) ? rawAgentBal : 0;

  const sourceMeta = isWithdrawMode
    ? { title: 'Agent Wallet', addr: unlockedAgent?.address, bal: agentBalForActive, canCopy: true }
    : { title: 'My Main Wallet', addr: mainAddress, bal: mainBalForActive, canCopy: false };

  const destMeta = isWithdrawMode
    ? { title: 'My Main Wallet', addr: mainAddress, bal: mainBalForActive, canCopy: false }
    : { title: 'Agent Wallet', addr: unlockedAgent?.address, bal: agentBalForActive, canCopy: true };

  const rawInputStr = isWithdrawMode ? withdrawAmount : fundAmount;
  const setInputStr = isWithdrawMode ? setWithdrawAmount : setFundAmount;
  const parsedAmount = Number(String(rawInputStr || '').replace(',', '.'));
  const hasPositiveAmount = Number.isFinite(parsedAmount) && parsedAmount > 0;
  const isInsufficientBalance = hasPositiveAmount && parsedAmount > sourceMeta.bal + 1e-12;
  const hasValidAmount = hasPositiveAmount && !isInsufficientBalance;

  const usdRate = getUsdRate(activeSymbol);
  const usdEstimate = hasValidAmount && usdRate !== null ? parsedAmount * usdRate : null;

  const afterSourceBal = hasValidAmount ? Math.max(0, sourceMeta.bal - parsedAmount) : null;
  const afterDestBal = hasValidAmount ? destMeta.bal + parsedAmount : null;

  const displayBtnAmount = Number.isFinite(parsedAmount) && parsedAmount > 0 ? String(rawInputStr).trim() : '';

  const handleAmountChange = (val) => {
    clearFeedback();
    const cleaned = String(val || '').replace(/,/g, '.').replace(/[^0-9.]/g, '');
    const dotIdx = cleaned.indexOf('.');
    const normalized =
      dotIdx === -1 ? cleaned : `${cleaned.slice(0, dotIdx + 1)}${cleaned.slice(dotIdx + 1).replace(/\./g, '')}`;
    setInputStr(normalized);
  };

  const copyAgentAddress = () => {
    if (!unlockedAgent?.address) return;
    navigator.clipboard.writeText(unlockedAgent.address);
    setCopiedAddress(true);
    setTimeout(() => setCopiedAddress(false), 1800);
  };

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={!busy ? onClose : undefined}
          className="absolute inset-0 bg-black/75 backdrop-blur-sm"
        />

        <motion.div
          initial={{ opacity: 0, scale: 0.95, y: 10 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 10 }}
          transition={{ duration: 0.2 }}
          className="relative w-full max-w-md max-h-[92vh] overflow-y-auto bg-[#0d131f] border border-[#1e293b] rounded-2xl p-5 sm:p-6 shadow-2xl shadow-black/60 z-10 hide-scrollbar"
        >
          <div className={`absolute top-0 left-0 right-0 h-1 bg-gradient-to-r ${
            view === 'manage' && isWithdrawMode
              ? 'from-blue-500 via-cyan-400 to-teal-400'
              : 'from-emerald-500 via-cyan-400 to-blue-500'
          }`} />

          {/* Modal Header */}
          <div className="flex items-start justify-between mb-4">
            <div className="flex items-center gap-3">
              <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
                view === 'manage' && isWithdrawMode
                  ? 'bg-blue-500/15 border-blue-500/30 text-blue-400'
                  : 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
              }`}>
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
                </svg>
              </div>
              <div>
                <h3 className="text-base font-bold text-white leading-tight">
                  {view === 'manage'
                    ? isWithdrawMode
                      ? 'Withdraw'
                      : 'Deposit'
                    : view === 'unlock'
                      ? 'Authorize Session'
                      : 'Create Agent Wallet'}
                </h3>
                {view === 'manage' && networkName && (
                  <div className="flex items-center gap-1.5 mt-0.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    <p className="text-xs text-dark-muted">{networkName}</p>
                  </div>
                )}
              </div>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="w-8 h-8 rounded-xl bg-[#080d16] border border-white/10 text-dark-muted hover:text-white hover:border-white/25 transition-colors flex items-center justify-center"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          {errorMsg && (
            <div className="mb-4 p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs font-semibold text-red-400">
              {errorMsg}
            </div>
          )}

          {/* CREATE VIEW */}
          {view === 'create' && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-xl bg-[#080d16] border border-white/5 text-xs text-dark-muted leading-relaxed">
                Cloud Agent Wallet linked to your Main Wallet. Powered by Circle.
              </div>

              <button
                type="button"
                disabled={busy}
                onClick={handleCreateWallet}
                className="w-full py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-xs font-bold text-white shadow-lg shadow-emerald-500/20 transition-all disabled:opacity-60"
              >
                {busy ? 'Creating...' : 'Create Agent Wallet'}
              </button>
            </div>
          )}

          {/* UNLOCK / AUTHORIZE SESSION VIEW */}
          {view === 'unlock' && (
            <div className="space-y-4">
              {storedAgentAddress && (
                <div className="p-3.5 rounded-xl bg-[#080d16] border border-white/5 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-dark-muted">Agent</span>
                    <span className="font-mono text-cyan-300">
                      {storedAgentAddress.slice(0, 8)}...{storedAgentAddress.slice(-6)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs pt-2 border-t border-white/5">
                    <span className="text-dark-muted">Balance</span>
                    <span className="font-bold text-white">{(agentBalances?.USDC || 0).toFixed(2)} USDC</span>
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={busy}
                onClick={handleAuthorizeSession}
                className="w-full py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-xs font-bold text-white shadow-lg shadow-emerald-500/20 transition-all disabled:opacity-60"
              >
                {busy ? 'Authorizing...' : 'Authorize Session'}
              </button>
            </div>
          )}

          {/* MANAGE VIEW: ADD FUNDS OR WITHDRAW */}
          {view === 'manage' && unlockedAgent && (
            <div className="space-y-3.5">
              {/* Source -> Destination Live Cards with Sequential Chevron Wave */}
              <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1.5">
                {[sourceMeta, destMeta].map((box, idx) => {
                  const isDest = idx === 1;
                  const showDeltaOnBox = isDest && txDelta;
                  const isAgentBox = box.title === 'Agent Wallet';
                  const boxBalText = formatBalanceDisplay(box.bal, activeSymbol);
                  const isLongPrimary = boxBalText.length >= 8;
                  const chevronColor = isWithdrawMode
                    ? 'text-cyan-400 drop-shadow-[0_0_6px_rgba(34,211,238,0.75)]'
                    : 'text-emerald-400 drop-shadow-[0_0_6px_rgba(16,185,129,0.75)]';
                  return (
                    <div key={box.title} className="contents">
                      {idx === 1 && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => switchManageTab(isWithdrawMode ? 'fund' : 'return')}
                          title={isWithdrawMode ? 'Switch to Deposit' : 'Switch to Withdraw'}
                          aria-label={isWithdrawMode ? 'Switch to Deposit' : 'Switch to Withdraw'}
                          className="flex items-center justify-center gap-0 px-0.5 py-1 rounded-lg hover:bg-white/[0.04] active:scale-95 transition-all cursor-pointer disabled:opacity-50"
                        >
                          {[0, 1, 2, 3].map((step) => (
                            <motion.svg
                              key={step}
                              animate={{
                                opacity: [0.18, 1, 0.18],
                                scale: [0.92, 1.12, 0.92],
                              }}
                              transition={{
                                duration: busy ? 0.75 : 1.4,
                                delay: step * (busy ? 0.11 : 0.2),
                                repeat: Infinity,
                                ease: 'easeInOut',
                              }}
                              className={`w-3 h-3 shrink-0 ${step === 3 ? 'hidden sm:block' : ''} ${chevronColor}`}
                              fill="none"
                              viewBox="0 0 24 24"
                              stroke="currentColor"
                            >
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.75} d="M9 5l7 7-7 7" />
                            </motion.svg>
                          ))}
                        </button>
                      )}
                      <div
                        className={`w-full min-w-0 p-2.5 sm:p-3 rounded-xl border text-left transition-colors ${
                          isDest
                            ? isWithdrawMode
                              ? 'bg-gradient-to-b from-blue-500/[0.08] to-[#080d16] border-blue-500/30'
                              : 'bg-gradient-to-b from-emerald-500/[0.08] to-[#080d16] border-emerald-500/30'
                            : 'bg-[#080d16] border-white/10'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className={`w-2 h-2 rounded-full shrink-0 ${isAgentBox ? 'bg-emerald-400' : 'bg-gray-500'}`} />
                            <span className="text-[11px] sm:text-xs font-semibold text-gray-200 truncate">{box.title}</span>
                          </div>
                          {box.canCopy && box.addr && (
                            <button
                              type="button"
                              onClick={copyAgentAddress}
                              title="Copy Agent Address"
                              className="text-[10px] font-bold text-cyan-400 hover:text-cyan-300 transition-colors shrink-0 inline-flex items-center gap-1"
                            >
                              {copiedAddress ? (
                                <>
                                  <svg className="w-3 h-3 text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                                  </svg>
                                  <span className="hidden sm:inline text-emerald-400">Copied</span>
                                </>
                              ) : (
                                <>
                                  <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                                  </svg>
                                  <span className="hidden sm:inline">Copy</span>
                                </>
                              )}
                            </button>
                          )}
                        </div>
                        <div className="mt-1 text-[11px] font-mono text-gray-500 truncate">
                          {box.addr ? `${box.addr.slice(0, 6)}...${box.addr.slice(-4)}` : '—'}
                        </div>
                        <div className="mt-2.5 flex items-center gap-2 min-w-0">
                          {currentSelected?.iconImg && (
                            <div className="w-6 h-6 sm:w-7 sm:h-7 rounded-full bg-white/[0.04] border border-white/10 flex items-center justify-center shrink-0 p-1">
                              <img
                                src={currentSelected.iconImg}
                                alt={activeSymbol}
                                className="w-full h-full rounded-full object-contain"
                              />
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-[10px] font-bold text-gray-400 leading-none truncate">
                                {activeSymbol}
                              </span>
                              <AnimatePresence mode="popLayout">
                                {showDeltaOnBox && (
                                  <motion.span
                                    key={`${txDelta.type}-${txDelta.amount}`}
                                    initial={{ opacity: 0, y: 4, scale: 0.9 }}
                                    animate={{ opacity: 1, y: 0, scale: 1 }}
                                    exit={{ opacity: 0 }}
                                    className={`text-[9px] sm:text-[10px] font-black px-1.5 py-0.5 rounded shrink-0 ${
                                      txDelta.type === 'add'
                                        ? 'bg-emerald-500/20 text-emerald-300'
                                        : 'bg-blue-500/20 text-blue-300'
                                    }`}
                                  >
                                    +{txDelta.amount}
                                  </motion.span>
                                )}
                              </AnimatePresence>
                            </div>
                            <div
                              className={`mt-1 font-black text-white tracking-tight leading-none tabular-nums truncate ${
                                isLongPrimary ? 'text-[11px] sm:text-[13.5px]' : 'text-sm sm:text-[16px]'
                              }`}
                            >
                              {boxBalText}
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Funded Assets Selector */}
              <AssetSelector
                assets={currentAssets}
                selectedSymbol={activeSymbol}
                onSelect={isWithdrawMode ? handleSelectWithdrawAsset : handleSelectFundAsset}
                accent={isWithdrawMode ? 'blue' : 'emerald'}
                emptyLabel={isWithdrawMode ? 'No funds in Agent Wallet.' : 'No available funds in Main Wallet.'}
              />

              {currentSelected && (
                <>
                  {/* Unified Amount Input + Presets Card */}
                  <div className="p-3 rounded-xl bg-[#080d16] border border-white/10 space-y-2.5">
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={rawInputStr}
                        onChange={(e) => handleAmountChange(e.target.value)}
                        placeholder={activeSymbol.toUpperCase() === 'CIRBTC' ? '0.00000000' : '0.00'}
                        className={`flex-1 min-w-0 bg-white/[0.04] border rounded-xl px-3 py-2 text-base font-bold focus:outline-none transition-colors ${
                          isInsufficientBalance
                            ? 'border-red-500/60 focus:border-red-500 text-red-300'
                            : isWithdrawMode
                              ? 'border-white/10 focus:border-blue-500/60 text-white'
                              : 'border-white/10 focus:border-emerald-500/60 text-white'
                        }`}
                      />
                      <div className="px-2.5 py-2 rounded-xl bg-white/[0.04] border border-white/10 flex items-center gap-1.5 shrink-0">
                        {currentSelected.iconImg && (
                          <img src={currentSelected.iconImg} alt={activeSymbol} className="w-4 h-4 rounded-full" />
                        )}
                        <span className="text-xs font-bold text-white">{activeSymbol}</span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className={`text-xs font-medium shrink-0 ${isInsufficientBalance ? 'text-red-400 font-semibold' : 'text-dark-muted'}`}>
                        {isInsufficientBalance
                          ? `Available: ${formatBalanceDisplay(sourceMeta.bal, activeSymbol)} ${activeSymbol}`
                          : usdEstimate !== null
                            ? `≈ $${usdEstimate.toFixed(2)}`
                            : ''}
                      </span>
                      <div className="grid grid-cols-4 gap-1.5 flex-1 max-w-[260px]">
                        {ratioButtons.map((r) => {
                          const targetStr = formatAmountInput(currentSelected.balance * r.factor, activeSymbol);
                          const isPresetActive = rawInputStr !== '' && rawInputStr === targetStr;
                          return (
                            <button
                              key={r.label}
                              type="button"
                              disabled={!currentSelected.hasBalance}
                              onClick={() => {
                                clearFeedback();
                                setInputStr(targetStr);
                              }}
                              className={`py-1.5 rounded-lg text-[11px] font-bold border transition-all disabled:opacity-40 disabled:cursor-not-allowed ${
                                isPresetActive && currentSelected.hasBalance
                                  ? isWithdrawMode
                                    ? 'bg-blue-500/15 border-blue-400/70 text-white'
                                    : 'bg-emerald-500/15 border-emerald-400/70 text-white'
                                  : 'bg-white/[0.03] border-white/10 text-gray-300 hover:border-white/25 hover:text-white'
                              }`}
                            >
                              {r.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {/* Summary Card: After Transfer & Network Fee */}
                  <div className="p-3 rounded-xl bg-[#080d16] border border-white/10 space-y-1.5 text-xs">
                    {hasValidAmount && afterSourceBal !== null && afterDestBal !== null && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-dark-muted">{isWithdrawMode ? 'After withdraw' : 'After deposit'}</span>
                        <span className="font-medium text-gray-300">
                          {isWithdrawMode ? 'Agent' : 'Main'}{' '}
                          <strong className="text-white">{formatBalanceDisplay(afterSourceBal, activeSymbol)}</strong>
                          {' → '}
                          {isWithdrawMode ? 'Main' : 'Agent'}{' '}
                          <strong className="text-white">{formatBalanceDisplay(afterDestBal, activeSymbol)}</strong>
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-dark-muted">Network fee</span>
                      <span className="font-semibold text-gray-200">&lt; 0.001 USDC</span>
                    </div>
                  </div>

                  {/* Submit Action Button */}
                  <button
                    type="button"
                    disabled={busy || !hasValidAmount}
                    onClick={isWithdrawMode ? handleWithdrawSelected : handleFundAgent}
                    className={`w-full py-2.5 rounded-xl text-xs font-bold shadow-lg transition-all ${
                      isInsufficientBalance
                        ? 'bg-red-500/15 border border-red-500/30 text-red-400 cursor-not-allowed shadow-none'
                        : btnSuccessLabel
                          ? isWithdrawMode
                            ? 'bg-cyan-500 text-white shadow-cyan-500/25 disabled:opacity-50'
                            : 'bg-emerald-500 text-white shadow-emerald-500/25 disabled:opacity-50'
                          : isWithdrawMode
                            ? 'bg-gradient-to-r from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 text-white shadow-blue-500/20 disabled:opacity-50'
                            : 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white shadow-emerald-500/20 disabled:opacity-50'
                    }`}
                  >
                    {busy
                      ? isWithdrawMode ? 'Withdrawing...' : 'Sending...'
                      : isInsufficientBalance
                        ? 'Insufficient Balance'
                        : !currentSelected.hasBalance
                          ? `No ${activeSymbol} Balance`
                          : btnSuccessLabel
                            ? btnSuccessLabel
                            : isWithdrawMode
                              ? `Withdraw ${displayBtnAmount ? `${displayBtnAmount} ` : ''}${activeSymbol}`
                              : `Deposit ${displayBtnAmount ? `${displayBtnAmount} ` : ''}${activeSymbol}`}
                  </button>

                  {lastTx?.hash && (
                    <div
                      className={`px-3 py-2 rounded-xl border flex items-center justify-between gap-2 text-xs ${
                        lastTx.type === 'withdraw'
                          ? 'bg-blue-500/10 border-blue-500/25'
                          : 'bg-emerald-500/10 border-emerald-500/25'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-mono text-[11px] text-gray-300 truncate">
                          {lastTx.hash.slice(0, 6)}...{lastTx.hash.slice(-4)}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(lastTx.hash);
                            setCopiedTxHash(true);
                            setTimeout(() => setCopiedTxHash(false), 1800);
                          }}
                          className="text-[10px] font-semibold text-gray-400 hover:text-white transition-colors shrink-0"
                          title="Copy transaction hash"
                        >
                          {copiedTxHash ? <span className="text-emerald-400">Copied</span> : 'Copy'}
                        </button>
                      </div>
                      <a
                        href={`${resolvedExplorerUrl}/tx/${lastTx.hash}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`inline-flex items-center gap-1 font-bold shrink-0 hover:underline ${
                          lastTx.type === 'withdraw'
                            ? 'text-cyan-400 hover:text-cyan-300'
                            : 'text-emerald-400 hover:text-emerald-300'
                        }`}
                      >
                        <span>View Transaction</span>
                        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                        </svg>
                      </a>
                    </div>
                  )}
                </>
              )}

              <div className="pt-2 border-t border-white/[0.06] flex items-center justify-between gap-2">
                <div
                  role="tablist"
                  aria-label="Wallet action mode"
                  className="inline-flex items-center p-0.5 rounded-xl bg-[#080d16] border border-white/10"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={!isWithdrawMode}
                    disabled={busy}
                    onClick={() => switchManageTab('fund')}
                    className={`px-2.5 py-1 rounded-[9px] text-[11px] font-bold transition-all inline-flex items-center gap-1 disabled:opacity-50 ${
                      !isWithdrawMode
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/35 shadow-sm'
                        : 'border border-transparent text-gray-400 hover:text-gray-200'
                    }`}
                  >
                    <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" />
                    </svg>
                    <span>Deposit</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isWithdrawMode}
                    disabled={busy}
                    onClick={() => switchManageTab('return')}
                    className={`px-2.5 py-1 rounded-[9px] text-[11px] font-bold transition-all inline-flex items-center gap-1 disabled:opacity-50 ${
                      isWithdrawMode
                        ? 'bg-blue-500/15 text-cyan-300 border border-blue-500/35 shadow-sm'
                        : 'border border-transparent text-gray-400 hover:text-gray-200'
                    }`}
                  >
                    <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M7 17L17 7m0 0H9m8 0v8" />
                    </svg>
                    <span>Withdraw</span>
                  </button>
                </div>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    onAgentLocked?.();
                    onClose();
                  }}
                  className="text-[11px] font-semibold text-dark-muted hover:text-gray-200 transition-colors inline-flex items-center gap-1 shrink-0"
                >
                  <svg className="w-3 h-3 opacity-75" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                  </svg>
                  <span>Lock Session</span>
                </button>
              </div>
            </div>
          )}
        </motion.div>
      </div>
    </AnimatePresence>
  );
}
