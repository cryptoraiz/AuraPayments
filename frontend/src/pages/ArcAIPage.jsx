import { useState, useRef, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAccount, useConnect, useBalance, useSwitchChain } from 'wagmi';
import { v4 as uuidv4 } from 'uuid';
import confetti from 'canvas-confetti';
import { useActiveArcChain } from '../hooks/useActiveArcChain';
import { arcMainnet, arcTestnet } from '../config/wagmi';
import WalletModal from '../components/ui/WalletModal';
import SwapModal from '../components/ui/SwapModal';
import BridgeModal from '../components/ui/BridgeModal';
import AgentWalletModal from '../components/ui/AgentWalletModal';
import { getTokenBySymbol } from '../config/tokens';
import { getChainById, getAllChains } from '../config/chains';
import { toRaw } from '../utils/chainUtils';
import {
  fetchUniswapArcQuote,
  estimateAssetValueInUsdc,
  fetchLiveTokenUsdRates,
} from '../utils/uniswapArc';
import {
  executeCctpBridge,
  fetchChainErc20Balance,
  fetchExternalUsdcBalances,
} from '../utils/cctpBridge';
import {
  getCachedAgentSession,
  clearCachedAgentSession,
  fetchCircleAgentStatus,
  fetchAgentBalances,
  fundAgentFromMainWallet,
  withdrawAgentToMainWallet,
  executeAgentUniswapSwap,
  createCircleAgentCctpExecutor,
} from '../utils/agentWallet';
import { saveTrade, savePaymentLink } from '../utils/localStorage';
import { invoiceAPI } from '../services/invoiceService';
import { motion, AnimatePresence } from 'framer-motion';

export default function ArcAIPage() {
  const navigate = useNavigate();
  const { address, isConnected } = useAccount();
  const { connect, connectors } = useConnect();
  const { switchChainAsync } = useSwitchChain();
  const { chainId, isMainnet, isTestnet, networkName, explorerUrl, explorerName } = useActiveArcChain();

  const eurcToken = getTokenBySymbol('EURC', chainId);
  const cirbtcToken = getTokenBySymbol('cirBTC', chainId);
  const usdtToken = isTestnet ? getTokenBySymbol('USDT', chainId) : null;

  const { data: balanceData, refetch: refetchBalance } = useBalance({
    address,
    chainId,
    query: {
      enabled: !!address,
      refetchInterval: 3_000,
      staleTime: 1_000,
    }
  });
  const { data: eurcBalData, refetch: refetchEurcBalance } = useBalance({
    address,
    token: eurcToken?.address,
    chainId,
    query: {
      enabled: !!address && !!eurcToken?.address,
      refetchInterval: 5_000,
      staleTime: 2_000,
    }
  });
  const { data: cirbtcBalData, refetch: refetchCirbtcBalance } = useBalance({
    address,
    token: cirbtcToken?.address,
    chainId,
    query: {
      enabled: !!address && !!cirbtcToken?.address,
      refetchInterval: 5_000,
      staleTime: 2_000,
    }
  });
  const { data: usdtBalData, refetch: refetchUsdtBalance } = useBalance({
    address,
    token: usdtToken?.address,
    chainId,
    query: {
      enabled: !!address && !!usdtToken?.address,
      refetchInterval: 5_000,
      staleTime: 2_000,
    }
  });

  const currentUsdcBalance = balanceData ? Number(balanceData.formatted) : 0;
  const currentEurcBalance = eurcBalData ? Number(eurcBalData.formatted) : 0;
  const currentCirbtcBalance = cirbtcBalData ? Number(cirbtcBalData.formatted) : 0;
  const currentUsdtBalance = usdtBalData ? Number(usdtBalData.formatted) : 0;

  const getTokenBalance = (symbol) => {
    const sym = (symbol || 'USDC').toUpperCase();
    if (sym === 'EURC') return currentEurcBalance;
    if (sym === 'CIRBTC') return currentCirbtcBalance;
    if (sym === 'USDT') return currentUsdtBalance;
    return currentUsdcBalance;
  };

  // Dedicated Agent Wallet (Encrypted Local Keystore + Zero-Popup Session Signer)
  const [unlockedAgent, setUnlockedAgent] = useState(null);
  const [storedAgentAddr, setStoredAgentAddr] = useState(null);
  const [hasAgentKey, setHasAgentKey] = useState(false);
  const [agentBalances, setAgentBalances] = useState({ USDC: 0, EURC: 0, cirBTC: 0, USDT: 0 });
  const [isAgentModalOpen, setIsAgentModalOpen] = useState(false);
  const [agentModalSection, setAgentModalSection] = useState('auto');
  const [agentModalAsset, setAgentModalAsset] = useState(null);
  const [agentModalAmount, setAgentModalAmount] = useState(null);

  const openAgentModal = (section = 'auto', options = {}) => {
    setAgentModalSection(section);
    setAgentModalAsset(options?.asset || null);
    setAgentModalAmount(options?.amount ?? null);
    setIsAgentModalOpen(true);
  };

  const refreshAgentBalances = async (addrOverride = null) => {
    const targetAddr = addrOverride || unlockedAgent?.address || storedAgentAddr;
    if (!targetAddr) {
      setAgentBalances({ USDC: 0, EURC: 0, cirBTC: 0, USDT: 0 });
      return;
    }
    const bals = await fetchAgentBalances(targetAddr, chainId);
    setAgentBalances(bals);
  };

  const getAgentTokenBalance = (symbol) => {
    const sym = (symbol || 'USDC').toUpperCase();
    if (sym === 'EURC') return agentBalances.EURC || 0;
    if (sym === 'CIRBTC') return agentBalances.cirBTC || 0;
    if (sym === 'USDT') return agentBalances.USDT || 0;
    return agentBalances.USDC || 0;
  };

  const [externalBalances, setExternalBalances] = useState({});
  const extBalFetchedAtRef = useRef(0);

  const refreshExternalBalances = async (force = false) => {
    if (!address || !isConnected) {
      setExternalBalances({});
      return {};
    }
    const age = Date.now() - extBalFetchedAtRef.current;
    if (!force && age < 20_000 && Object.keys(externalBalances).length > 0) {
      return externalBalances;
    }
    try {
      const ext = await Promise.race([
        fetchExternalUsdcBalances(address, isTestnet),
        new Promise((resolve) => setTimeout(() => resolve(null), 2600)),
      ]);
      if (ext && Object.keys(ext).length > 0) {
        extBalFetchedAtRef.current = Date.now();
        setExternalBalances(ext);
        return ext;
      }
    } catch (_) {}
    return externalBalances;
  };

  useEffect(() => {
    if (!address || !isConnected) {
      setExternalBalances({});
      extBalFetchedAtRef.current = 0;
      return;
    }
    refreshExternalBalances(true);
  }, [address, isConnected, isTestnet]);

  const refetchAllBalances = async () => {
    await Promise.all([
      refetchBalance?.(),
      refetchEurcBalance?.(),
      refetchCirbtcBalance?.(),
      refetchUsdtBalance?.(),
      refreshAgentBalances(),
      refreshExternalBalances(true),
    ]);
  };

  useEffect(() => {
    const targetAddr = unlockedAgent?.address || storedAgentAddr;
    if (!isAgentModalOpen || !targetAddr) return;
    refreshAgentBalances(targetAddr);
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshAgentBalances(targetAddr);
      }
    }, 4_000);
    return () => clearInterval(id);
  }, [isAgentModalOpen, unlockedAgent?.address, storedAgentAddr, chainId]);

  useEffect(() => {
    let active = true;
    setUnlockedAgent(null);
    if (!address || !isConnected) {
      setStoredAgentAddr(null);
      setHasAgentKey(false);
      setAgentBalances({ USDC: 0, EURC: 0, cirBTC: 0, USDT: 0 });
      return;
    }

    const cached = getCachedAgentSession(address, chainId);
    if (cached) {
      setUnlockedAgent({
        address: cached.address,
        sessionToken: cached.sessionToken,
        expiresAt: cached.expiresAt,
        chainId: cached.chainId,
      });
      setHasAgentKey(true);
      setStoredAgentAddr(cached.address);
      fetchAgentBalances(cached.address, chainId).then((b) => {
        if (active) setAgentBalances(b);
      });
    } else {
      fetchCircleAgentStatus(address, chainId).then((status) => {
        if (!active) return;
        setHasAgentKey(Boolean(status?.exists));
        setStoredAgentAddr(status?.agentAddress || null);
        if (status?.agentAddress) {
          fetchAgentBalances(status.agentAddress, chainId).then((b) => {
            if (active) setAgentBalances(b);
          });
        } else {
          setAgentBalances({ USDC: 0, EURC: 0, cirBTC: 0, USDT: 0 });
          setSpentAmount(0);
        }
      });
    }

    return () => {
      active = false;
    };
  }, [address, isConnected, chainId]);

  const [isWalletModalOpen, setIsWalletModalOpen] = useState(false);
  const [isSwapModalOpen, setIsSwapModalOpen] = useState(false);
  const [swapModalData, setSwapModalData] = useState(null);
  const [isBridgeModalOpen, setIsBridgeModalOpen] = useState(false);
  const [bridgeModalData, setBridgeModalData] = useState(null);
  const [copiedHash, setCopiedHash] = useState(null);
  const [executedActions, setExecutedActions] = useState(new Set());
  const [executingMsgIdx, setExecutingMsgIdx] = useState(null);
  const [mobileView, setMobileView] = useState('chat'); // 'chat' | 'status'

  // Autonomous Mode & Spending Guardrails (Only active when wallet is connected)
  const [isAutonomousMode, setIsAutonomousMode] = useState(false);
  const [spendingLimit, setSpendingLimit] = useState(() => {
    if (typeof window === 'undefined') return 10;
    const saved = localStorage.getItem('aura_agent_spending_limit');
    return saved ? Number(saved) : 10;
  });
  const [spentAmount, setSpentAmount] = useState(() => {
    if (typeof window === 'undefined') return 0;
    const saved = localStorage.getItem('aura_agent_spent_amount');
    return saved ? Number(saved) : 0;
  });
  const [isLimitModalOpen, setIsLimitModalOpen] = useState(false);
  const [customLimitInput, setCustomLimitInput] = useState('10');
  const [resetUsageOnSave, setResetUsageOnSave] = useState(false);
  const [tokenUsdRates, setTokenUsdRates] = useState({ USDC: 1, USDT: 1, EURC: null, cirBTC: null });

  const openLimitModal = (initialVal = spendingLimit) => {
    const numVal = Number(initialVal) || spendingLimit;
    setCustomLimitInput(String(numVal));
    setResetUsageOnSave(spentAmount >= numVal);
    setIsLimitModalOpen(true);
  };

  const handleLimitInputChange = (valStr) => {
    setCustomLimitInput(valStr);
    const parsed = parseFloat(valStr);
    if (!isNaN(parsed) && parsed > 0) {
      setResetUsageOnSave(spentAmount >= parsed);
    }
  };

  const remainingLimit = Math.max(0, spendingLimit - spentAmount);

  useEffect(() => {
    let active = true;
    fetchLiveTokenUsdRates(chainId)
      .then((rates) => {
        if (active && rates) setTokenUsdRates(rates);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [chainId]);

  const getSyncEstimatedUsdcValue = (symbol, amount, payloadEquiv = null) => {
    const numAmt = Number(amount || 0);
    if (!Number.isFinite(numAmt) || numAmt <= 0) return 0;
    const symUpper = String(symbol || 'USDC').toUpperCase();
    if (symUpper === 'USDC' || symUpper === 'USDT') return numAmt;
    if (typeof payloadEquiv === 'number' && Number.isFinite(payloadEquiv)) return payloadEquiv;
    const rateKey = symUpper === 'CIRBTC' ? 'cirBTC' : symUpper;
    const unitRate = tokenUsdRates?.[rateKey];
    return typeof unitRate === 'number' && unitRate > 0 ? numAmt * unitRate : null;
  };

  // Sync autonomous mode state with wallet connection
  useEffect(() => {
    if (!isConnected) {
      setIsAutonomousMode(false);
    } else {
      const saved = localStorage.getItem('aura_agent_autonomous_mode');
      if (saved === 'true') {
        setIsAutonomousMode(true);
      }
    }
  }, [isConnected]);

  useEffect(() => {
    if (isConnected) {
      localStorage.setItem('aura_agent_autonomous_mode', String(isAutonomousMode));
    }
  }, [isAutonomousMode, isConnected]);

  useEffect(() => {
    localStorage.setItem('aura_agent_spending_limit', String(spendingLimit));
  }, [spendingLimit]);

  useEffect(() => {
    localStorage.setItem('aura_agent_spent_amount', String(spentAmount));
  }, [spentAmount]);

  // Notebook / Compact Screen Detection (strictly false on desktop monitors)
  const [isNotebook, setIsNotebook] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.innerWidth < 1280 || (window.innerHeight < 700 && window.innerWidth < 1440);
  });

  useEffect(() => {
    const checkNotebook = () => {
      if (typeof window === 'undefined') return;
      setIsNotebook(window.innerWidth < 1280 || (window.innerHeight < 700 && window.innerWidth < 1440));
    };
    checkNotebook();
    window.addEventListener('resize', checkNotebook);
    return () => window.removeEventListener('resize', checkNotebook);
  }, []);
  const activeEngine = (isAutonomousMode && isConnected) ? 'Aura Autonomous' : 'Aura Copilot';
  const [messages, setMessages] = useState([
    { role: 'assistant', content: 'Welcome to Aura Terminal! ⚡ I can prepare cross-chain swaps, bridge tokens across networks via CCTP, or generate instant B2B on-chain invoices. How can I assist you today?' }
  ]);
  const [input, setInput] = useState('');
  const messagesEndRef = useRef(null);
  const logsEndRef = useRef(null);
  const [logs, setLogs] = useState([
    "[SYSTEM] Initializing Aura Agent Stack...",
    `[SYSTEM] Connected to ${networkName}.`,
    "[AGENT] Model: Aura Core Engine.",
    "[AGENT] Monitoring cross-chain routes & gas...",
    "[AGENT] Aura Core Engine active."
  ]);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  useEffect(() => {
    logsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  const prevChainIdRef = useRef(chainId);
  useEffect(() => {
    if (prevChainIdRef.current !== chainId) {
      prevChainIdRef.current = chainId;
      addLog(`[SYSTEM] Network switched to ${networkName}.`);
      refetchAllBalances();
    }
  }, [chainId, networkName, refetchBalance]);

  const addLog = (text) => {
    setLogs(prev => [...prev, text]);
  };

  const handleResetChat = () => {
    setMessages([
      { role: 'assistant', content: 'Welcome to Aura Terminal! ⚡ I can prepare cross-chain swaps, bridge tokens across networks via CCTP, or generate instant B2B on-chain invoices. How can I assist you today?' }
    ]);
    setInput('');
    setLogs([
      "[SYSTEM] Initializing Aura Agent Stack...",
      `[SYSTEM] Connected to ${networkName}.`,
      "[AGENT] Model: Aura Core Engine.",
      "[AGENT] Monitoring cross-chain routes & gas...",
      "[AGENT] Aura Core Engine active.",
      "[SYSTEM] Chat session restarted."
    ]);
  };

  const handleSend = async (textOverride = null) => {
    const textToSend = textOverride !== null ? textOverride : input;
    if (!textToSend.trim()) return;

    const newMessages = [...messages, { role: 'user', content: textToSend }];
    setMessages(newMessages);
    if (textOverride === null) setInput('');
    
    addLog(`[USER] Received: "${textToSend.substring(0, 20)}..."`);
    addLog(`[AGENT] Processing NLP (Aura Engine)...`);

    try {
      let data = null;
      let latestExtBalances = externalBalances;
      if (address && isConnected && /(?:abast|abate|carreg|fund|top\s*up|traz|pont|bridg|arbit|optim|ether|polyg|base|saldo|saldos|sadlo|balance|balances|portfolio|portifolio|quanto\s+(?:eu\s+)?tenho|meus\s+ativos)/i.test(textToSend)) {
        latestExtBalances = await refreshExternalBalances(false);
      }
      const payloadBody = {
        messages: newMessages,
        userAddress: address,
        networkName,
        chainId,
        usdcBalance: currentUsdcBalance,
        tokenBalances: {
          USDC: currentUsdcBalance,
          EURC: currentEurcBalance,
          cirBTC: currentCirbtcBalance,
          ...(isTestnet ? { USDT: currentUsdtBalance } : {})
        },
        externalBalances: latestExtBalances,
        agentWallet: {
          exists: Boolean(hasAgentKey || unlockedAgent?.address || storedAgentAddr),
          unlocked: Boolean(unlockedAgent?.sessionToken && unlockedAgent?.address),
          address: unlockedAgent?.address || storedAgentAddr || null,
          balances: {
            USDC: agentBalances.USDC || 0,
            EURC: agentBalances.EURC || 0,
            cirBTC: agentBalances.cirBTC || 0,
            ...(isTestnet ? { USDT: agentBalances.USDT || 0 } : {})
          }
        },
        isAutonomousMode,
        spendingLimit,
        remainingLimit
      };

      try {
        const res = await fetch('/api/agent/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payloadBody)
        });
        if (res.ok) {
          data = await res.json();
        }
      } catch (localErr) {
        // Fallback for local development if Vite proxy is offline
      }

      // If local request failed or returned invalid response, fallback to production backend
      if (!data || !data.message) {
        const prodRes = await fetch('https://www.aurapayments.xyz/api/agent/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payloadBody)
        });
        if (prodRes.ok) {
          data = await prodRes.json();
        }
      }

      if (data && data.message) {
        const userAskedForCap = /\b(teto|limite|cap|cota|allowance|safe\s*cap)\b/i.test(textToSend || '');
        const cleanedContent = userAskedForCap
          ? data.message.content
          : String(data.message.content || '').replace(/\n?•\s*\*\*(?:Teto Restante|Remaining Cap):\*\*[^\n]*/gi, '');

        setMessages(prev => [...prev, { 
          role: 'assistant', 
          content: cleanedContent, 
          action: data.action || null,
          choices: Array.isArray(data.message?.choices) ? data.message.choices : (Array.isArray(data.choices) ? data.choices : null),
        }]);
        
        if (data.action) {
          if (data.action.payload?.isAutonomous) {
            addLog(`[POLICY] Approved within Safe Cap (${data.action.payload.amount} <= ${remainingLimit.toFixed(2)} USDC)`);
            addLog(`[AUTONOMOUS] Action ready for autonomous execution.`);
          } else {
            addLog(`[AGENT] Prepared action: ${data.action.action}`);
          }
        } else {
          addLog(`[AGENT] Response via Aura Core Engine.`);
        }
      } else {
        setMessages(prev => [...prev, { role: 'assistant', content: "An error occurred." }]);
        addLog(`[ERROR] Invalid response from AI engine.`);
      }
    } catch (e) {
      addLog(`[ERROR] Connection failed.`);
      setMessages(prev => [...prev, { role: 'assistant', content: "Connection error to the agent server." }]);
    }
  };

  const handleSwapSuccess = async (swapResult) => {
    try {
      confetti({ particleCount: 100, spread: 70, origin: { y: 0.6 } });
    } catch (_) {}

    const hash = swapResult?.hash;
    const fromSymbol = swapResult?.tokenIn?.symbol || swapModalData?.tokenIn?.symbol || 'USDC';
    const toSymbol = swapResult?.tokenOut?.symbol || swapModalData?.tokenOut?.symbol || 'EURC';
    const amtIn = swapResult?.amountIn || swapModalData?.amountIn;
    const amtOut = swapResult?.amountOut || swapModalData?.amountOut;

    addLog(`[AGENT] Swap completed on-chain! ${hash ? `Tx: ${hash.slice(0, 10)}...${hash.slice(-8)}` : 'Confirmed'}`);
    addLog(`[SYSTEM] Balances updated.`);
    refetchBalance?.();

    if (isAutonomousMode && amtIn) {
      const parsedAmt = Number(amtIn) || 0;
      const valRes = await estimateAssetValueInUsdc({ symbol: fromSymbol, amount: parsedAmt, chainId });
      const debitUsdc = valRes?.priced && valRes.usdcValue !== null
        ? Number(valRes.usdcValue.toFixed(2))
        : (fromSymbol.toUpperCase() === 'USDC' ? parsedAmt : 0);

      if (debitUsdc > 0) {
        setSpentAmount(prev => {
          const nextSpent = prev + debitUsdc;
          const newRemaining = Math.max(0, spendingLimit - nextSpent);
          const assetTag = fromSymbol.toUpperCase() !== 'USDC' ? `${parsedAmt} ${fromSymbol} (~${debitUsdc.toFixed(2)} USDC)` : `${debitUsdc} USDC`;
          addLog(`[POLICY] Cap debit recorded: ${assetTag}. Remaining cap: ${newRemaining.toFixed(2)} USDC`);
          return nextSpent;
        });
      }
    }

    if (hash) {
      setMessages(prev => [...prev, {
        role: 'assistant',
        content: `🎉 **Swap Executed Successfully!**\n\nSwapped **${amtIn} ${fromSymbol}** for **${amtOut ? `~${amtOut} ` : ''}${toSymbol}** directly on ${networkName}.`,
        txHash: hash
      }]);
    }
  };

  const handleBridgeSuccess = (bridgeResult) => {
    try {
      confetti({ particleCount: 100, spread: 70, origin: { y: 0.6 } });
    } catch (_) {}

    const burnHash = bridgeResult?.burnTxHash || bridgeResult?.receiveTxHash;
    const receiveHash = bridgeResult?.receiveTxHash || '';
    const amt = bridgeResult?.amount || bridgeModalData?.amount;
    const fromChainObj = bridgeResult?.fromChain || bridgeModalData?.fromChain;
    const destChainObj = bridgeResult?.toChain || bridgeModalData?.toChain;
    const fromName = fromChainObj?.name || networkName;
    const destName = destChainObj?.name || 'Destination Chain';
    const isInbound = Number(fromChainObj?.id) !== Number(chainId);
    const receiverTag = bridgeModalData?.targetWallet === 'agent' ? 'Agent Wallet' : 'Main Wallet';
    const destExplorerUrl = destChainObj?.explorer || '';

    addLog(`[AGENT] CCTP Bridge initiated & verified! ${burnHash ? `Tx: ${burnHash.slice(0, 10)}...${burnHash.slice(-8)}` : ''}`);
    addLog(`[SYSTEM] Cross-chain burn verified by Circle.`);
    refetchAllBalances();

    if (!isInbound && isAutonomousMode && amt) {
      const parsedAmt = Number(amt) || 0;
      setSpentAmount(prev => {
        const nextSpent = prev + parsedAmt;
        const newRemaining = Math.max(0, spendingLimit - nextSpent);
        addLog(`[POLICY] Cap debit recorded: ${parsedAmt} USDC. Remaining cap: ${newRemaining.toFixed(2)} USDC`);
        return nextSpent;
      });
    }

    const summaryText = isInbound
      ? `🌉 **Cross-Chain Bridge Completed!**\n\nBridged **${amt} USDC** from **${fromName}** to **${receiverTag}** on **${destName}** via Circle CCTP.`
      : `🌉 **Cross-Chain Bridge Completed!**\n\nBridged **${amt} USDC** from ${fromName} to **${destName}** via Circle CCTP.`;

    setMessages(prev => [...prev, {
      role: 'assistant',
      content: summaryText,
      ...(burnHash && !isInbound ? { txHash: burnHash } : {}),
      destTxHash: receiveHash,
      destChainName: destName,
      destExplorerUrl
    }]);
  };

  const executeAIAction = async (actionDetails, msgIdx) => {
    if (!isConnected || !address) {
      setIsWalletModalOpen(true);
      return;
    }
    
    if (!actionDetails) return;

    if (actionDetails.action === 'UI_PREPARE_SWAP') {
      const { amount, from, to } = actionDetails.payload || {};
      const swapAmount = Number(amount || 0);
      const fromSymbol = (from || 'USDC').toUpperCase();

      let tIn = getTokenBySymbol(from || 'USDC', chainId);
      let tOut = getTokenBySymbol(to || 'EURC', chainId);

      if (!tIn || !tOut) {
        const invalidSym = (!tIn ? from : to) || 'Token';
        const validList = isMainnet ? 'USDC, EURC, cirBTC' : 'USDC, EURC, USDT, cirBTC';
        addLog(`[SECURITY] Blocked swap: ${invalidSym} does not exist on ${networkName}`);
        setMessages(prev => [...prev, {
          role: 'assistant',
          content: `⚠️ **Token Not Available on ${networkName}:** The token **${invalidSym}** does not exist on **${networkName}** yet.\n\n• Supported tokens for swap on ${networkName}: **${validList}**.`
        }]);
        return;
      }

      if (tIn.symbol.toUpperCase() === tOut.symbol.toUpperCase()) {
        const fallbackOut = isMainnet ? 'EURC' : 'USDT';
        tOut = getTokenBySymbol(fallbackOut, chainId);
      }

      const rawIn = toRaw(amount, tIn.decimals);

      // ==========================================
      // AUTONOMOUS MODE: ZERO-POPUP EXECUTION VIA AGENT WALLET (VALUE-NORMALIZED IN USDC)
      // ==========================================
      let valRes = { usdcValue: swapAmount, priced: true, source: '1:1' };
      if (isAutonomousMode && fromSymbol !== 'USDC' && fromSymbol !== 'USDT') {
        valRes = await estimateAssetValueInUsdc({ symbol: fromSymbol, amount: swapAmount, chainId });
        if (!valRes?.priced || valRes.usdcValue === null) {
          addLog(`[SECURITY] Could not verify live USD rate for ${tIn.symbol}. Switching to manual approval.`);
        }
      }

      const debitUsdc = valRes?.priced && valRes.usdcValue !== null
        ? Number(valRes.usdcValue.toFixed(2))
        : null;
      const isWithinCap = isAutonomousMode && debitUsdc !== null && debitUsdc <= remainingLimit;
      const isCopilotAgentSwap = !isAutonomousMode && actionDetails.payload?.sourceWallet === 'agent';

      if ((isWithinCap || isCopilotAgentSwap) && isMainnet) {
        if (!unlockedAgent?.sessionToken || !unlockedAgent?.address) {
          addLog('[AGENT WALLET] Create or authorize your Circle Agent Wallet to run zero-popup swaps.');
          openAgentModal(hasAgentKey ? 'unlock' : 'create');
          return;
        }

        const agentBal = getAgentTokenBalance(fromSymbol);
        if (swapAmount > agentBal) {
          addLog(`[AGENT WALLET] Insufficient Agent balance (${agentBal.toFixed(4)} < ${swapAmount} ${tIn.symbol}).`);
          openAgentModal('fund');
          return;
        }

        setExecutingMsgIdx(msgIdx);
        const capLabel = fromSymbol !== 'USDC' ? `${swapAmount} ${tIn.symbol} (~${(debitUsdc ?? 0).toFixed(2)} USDC)` : `${swapAmount} USDC`;
        if (isWithinCap) {
          addLog(`[AUTONOMOUS] Policy verified: ${capLabel} <= ${remainingLimit.toFixed(2)} USDC cap.`);
        }
        addLog(`[AGENT WALLET] Routing swap via Circle Agent Wallet on Uniswap V3 (${tIn.symbol} -> ${tOut.symbol})...`);

        try {
          const { txHash: hash, calculatedOut } = await executeAgentUniswapSwap({
            ownerAddress: address,
            agentAddress: unlockedAgent.address,
            sessionToken: unlockedAgent.sessionToken,
            chainId,
            tokenIn: tIn,
            tokenOut: tOut,
            rawIn,
            onLog: addLog,
          });
          addLog(`[CONFIRMED] Swap finalized via Agent Wallet! ✅`);

          saveTrade({
            type: 'Swap',
            walletAddress: address,
            txHash: hash,
            tokenIn: tIn.symbol,
            tokenOut: tOut.symbol,
            amountIn: String(amount),
            amountOut: calculatedOut,
            status: 'Confirmed',
            chainId,
            provider: 'Uniswap V3 (Agent Wallet)'
          });

          if (isWithinCap && debitUsdc !== null) {
            setSpentAmount(prev => {
              const nextSpent = prev + debitUsdc;
              addLog(`[POLICY] Session spend updated: ${nextSpent.toFixed(2)} / ${spendingLimit.toFixed(2)} USDC`);
              return nextSpent;
            });
          }

          setExecutedActions(prev => new Set([...prev, msgIdx]));

          try {
            confetti({ particleCount: 90, spread: 65, origin: { y: 0.6 } });
          } catch (_) {}

          setMessages(prev => [...prev, {
            role: 'assistant',
            content: `⚡ **Swap Completed!**\n\nSwapped **${amount} ${tIn.symbol}** for **${calculatedOut || '~'} ${tOut.symbol}** on Uniswap V3.`,
            txHash: hash,
          }]);

          refetchAllBalances();
        } catch (err) {
          console.error('[Autonomous Swap Error]:', err);
          if (err?.status === 401) {
            clearCachedAgentSession(address);
            setUnlockedAgent(null);
            openAgentModal('unlock');
          }
          addLog(`[AUTONOMOUS ERROR] ${err?.message?.slice(0, 60) || 'Failed to execute direct swap.'}`);
        } finally {
          setExecutingMsgIdx(null);
        }
        return;
      }

      // Check Main Wallet balance for Copilot / Over-Cap flow
      const sourceBalance = getTokenBalance(fromSymbol);
      if (swapAmount > sourceBalance) {
        const balStr = fromSymbol === 'CIRBTC'
          ? (Math.floor((sourceBalance + 1e-12) * 100000000) / 100000000).toFixed(8).replace(/0+$/, '').replace(/\.$/, '') || '0.00'
          : sourceBalance.toFixed(4);
        const displaySym = fromSymbol === 'CIRBTC' ? 'cirBTC' : fromSymbol;
        addLog(`[SECURITY] Blocked swap: Insufficient balance (${balStr} < ${swapAmount} ${displaySym})`);
        setMessages(prev => [...prev, {
          role: 'assistant',
          content: `⚠️ **Insufficient Balance:** Your wallet currently has **${balStr} ${displaySym}**, which is insufficient to swap **${swapAmount} ${displaySym}**. Please top up your wallet or enter a lower amount.`
        }]);
        return;
      }

      // ==========================================
      // COPILOT MODE (Or Over Cap): OPEN VISUAL MODAL WITH STEPS
      // ==========================================
      addLog(`[AGENT] Preparing interactive swap terminal (${amount} ${tIn.symbol} -> ${tOut.symbol})...`);
      let quote = null;
      let calculatedOut = '';

      if (isMainnet) {
        try {
          quote = await fetchUniswapArcQuote({
            tokenIn: tIn,
            tokenOut: tOut,
            amountInRaw: rawIn,
            slippage: 0.5
          });
          if (quote?.amountOutFormatted) {
            calculatedOut = quote.amountOutFormatted;
          }
        } catch (qErr) {
          console.warn('[ArcAIPage] Quote fetch error:', qErr);
        }
      }

      setSwapModalData({
        tokenIn: tIn,
        tokenOut: tOut,
        amountIn: String(amount),
        amountOut: calculatedOut,
        rawAmountIn: rawIn,
        quote,
        slippage: '0.5'
      });
      setIsSwapModalOpen(true);
      return;
    }

    if (actionDetails.action === 'UI_PREPARE_BRIDGE') {
      const { amount, destination, direction, targetWallet } = actionDetails.payload || {};
      const bridgeAmount = Number(amount || 0);
      const isInboundBridge = direction === 'inbound';

      const arcChain = getChainById(chainId);
      
      const allChains = getAllChains();
      const rawDest = (destination || '').trim();
      const cleanDest = rawDest
        .toLowerCase()
        .replace(/\b(network|mainnet|sepolia|chain|pos|l1|l2)\b/g, '')
        .trim();

      let matchedChain = allChains.find(c => {
        if (c.isTestnet !== isTestnet || c.id === chainId) return false;
        const cName = c.name.toLowerCase();
        const cKey = c.key.toLowerCase();
        return (
          cName === rawDest.toLowerCase() ||
          cName === cleanDest ||
          cName.includes(cleanDest) ||
          cleanDest.includes(cName) ||
          cKey.includes(cleanDest)
        );
      });

      if (!matchedChain) {
        matchedChain = allChains.find(c => c.isTestnet === isTestnet && c.id !== chainId);
      }

      if (isInboundBridge) {
        const srcToken = getTokenBySymbol('USDC', matchedChain?.id) || getTokenBySymbol('USDC', chainId);
        const wantsAgentTarget = targetWallet === 'agent' && Boolean(unlockedAgent?.address || storedAgentAddr);
        const targetAddr = wantsAgentTarget ? (unlockedAgent?.address || storedAgentAddr) : address;
        const targetLabel = wantsAgentTarget ? 'Agent Wallet' : 'Main Wallet';

        setExecutingMsgIdx(msgIdx);
        let liveExtBal = null;
        try {
          if (matchedChain?.id && srcToken?.address) {
            const balRes = await fetchChainErc20Balance(matchedChain.id, srcToken.address, address, srcToken.decimals ?? 6);
            if (balRes !== null) {
              liveExtBal = balRes.formatted;
              setExternalBalances((prev) => ({ ...prev, [matchedChain.name]: liveExtBal }));
            }
          }
        } finally {
          setExecutingMsgIdx(null);
        }

        if (liveExtBal !== null && liveExtBal + 1e-12 < bridgeAmount) {
          const balStr = (Math.floor((liveExtBal + 1e-12) * 100) / 100).toFixed(2);
          addLog(`[SECURITY] Blocked bridge: Insufficient USDC on ${matchedChain?.name} (${balStr} < ${bridgeAmount} USDC)`);
          setMessages((prev) => [...prev, {
            role: 'assistant',
            content: `⚠️ **Insufficient Balance on ${matchedChain?.name}:** Your wallet currently has **${balStr} USDC** on **${matchedChain?.name}**, which is insufficient to bridge **${bridgeAmount} USDC**.`,
          }]);
          return;
        }

        addLog(`[AGENT] Initiating inbound CCTP bridge: ${amount} USDC (${matchedChain?.name || destination} -> ${targetLabel})...`);
        setBridgeModalData({
          amount: String(amount),
          fromChain: matchedChain,
          toChain: arcChain,
          token: srcToken,
          receiverAddress: targetAddr,
          targetWallet: wantsAgentTarget ? 'agent' : 'main',
        });
        setIsBridgeModalOpen(true);
        return;
      }

      const bridgeToken = getTokenBySymbol('USDC', chainId);
      const isWithinCap = isAutonomousMode && bridgeAmount <= remainingLimit;
      const isCopilotAgentBridge = !isAutonomousMode && actionDetails.payload?.sourceWallet === 'agent';

      // ==========================================
      // AUTONOMOUS / AGENT-SELECTED EXECUTION VIA AGENT WALLET
      // ==========================================
      if (isWithinCap || isCopilotAgentBridge) {
        if (!unlockedAgent?.sessionToken || !unlockedAgent?.address) {
          addLog('[AGENT WALLET] Create or authorize your Circle Agent Wallet to run zero-popup bridges.');
          openAgentModal(hasAgentKey ? 'unlock' : 'create');
          return;
        }

        const agentUsdcBal = getAgentTokenBalance('USDC');
        if (bridgeAmount > agentUsdcBal) {
          addLog(`[AGENT WALLET] Insufficient Agent USDC (${agentUsdcBal.toFixed(4)} < ${bridgeAmount} USDC).`);
          openAgentModal('fund');
          return;
        }

        setExecutingMsgIdx(msgIdx);
        if (isWithinCap) {
          addLog(`[AUTONOMOUS] Policy verified: ${bridgeAmount} <= ${remainingLimit.toFixed(2)} USDC cap.`);
        }
        addLog(`[AGENT WALLET] Routing CCTP bridge via Circle Agent Wallet (${arcChain?.name} -> ${matchedChain?.name || destination})...`);

        try {
          const cctpExecutor = createCircleAgentCctpExecutor({
            ownerAddress: address,
            agentAddress: unlockedAgent.address,
            sessionToken: unlockedAgent.sessionToken,
          });
          const result = await executeCctpBridge({
            amount: String(amount),
            fromChain: arcChain,
            toChain: matchedChain,
            token: bridgeToken,
            userAddress: unlockedAgent.address,
            receiverAddress: address,
            agentExecutor: cctpExecutor,
            switchChainAsync,
            onLog: (msg) => addLog(`[AUTONOMOUS] ${msg}`),
          });

          addLog(`[CONFIRMED] Bridge finalized via Circle CCTP! ✅`);

          if (isWithinCap) {
            setSpentAmount(prev => {
              const nextSpent = prev + bridgeAmount;
              addLog(`[POLICY] Session spend updated: ${nextSpent.toFixed(2)} / ${spendingLimit.toFixed(2)} USDC`);
              return nextSpent;
            });
          }

          setExecutedActions(prev => new Set([...prev, msgIdx]));

          try {
            confetti({ particleCount: 90, spread: 65, origin: { y: 0.6 } });
          } catch (_) {}

          setMessages(prev => [...prev, {
            role: 'assistant',
            content: `⚡ **Bridge Completed!**\n\nBridged **${amount} USDC** from ${networkName} to **${matchedChain?.name || destination}** via Circle CCTP.`,
            txHash: result?.burnTxHash,
            destTxHash: result?.receiveTxHash || '',
            destChainName: matchedChain?.name || destination,
            destExplorerUrl: matchedChain?.explorer || '',
          }]);

          refetchAllBalances();
        } catch (err) {
          console.error('[Autonomous Bridge Error]:', err);
          if (err?.status === 401) {
            clearCachedAgentSession(address);
            setUnlockedAgent(null);
            openAgentModal('unlock');
          }
          addLog(`[AUTONOMOUS ERROR] ${err?.message?.slice(0, 60) || 'Failed to execute direct bridge.'}`);
        } finally {
          setExecutingMsgIdx(null);
        }
        return;
      }

      if (bridgeAmount > currentUsdcBalance) {
        addLog(`[SECURITY] Blocked bridge: Insufficient balance (${currentUsdcBalance.toFixed(4)} < ${bridgeAmount} USDC)`);
        setMessages(prev => [...prev, {
          role: 'assistant',
          content: `⚠️ **Insufficient Balance:** Your wallet currently has **${currentUsdcBalance.toFixed(4)} USDC**, which is insufficient to bridge **${bridgeAmount} USDC**.`
        }]);
        return;
      }

      // ==========================================
      // COPILOT MODE (Or Over Cap): OPEN VISUAL MODAL WITH STEPS
      // ==========================================
      addLog(`[AGENT] Initiating CCTP bridge: ${amount} USDC -> ${matchedChain?.name || destination}...`);

      setBridgeModalData({
        amount: String(amount),
        fromChain: arcChain,
        toChain: matchedChain,
        token: bridgeToken
      });
      setIsBridgeModalOpen(true);
      return;
    }

    if (actionDetails.action === 'UI_GENERATE_INVOICE') {
      const { amount, currency, clientName, description } = actionDetails.payload || {};
      const invoiceCurrency = (currency || 'USDC').toUpperCase() === 'EURC' ? 'EURC' : 'USDC';

      // Autonomous Mode: create invoice & payment link directly inside chat without leaving Aura AI
      if (isAutonomousMode) {
        setExecutingMsgIdx(msgIdx);
        const formattedAmt = (Number(amount) || 0).toFixed(2);
        const finalClient = clientName || 'Web3 Client';
        const finalDesc = description || 'B2B Invoice';
        addLog(`[AUTONOMOUS] Creating invoice link (${formattedAmt} ${invoiceCurrency} for ${finalClient})...`);

        try {
          const newId = uuidv4();
          const linkData = {
            id: newId,
            creatorAddress: address,
            name: finalClient,
            wallet: address,
            amount: formattedAmt,
            currency: invoiceCurrency,
            description: finalDesc,
            recipientName: finalClient,
            recipientWallet: address,
            createdAt: Date.now(),
            status: 'pending',
            chainId,
            network: networkName,
          };

          savePaymentLink(linkData);
          const linkUrl = `${window.location.origin}/pay/${newId}`;
          window.dispatchEvent(new Event('invoice_updated'));

          try {
            await invoiceAPI.create({
              id: newId,
              fromWallet: address,
              toWallet: address,
              recipientName: finalClient,
              amount: formattedAmt,
              currency: invoiceCurrency,
              description: finalDesc,
              chainId,
              network: networkName,
            });
          } catch (backendErr) {
            console.warn('[Autonomous Invoice] Backend sync notice (preserved locally):', backendErr);
          }

          addLog(`[CONFIRMED] Invoice link generated on ${networkName}! ✅`);
          setExecutedActions(prev => new Set([...prev, msgIdx]));

          try {
            confetti({ particleCount: 70, spread: 60, origin: { y: 0.6 } });
          } catch (_) {}

          setMessages(prev => [...prev, {
            role: 'assistant',
            content: `⚡ **Invoice Created Successfully!**\n\n• **Amount:** ${formattedAmt} ${invoiceCurrency}\n• **Client:** ${finalClient}\n• **Network:** ${networkName}\n• **Payment Link:** ${linkUrl}`,
            invoiceUrl: linkUrl,
          }]);
        } catch (err) {
          console.error('[Autonomous Invoice Error]:', err);
          addLog(`[AUTONOMOUS ERROR] ${err?.message?.slice(0, 50) || 'Failed to create invoice.'}`);
        } finally {
          setExecutingMsgIdx(null);
        }
        return;
      }

      // Copilot Mode: redirect to Invoice Generator for manual review
      addLog(`[USER] Redirecting to Invoice creation for ${clientName}`);
      navigate(`/invoice?amount=${encodeURIComponent(amount || '')}&currency=${encodeURIComponent(invoiceCurrency)}&client=${encodeURIComponent(clientName || '')}&desc=${encodeURIComponent(description || '')}`);
      return;
    }

    if (actionDetails.action === 'UI_AGENT_FUND') {
      const { amount, tokenSymbol, openModalOnly } = actionDetails.payload || {};
      const fundAmt = Number(amount || 0);
      if (!isAutonomousMode) setIsAutonomousMode(true);

      if (!unlockedAgent?.address || !unlockedAgent?.sessionToken) {
        addLog('[AGENT WALLET] Authorize or create your Circle Agent Wallet first.');
        openAgentModal(hasAgentKey ? 'unlock' : 'create', { asset: tokenSymbol || null, amount: fundAmt > 0 ? fundAmt : null });
        return;
      }

      if (openModalOnly || !(fundAmt > 0) || !tokenSymbol) {
        openAgentModal('fund', { asset: tokenSymbol || null, amount: fundAmt > 0 ? fundAmt : null });
        addLog(`[AGENT WALLET] Opening Deposit (${fundAmt || 'choose amount'} ${tokenSymbol || ''})...`.trim());
        return;
      }

      const mainBal = getTokenBalance(tokenSymbol);
      if (fundAmt > mainBal + 1e-12) {
        addLog(`[SECURITY] Insufficient ${tokenSymbol} in Main Wallet.`);
        openAgentModal('fund', { asset: tokenSymbol, amount: fundAmt });
        return;
      }

      setExecutingMsgIdx(msgIdx);
      addLog(`[AGENT WALLET] Sending ${fundAmt} ${tokenSymbol} from Main Wallet to Agent...`);
      try {
        const txHash = await fundAgentFromMainWallet({
          mainAddress: address,
          agentAddress: unlockedAgent.address,
          amount: fundAmt,
          tokenSymbol,
          chainId,
          switchChainAsync,
        });
        addLog(`[CONFIRMED] Deposited ${fundAmt} ${tokenSymbol} into Agent Wallet ✅`);
        setExecutedActions(prev => new Set([...prev, msgIdx]));
        try {
          confetti({ particleCount: 70, spread: 60, origin: { y: 0.6 } });
        } catch (_) {}
        setMessages(prev => [...prev, {
          role: 'assistant',
          content: `⚡ **Deposit Completed!**\n\nAdded **${fundAmt} ${tokenSymbol}** from Main Wallet to your **Agent Wallet**.`,
          txHash,
        }]);
        await refetchAllBalances();
      } catch (err) {
        const msg = err?.code === 4001 ? 'Signature cancelled in wallet.' : (err?.message || 'Failed to deposit to Agent.');
        addLog(`[AGENT WALLET ERROR] ${msg.slice(0, 70)}`);
      } finally {
        setExecutingMsgIdx(null);
      }
      return;
    }

    if (actionDetails.action === 'UI_AGENT_WITHDRAW') {
      const { amount, tokenSymbol, withdrawAll, openModalOnly } = actionDetails.payload || {};
      const wAmt = Number(amount || 0);
      if (!isAutonomousMode) setIsAutonomousMode(true);

      if (!unlockedAgent?.sessionToken || !unlockedAgent?.address) {
        addLog('[AGENT WALLET] Authorize your Agent Wallet session first.');
        openAgentModal(hasAgentKey ? 'unlock' : 'create', { asset: tokenSymbol || null, amount: wAmt > 0 ? wAmt : null });
        return;
      }

      if (openModalOnly || (!withdrawAll && (!(wAmt > 0) || !tokenSymbol))) {
        openAgentModal('return', { asset: tokenSymbol || null, amount: wAmt > 0 ? wAmt : null });
        addLog(`[AGENT WALLET] Opening Withdraw (${withdrawAll ? 'All' : `${wAmt || ''} ${tokenSymbol || ''}`})...`.trim());
        return;
      }

      setExecutingMsgIdx(msgIdx);
      try {
        const res = await withdrawAgentToMainWallet({
          ownerAddress: address,
          sessionToken: unlockedAgent.sessionToken,
          ...(withdrawAll ? {} : { tokenSymbol, amount: wAmt }),
          chainId,
          onLog: addLog,
        });
        addLog(`[CONFIRMED] Withdrew ${res.summary} to Main Wallet ✅`);
        setExecutedActions(prev => new Set([...prev, msgIdx]));
        try {
          confetti({ particleCount: 70, spread: 60, origin: { y: 0.6 } });
        } catch (_) {}
        setMessages(prev => [...prev, {
          role: 'assistant',
          content: `💸 **Withdrawal Completed!**\n\nReturned **${res.summary}** from Agent Wallet to your **Main Wallet**.`,
          txHash: res.primaryTxHash || res.txHashes?.[0] || undefined,
        }]);
        await refetchAllBalances();
      } catch (err) {
        if (err?.status === 401) {
          clearCachedAgentSession(address);
          setUnlockedAgent(null);
          openAgentModal('unlock');
        }
        addLog(`[AGENT WALLET ERROR] ${err?.message?.slice(0, 70) || 'Failed to withdraw from Agent.'}`);
      } finally {
        setExecutingMsgIdx(null);
      }
      return;
    }

    if (actionDetails.action === 'UI_AGENT_SETUP') {
      setIsAutonomousMode(true);
      const targetView = unlockedAgent ? 'fund' : (hasAgentKey ? 'unlock' : 'create');
      openAgentModal(targetView);
      addLog('[AGENT WALLET] Opening Agent Wallet setup...');
      return;
    }

    if (actionDetails.action === 'UI_AGENT_CAP') {
      const { spendingLimit: reqCap } = actionDetails.payload || {};
      if (!isAutonomousMode) setIsAutonomousMode(true);
      openLimitModal(reqCap || spendingLimit);
      addLog('[POLICY] Opening Safe Cap configuration...');
      return;
    }
  };

  const suggestedPrompts = [
    "Check my balances",
    "I want to swap",
    "I want to make a bridge",
    "I need to create an invoice"
  ];

  return (
    <section className={`flex-1 flex flex-col overflow-hidden min-h-0 w-full ${
      isNotebook 
        ? 'pt-0.5 sm:pt-1 pb-1 sm:pb-1.5 px-2 sm:px-3 max-w-[1400px] mx-auto' 
        : 'py-4 md:py-6 px-4 md:px-6 max-w-7xl mx-auto'
    }`}>
      
      {/* Mobile Tab Bar — visible only on phones/small screens */}
      <div className={`${isNotebook ? 'hidden' : 'flex lg:hidden'} mb-2 rounded-xl overflow-hidden border border-dark-border bg-dark-card shrink-0`}>
        <button
          onClick={() => setMobileView('chat')}
          className={`flex-1 py-2 text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${mobileView === 'chat' ? 'bg-blue-600 text-white' : 'text-dark-muted hover:text-white'}`}
        >
          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" /></svg>
          Chat
        </button>
        <button
          onClick={() => setMobileView('status')}
          className={`flex-1 py-2 text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${mobileView === 'status' ? 'bg-blue-600 text-white' : 'text-dark-muted hover:text-white'}`}
        >
          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
          Agent Status
        </button>
      </div>

      {/* Command Center Main Grid */}
      <div className={`flex-1 min-h-0 flex ${
        isNotebook ? 'gap-2' : 'gap-6'
      } items-stretch overflow-hidden h-full`}>
        
        {/* LEFT COLUMN: Agent Status — hidden on mobile unless mobileView=status, always visible on notebook & desktop */}
        <div className={`${
          isNotebook 
            ? 'flex w-[190px] xl:w-[215px] gap-2' 
            : `${mobileView === 'status' ? 'flex' : 'hidden'} lg:flex w-[280px] gap-6`
        } flex-col h-full overflow-y-auto scrollbar-none pr-0.5 shrink-0`}>
          {/* Agent Identity Card */}
          <div className={`bg-dark-card border border-dark-border ${
            isNotebook ? 'rounded-xl p-2.5' : 'rounded-3xl p-6'
          } shadow-2xl flex flex-col items-center text-center shrink-0`}>
            <div className={`${
              isNotebook ? 'w-10 h-10 mb-1.5' : 'w-20 h-20 mb-4 p-1'
            } rounded-full bg-gradient-to-br from-blue-600 to-cyan-500 flex items-center justify-center shadow-[0_0_30px_rgba(37,99,235,0.3)]`}>
              <div className="w-full h-full bg-dark-bg rounded-full flex items-center justify-center">
                <svg className={`${isNotebook ? 'w-5 h-5' : 'w-10 h-10'} text-blue-500`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M13 10V3L4 14h7v7l9-11h-7z" />
                </svg>
              </div>
            </div>
            <h2 className={`${isNotebook ? 'text-xs sm:text-sm' : 'text-xl'} font-bold text-white tracking-tight`}>Aura AI</h2>
            <div className={`flex items-center gap-1.5 ${isNotebook ? 'mt-1 px-2 py-0.5' : 'mt-2 px-3 py-1.5'} bg-green-500/10 rounded-full border border-green-500/20`}>
              <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse"></span>
              <span className={`${isNotebook ? 'text-[8px]' : 'text-[10px]'} font-black text-green-400 uppercase tracking-widest`}>Agent Online</span>
            </div>
            
            <div className={`w-full h-px bg-dark-border/50 ${isNotebook ? 'my-2' : 'my-6'}`}></div>
            
            <div className={`w-full text-left ${isNotebook ? 'space-y-1.5 text-[11px]' : 'space-y-3 text-sm'}`}>
              <div className="flex justify-between items-center">
                <span className="text-dark-muted font-medium">Model</span>
                <span className={`font-bold transition-colors ${isAutonomousMode ? 'text-emerald-400' : 'text-white'}`}>
                  {activeEngine}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-dark-muted font-medium">Network</span>
                <span className="text-white font-bold">{networkName}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-dark-muted font-medium">
                  {isAutonomousMode ? 'Agent Wallet' : 'Wallet'}
                </span>
                {!isConnected ? (
                  <span className={`text-blue-400 font-mono bg-blue-500/10 px-2 py-0.5 rounded border border-blue-500/20 ${isNotebook ? 'text-[9px]' : 'text-xs'}`}>
                    0x0000...0000
                  </span>
                ) : isAutonomousMode ? (
                  <button
                    type="button"
                    onClick={() => openAgentModal(unlockedAgent ? 'fund' : (hasAgentKey ? 'unlock' : 'create'))}
                    className={`font-mono px-2 py-0.5 rounded border transition-all flex items-center gap-1 ${
                      isNotebook ? 'text-[9px]' : 'text-xs'
                    } ${
                      unlockedAgent
                        ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30 hover:bg-emerald-500/20'
                        : storedAgentAddr
                          ? 'text-amber-300 bg-amber-500/10 border-amber-500/30 hover:bg-amber-500/20'
                          : 'text-blue-400 bg-blue-500/10 border-blue-500/20 hover:bg-blue-500/20'
                    }`}
                  >
                    {unlockedAgent ? (
                      <>
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                        <span>{unlockedAgent.address.slice(0, 6)}...{unlockedAgent.address.slice(-4)}</span>
                      </>
                    ) : storedAgentAddr ? (
                      <span>🔒 {storedAgentAddr.slice(0, 6)}...{storedAgentAddr.slice(-4)}</span>
                    ) : (
                      <span>Setup Agent</span>
                    )}
                  </button>
                ) : (
                  <span className={`text-blue-400 font-mono bg-blue-500/10 px-2 py-0.5 rounded border border-blue-500/20 ${isNotebook ? 'text-[9px]' : 'text-xs'}`}>
                    {`${address.slice(0, 6)}...${address.slice(-4)}`}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Active Modules */}
          <div className={`bg-dark-card border border-dark-border ${
            isNotebook ? 'rounded-xl p-2.5 flex-1 min-h-0 flex flex-col' : 'rounded-3xl p-6 flex-1 flex flex-col'
          } shadow-2xl shrink-0`}>
            <h3 className={`${isNotebook ? 'text-[8px] mb-1.5' : 'text-xs mb-4'} font-black text-dark-muted uppercase tracking-widest`}>Active Modules</h3>
            <div className={`${isNotebook ? 'space-y-1.5 flex-1 flex flex-col justify-around' : 'space-y-3'}`}>
              <div className={`flex items-center ${isNotebook ? 'gap-2 p-1.5 rounded-xl' : 'gap-3 p-3 rounded-2xl'} bg-dark-input border border-dark-border/40`}>
                <div className={`${isNotebook ? 'w-6 h-6' : 'w-8 h-8 rounded-xl'} bg-blue-500/10 flex items-center justify-center text-blue-400 shrink-0`}>
                  <svg className={`${isNotebook ? 'w-3.5 h-3.5' : 'w-4 h-4'} animate-[spin_4s_linear_infinite]`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                </div>
                <div className="flex-1 min-w-0">
                  <div className={`${isNotebook ? 'text-[11px]' : 'text-xs'} font-bold text-white truncate`}>Smart Routing</div>
                  <div className={`${isNotebook ? 'text-[8px]' : 'text-[10px]'} text-dark-muted truncate`}>Auto-swaps enabled</div>
                </div>
              </div>
              <div className={`flex items-center ${isNotebook ? 'gap-2 p-1.5 rounded-xl' : 'gap-3 p-3 rounded-2xl'} bg-dark-input border border-dark-border/40`}>
                <div className={`${isNotebook ? 'w-6 h-6' : 'w-8 h-8 rounded-xl'} bg-purple-500/10 flex items-center justify-center text-purple-400 shrink-0`}>
                  <svg className={`${isNotebook ? 'w-3.5 h-3.5' : 'w-4 h-4'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" /></svg>
                </div>
                <div className="flex-1 min-w-0">
                  <div className={`${isNotebook ? 'text-[11px]' : 'text-xs'} font-bold text-white truncate`}>CCTP Protocol</div>
                  <div className={`${isNotebook ? 'text-[8px]' : 'text-[10px]'} text-dark-muted truncate`}>Cross-chain ready</div>
                </div>
              </div>
              <div className={`flex items-center ${isNotebook ? 'gap-2 p-1.5 rounded-xl' : 'gap-3 p-3 rounded-2xl'} bg-dark-input border border-dark-border/40`}>
                <div className={`${isNotebook ? 'w-6 h-6' : 'w-8 h-8 rounded-xl'} bg-emerald-500/10 flex items-center justify-center text-emerald-400 shrink-0`}>
                  <svg className={`${isNotebook ? 'w-3.5 h-3.5' : 'w-4 h-4'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                </div>
                <div className="flex-1 min-w-0">
                  <div className={`${isNotebook ? 'text-[11px]' : 'text-xs'} font-bold text-white truncate`}>Invoice Engine</div>
                  <div className={`${isNotebook ? 'text-[8px]' : 'text-[10px]'} text-dark-muted truncate`}>B2B billing active</div>
                </div>
              </div>
            </div>
          </div>
        </div>
        
        {/* CENTER COLUMN: Chat Card — hidden on mobile when showing status */}
        <div className={`${
          isNotebook 
            ? 'flex flex-1 rounded-xl' 
            : `${mobileView === 'status' ? 'hidden' : 'flex'} lg:flex flex-1 rounded-3xl`
        } flex-col bg-dark-card border border-dark-border shadow-2xl overflow-hidden relative min-h-0 h-full`}>
          {/* Header */}
          <div className={`flex items-center justify-between ${
            isNotebook ? 'p-2 sm:p-2.5' : 'p-5'
          } border-b border-dark-border shrink-0`}>
            <div className="flex items-center gap-3">
              <div className={`${
                isNotebook ? 'w-7 h-7 p-0.5' : 'w-10 h-10 p-0.5'
              } rounded-full bg-gradient-to-br from-blue-600 to-cyan-500 flex items-center justify-center shadow-lg shadow-blue-500/20 shrink-0`}>
                <div className="w-full h-full bg-dark-bg rounded-full flex items-center justify-center">
                  <svg className={`${isNotebook ? 'w-3.5 h-3.5' : 'w-5 h-5'} text-blue-500`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M13 10V3L4 14h7v7l9-11h-7z" />
                  </svg>
                </div>
              </div>
              <div>
                <h2 className={`${isNotebook ? 'text-xs sm:text-sm' : 'text-lg'} font-bold text-white leading-none`}>Aura Terminal</h2>
                <span className={`${isNotebook ? 'text-[8px]' : 'text-xs'} font-bold text-dark-muted uppercase tracking-widest mt-0.5 block`}>
                  Interactive Assistant
                </span>
              </div>
            </div>
            
            <div className="flex items-center gap-1.5">
              <button 
                onClick={handleResetChat}
                title="Reset Chat"
                className={`text-dark-muted hover:text-white transition-all ${
                  isNotebook ? 'p-1.5' : 'p-2'
                } bg-dark-input hover:bg-dark-border rounded-xl border border-dark-border/50 active:scale-95 duration-200`}
              >
                <svg className="w-4 h-4 sm:w-5 sm:h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
              </button>
            </div>
          </div>

          {/* Chat Area */}
          <div className={`flex-1 overflow-y-auto ${
            isNotebook ? 'p-2.5 sm:p-3 space-y-2' : 'p-6 space-y-4'
          } scrollbar-thin scrollbar-thumb-dark-border scrollbar-track-transparent min-h-0`}>
            {messages.map((msg, idx) => {
              const opAct = msg.action?.action;
              const isVisualOpCard = msg.role === 'assistant'
                && ['UI_AMOUNT_PROMPT', 'UI_AGENT_FUND', 'UI_AGENT_WITHDRAW', 'UI_PREPARE_SWAP', 'UI_PREPARE_BRIDGE', 'UI_GENERATE_INVOICE'].includes(opAct)
                && !msg.action?.payload?.openModalOnly;
              const isSingleStatsCard = opAct === 'SHOW_STATS'
                && ((msg.action?.payload?.showMain === false) !== (msg.action?.payload?.showAgent === false));
              const bubbleWidthCls = opAct === 'SHOW_STATS'
                ? (isSingleStatsCard ? 'w-full max-w-[94%] sm:max-w-[360px]' : 'w-full max-w-[94%] sm:max-w-[560px]')
                : isVisualOpCard
                  ? 'w-full max-w-[94%] sm:max-w-[460px]'
                  : 'max-w-[85%]';
              return (
              <div key={idx} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div className={`${bubbleWidthCls} rounded-2xl ${
                  isNotebook ? 'p-2.5 sm:p-3' : 'p-4'
                } shadow-lg ${
                  msg.role === 'user' 
                    ? 'bg-blue-600 text-white rounded-tr-sm border border-blue-500' 
                    : 'bg-dark-input border border-dark-border/50 text-dark-text rounded-tl-sm'
                }`}>
                  <div className={`${isNotebook ? 'text-xs' : 'text-sm'} leading-relaxed`}>
                    {msg.content.split('\n').map((line, lIdx) => (
                      <span key={lIdx} className="block mb-1.5 last:mb-0">
                        {line.split(/(\*\*.*?\*\*)/g).map((part, pIdx) => {
                          if (part.startsWith('**') && part.endsWith('**')) {
                            return <strong key={pIdx} className="text-white font-bold">{part.slice(2, -2)}</strong>;
                          }
                          return part;
                        })}
                      </span>
                    ))}
                  </div>

                  {/* Visual Portfolio Snapshot Card */}
                  {msg.role === 'assistant' && msg.action?.action === 'SHOW_STATS' && msg.action?.payload && (() => {
                    const pf = msg.action.payload;
                    const labels = pf.labels || {};
                    const mainW = pf.mainWallet || {};
                    const agentW = pf.agentWallet || {};
                    const shortAddr = (a) => (a ? `${a.slice(0, 6)}...${a.slice(-4)}` : null);
                    const showMainCard = pf.showMain !== false;
                    const showAgentCard = pf.showAgent !== false;
                    const walletCards = [
                      ...(showMainCard ? [{
                        key: 'main',
                        title: 'Main Wallet',
                        address: mainW.address,
                        assets: Array.isArray(mainW.assets) ? mainW.assets : [],
                        statusLabel: null,
                        dotCls: 'bg-slate-400',
                        badgeCls: '',
                        cardCls: 'bg-[#080d16]/90 border-white/10',
                        rowCls: 'bg-white/[0.03] border-white/[0.06]',
                        emptyText: labels.empty || 'No funds yet',
                      }] : []),
                      ...(showAgentCard ? [{
                        key: 'agent',
                        title: 'Agent Wallet',
                        address: agentW.address,
                        assets: Array.isArray(agentW.assets) ? agentW.assets : [],
                        statusLabel: agentW.statusLabel || null,
                        dotCls: agentW.unlocked
                          ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]'
                          : agentW.exists
                            ? 'bg-amber-400'
                            : 'bg-slate-500',
                        badgeCls: agentW.unlocked
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                          : agentW.exists
                            ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                            : 'bg-white/5 text-slate-400 border-white/10',
                        cardCls: agentW.unlocked
                          ? 'bg-gradient-to-b from-emerald-500/[0.09] to-[#080d16]/95 border-emerald-500/30'
                          : agentW.exists
                            ? 'bg-gradient-to-b from-amber-500/[0.07] to-[#080d16]/95 border-amber-500/25'
                            : 'bg-[#080d16]/70 border-white/10 border-dashed',
                        rowCls: agentW.unlocked
                          ? 'bg-emerald-500/[0.05] border-emerald-500/15'
                          : 'bg-white/[0.03] border-white/[0.06]',
                        emptyText: agentW.exists ? (labels.empty || 'No funds yet') : (labels.setup || 'Activate via Deposit'),
                      }] : []),
                    ];

                    return (
                      <div className={`${isNotebook ? 'mt-2 space-y-2' : 'mt-2.5 space-y-2.5'}`}>
                        <div className={`grid grid-cols-1 ${walletCards.length > 1 ? 'sm:grid-cols-2' : ''} gap-2.5`}>
                          {walletCards.map((card) => {
                            const copyKey = card.address ? `${card.key}:${card.address}` : null;
                            return (
                              <div
                                key={card.key}
                                className={`rounded-xl border ${isNotebook ? 'p-2.5' : 'p-3'} ${card.cardCls} flex flex-col justify-between gap-2`}
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5">
                                      <span className={`w-2 h-2 rounded-full shrink-0 ${card.dotCls}`} />
                                      <span className="text-xs font-bold text-white truncate">{card.title}</span>
                                    </div>
                                    {card.address && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          navigator.clipboard.writeText(card.address);
                                          setCopiedHash(copyKey);
                                          setTimeout(() => setCopiedHash(null), 1800);
                                        }}
                                        title={card.address}
                                        className="group mt-0.5 inline-flex items-center gap-1 text-[10px] font-mono text-slate-400 hover:text-slate-200 transition-colors"
                                      >
                                        <span className={copiedHash === copyKey ? 'text-emerald-400 font-sans font-semibold' : ''}>
                                          {copiedHash === copyKey ? 'Copied!' : shortAddr(card.address)}
                                        </span>
                                        {copiedHash !== copyKey && (
                                          <svg className="w-2.5 h-2.5 opacity-55 group-hover:opacity-100 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                                            <path strokeLinecap="round" strokeLinejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                                          </svg>
                                        )}
                                      </button>
                                    )}
                                  </div>
                                  {card.statusLabel && (
                                    <span className={`px-1.5 py-0.5 rounded-md border text-[10px] font-bold leading-none shrink-0 ${card.badgeCls}`}>
                                      {card.statusLabel}
                                    </span>
                                  )}
                                </div>

                                {card.assets.length > 0 ? (
                                  <div className="space-y-1.5">
                                    {card.assets.map((asset) => (
                                      <div
                                        key={asset.symbol}
                                        className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg border ${card.rowCls}`}
                                      >
                                        <div className="flex items-center gap-1.5 min-w-0">
                                          <img src={asset.iconImg} alt={asset.symbol} className="w-4 h-4 rounded-full shrink-0" />
                                          <span className="text-xs font-semibold text-slate-200">{asset.symbol}</span>
                                        </div>
                                        <span className={`text-xs font-bold tabular-nums tracking-tight whitespace-nowrap ${asset.zero ? 'text-slate-400' : 'text-white'}`}>
                                          {asset.formatted}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <div className="px-2 py-2 rounded-lg border border-white/[0.05] bg-white/[0.02] text-[11px] font-medium text-slate-400 text-center">
                                    {card.emptyText}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>

                        {Array.isArray(pf.externalNetworks) && pf.externalNetworks.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 px-2.5 py-2 rounded-xl bg-[#080d16]/70 border border-white/[0.08]">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mr-1">
                              {labels.otherNetworks || 'Other networks'}:
                            </span>
                            {pf.externalNetworks.map((ext) => (
                              <span
                                key={ext.network}
                                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-[11px] font-semibold text-slate-200 whitespace-nowrap"
                              >
                                <img src={ext.iconImg} alt={ext.network} className="w-3.5 h-3.5 rounded-full shrink-0" />
                                <span>{ext.network}</span>
                                <span className="text-white font-bold tabular-nums">{ext.formatted} USDC</span>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* Visual Operation Preview Card (Deposit, Withdraw, Swap, Bridge, Invoice) */}
                  {isVisualOpCard && msg.action?.payload && (() => {
                    const p = msg.action.payload;
                    const opTokenIcon = (sym) => {
                      const s = String(sym || 'USDC').toUpperCase();
                      if (s === 'CIRBTC') return '/cirbtc.svg';
                      if (s === 'EURC') return '/tokens/eurc.svg';
                      if (s === 'USDT') return '/tokens/usdt.svg';
                      return '/tokens/usdc.svg';
                    };
                    const opChainIcon = (net) => {
                      const n = String(net || '').toLowerCase();
                      if (n.includes('base')) return '/chains/base.svg';
                      if (n.includes('arbitrum')) return '/chains/arbitrum.svg';
                      if (n.includes('optimism')) return '/chains/optimism.svg';
                      if (n.includes('ethereum')) return '/chains/ethereum.svg';
                      if (n.includes('polygon')) return '/chains/polygon.svg';
                      return '/chains/arc.svg';
                    };
                    const activeNet = p.network || networkName || 'Arc Mainnet';

                    if (opAct === 'UI_GENERATE_INVOICE') {
                      const curr = p.currency || 'USDC';
                      return (
                        <div className={`${isNotebook ? 'mt-2 p-2.5 space-y-2' : 'mt-2.5 p-3 space-y-2.5'} rounded-xl bg-[#080d16]/90 border border-white/10`}>
                          <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-white/[0.03] border border-white/[0.06]">
                            <div className="flex items-center gap-2 min-w-0">
                              <img src={opTokenIcon(curr)} alt={curr} className="w-5 h-5 rounded-full shrink-0" />
                              <span className="text-sm font-extrabold text-white tabular-nums whitespace-nowrap">
                                {p.amount} {curr}
                              </span>
                            </div>
                            {p.invoiceId && (
                              <span className="px-2 py-0.5 rounded-md bg-white/[0.05] border border-white/10 text-[10px] font-mono text-slate-300 shrink-0">
                                {p.invoiceId}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-300 px-1">
                            <span className="truncate font-semibold text-white">{p.clientName || 'Web3 Client'}</span>
                            <span className="inline-flex items-center gap-1.5 text-slate-400 shrink-0 whitespace-nowrap">
                              <img src={opChainIcon(activeNet)} alt={activeNet} className="w-3.5 h-3.5 rounded-full shrink-0" />
                              <span>{activeNet}</span>
                            </span>
                          </div>
                        </div>
                      );
                    }

                    let fromNode = null;
                    let toNode = null;
                    let accentBorder = 'border-white/10';
                    let arrowTone = 'text-blue-400';
                    let footerRight = (
                      <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 shrink-0 whitespace-nowrap">
                        <img src={opChainIcon(activeNet)} alt={activeNet} className="w-3.5 h-3.5 rounded-full shrink-0" />
                        <span>{activeNet}</span>
                      </span>
                    );

                    if (opAct === 'UI_AGENT_FUND' || opAct === 'UI_AGENT_WITHDRAW') {
                      const isFund = opAct === 'UI_AGENT_FUND';
                      accentBorder = isFund ? 'border-emerald-500/25' : 'border-blue-500/25';
                      arrowTone = isFund ? 'text-emerald-400' : 'text-blue-400';
                      const mainNode = { dotCls: 'bg-slate-400', label: 'Main Wallet', boxCls: 'bg-white/[0.03] border-white/[0.08]' };
                      const agentNode = { dotCls: 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.7)]', label: 'Agent Wallet', boxCls: 'bg-emerald-500/[0.07] border-emerald-500/25' };
                      fromNode = isFund ? mainNode : agentNode;
                      toNode = isFund ? agentNode : mainNode;
                    } else if (opAct === 'UI_PREPARE_SWAP') {
                      accentBorder = p.isAutonomous ? 'border-emerald-500/25' : 'border-cyan-500/25';
                      arrowTone = p.isAutonomous ? 'text-emerald-400' : 'text-cyan-400';
                      const fromSym = p.from || 'USDC';
                      const toSym = p.to || 'EURC';
                      fromNode = { img: opTokenIcon(fromSym), label: `${p.amount} ${fromSym}`, boxCls: 'bg-white/[0.03] border-white/[0.08]' };
                      toNode = { img: opTokenIcon(toSym), label: toSym, boxCls: 'bg-white/[0.03] border-white/[0.08]' };
                      if (p.usdcEquivalent !== null && p.usdcEquivalent !== undefined && String(fromSym).toUpperCase() !== 'USDC') {
                        footerRight = (
                          <span className="text-[11px] font-semibold text-slate-300 tabular-nums whitespace-nowrap">
                            ≈ {Number(p.usdcEquivalent).toFixed(2)} USDC
                          </span>
                        );
                      } else if (p.isAutonomous) {
                        footerRight = (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-bold text-emerald-300 whitespace-nowrap">
                            Safe Cap OK
                          </span>
                        );
                      }
                    } else if (opAct === 'UI_PREPARE_BRIDGE') {
                      const isInbound = p.direction === 'inbound';
                      const extNet = p.destination || 'Base';
                      accentBorder = p.isAutonomous ? 'border-emerald-500/25' : 'border-purple-500/25';
                      arrowTone = p.isAutonomous ? 'text-emerald-400' : 'text-blue-400';
                      if (isInbound) {
                        fromNode = { img: opChainIcon(extNet), label: extNet, boxCls: 'bg-white/[0.03] border-white/[0.08]' };
                        toNode = p.targetWallet === 'agent'
                          ? { dotCls: 'bg-emerald-400', label: 'Agent Wallet', boxCls: 'bg-emerald-500/[0.07] border-emerald-500/25' }
                          : { dotCls: 'bg-slate-400', label: 'Main Wallet', boxCls: 'bg-white/[0.03] border-white/[0.08]' };
                      } else {
                        fromNode = { img: opChainIcon(activeNet), label: activeNet, boxCls: 'bg-white/[0.03] border-white/[0.08]' };
                        toNode = { img: opChainIcon(extNet), label: extNet, boxCls: 'bg-white/[0.03] border-white/[0.08]' };
                      }
                      footerRight = p.isAutonomous ? (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-bold text-emerald-300 whitespace-nowrap">
                          Circle CCTP · Safe Cap
                        </span>
                      ) : (
                        <span className="text-[11px] font-semibold text-slate-400 whitespace-nowrap">
                          Circle CCTP (1:1)
                        </span>
                      );
                    } else if (opAct === 'UI_AMOUNT_PROMPT') {
                      const pMode = p.mode || 'swap';
                      const tokSym = p.tokenSymbol || 'USDC';
                      if (pMode === 'deposit' || pMode === 'withdraw') {
                        const isDep = pMode === 'deposit';
                        accentBorder = isDep ? 'border-emerald-500/25' : 'border-blue-500/25';
                        arrowTone = isDep ? 'text-emerald-400' : 'text-blue-400';
                        const mainN = { dotCls: 'bg-slate-400', label: 'Main Wallet', boxCls: 'bg-white/[0.03] border-white/[0.08]' };
                        const agentN = { dotCls: 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.7)]', label: 'Agent Wallet', boxCls: 'bg-emerald-500/[0.07] border-emerald-500/25' };
                        fromNode = isDep ? mainN : agentN;
                        toNode = isDep ? agentN : mainN;
                      } else if (pMode === 'bridge') {
                        accentBorder = 'border-purple-500/25';
                        arrowTone = 'text-blue-400';
                        fromNode = { img: opChainIcon(p.fromLabel || activeNet), label: p.fromLabel || activeNet, boxCls: 'bg-white/[0.03] border-white/[0.08]' };
                        toNode = { img: opChainIcon(p.toLabel || 'Base'), label: p.toLabel || 'Base', boxCls: 'bg-white/[0.03] border-white/[0.08]' };
                      } else if (pMode === 'inbound_bridge') {
                        accentBorder = 'border-blue-500/25';
                        arrowTone = 'text-blue-400';
                        fromNode = { img: opChainIcon(p.fromLabel || 'Base'), label: p.fromLabel || 'Base', boxCls: 'bg-white/[0.03] border-white/[0.08]' };
                        toNode = p.targetWallet === 'agent'
                          ? { dotCls: 'bg-emerald-400', label: 'Agent Wallet', boxCls: 'bg-emerald-500/[0.07] border-emerald-500/25' }
                          : { dotCls: 'bg-slate-400', label: 'Main Wallet', boxCls: 'bg-white/[0.03] border-white/[0.08]' };
                      } else {
                        accentBorder = 'border-cyan-500/25';
                        arrowTone = 'text-cyan-400';
                        const fTok = p.fromLabel || tokSym;
                        const tTok = p.toLabel || 'EURC';
                        fromNode = { img: opTokenIcon(fTok), label: fTok, boxCls: 'bg-white/[0.03] border-white/[0.08]' };
                        toNode = { img: opTokenIcon(tTok), label: tTok, boxCls: 'bg-white/[0.03] border-white/[0.08]' };
                      }
                      footerRight = (
                        <span className="text-xs font-extrabold text-white tabular-nums whitespace-nowrap">
                          {p.hasBalance ? `${p.formattedBalance} ${tokSym}` : tokSym}
                        </span>
                      );
                    }

                    const sym = opAct === 'UI_PREPARE_BRIDGE' ? 'USDC' : (p.tokenSymbol || p.from || 'USDC');
                    const withdrawAssets = opAct === 'UI_AGENT_WITHDRAW' && p.withdrawAll && Array.isArray(p.assets) ? p.assets : null;

                    return (
                      <div className={`${isNotebook ? 'mt-2 p-2.5 space-y-2' : 'mt-2.5 p-3 space-y-2.5'} rounded-xl bg-[#080d16]/90 border ${accentBorder}`}>
                        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                          {[fromNode, toNode].map((node, nIdx) => (
                            <div key={nIdx} className="contents">
                              {nIdx === 1 && (
                                <span className={`text-xs font-bold ${arrowTone} select-none`}>➔</span>
                              )}
                              <div className={`flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg border min-w-0 ${node.boxCls}`}>
                                {node.img ? (
                                  <img src={node.img} alt={node.label} className="w-4 h-4 rounded-full shrink-0" />
                                ) : (
                                  <span className={`w-2 h-2 rounded-full shrink-0 ${node.dotCls}`} />
                                )}
                                <span className="text-xs font-bold text-white truncate">{node.label}</span>
                              </div>
                            </div>
                          ))}
                        </div>

                        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white/[0.03] border border-white/[0.06]">
                          {opAct === 'UI_AMOUNT_PROMPT' ? (
                            <div className="flex items-center gap-1.5 min-w-0">
                              <img src={opTokenIcon(sym)} alt={sym} className="w-4 h-4 rounded-full shrink-0" />
                              <span className="text-[11px] font-medium text-slate-400 truncate">
                                {p.availableLabel || 'Available'}
                                {(p.mode === 'swap' || p.mode === 'bridge') && p.walletSource ? ` · ${p.walletSource}` : ''}
                              </span>
                            </div>
                          ) : opAct === 'UI_PREPARE_SWAP' ? (
                            <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 truncate">
                              <img src={opChainIcon(activeNet)} alt={activeNet} className="w-3.5 h-3.5 rounded-full shrink-0" />
                              <span className="truncate">{activeNet}</span>
                            </span>
                          ) : withdrawAssets && withdrawAssets.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                              {withdrawAssets.map((wa) => (
                                <span key={wa.symbol} className="inline-flex items-center gap-1 text-xs font-bold text-white tabular-nums whitespace-nowrap">
                                  <img src={opTokenIcon(wa.symbol)} alt={wa.symbol} className="w-3.5 h-3.5 rounded-full shrink-0" />
                                  <span>{wa.formatted} {wa.symbol}</span>
                                </span>
                              ))}
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5 min-w-0">
                              <img src={opTokenIcon(sym)} alt={sym} className="w-4 h-4 rounded-full shrink-0" />
                              <span className="text-xs font-extrabold text-white tabular-nums whitespace-nowrap">
                                {p.amount ? `${p.amount} ${sym}` : (p.summaryText || sym)}
                              </span>
                            </div>
                          )}
                          {footerRight}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Interactive Visual Option Chips (with asset & network logos) */}
                  {msg.role === 'assistant' && Array.isArray(msg.choices) && msg.choices.length > 0 && idx === messages.length - 1 && (
                    <div className={`${isNotebook ? 'mt-2.5 gap-1.5' : 'mt-3 gap-2'} flex flex-wrap`}>
                      {msg.choices.map((ch, cIdx) => {
                        const toneMap = {
                          emerald: 'bg-emerald-500/12 border-emerald-500/35 hover:border-emerald-400/75 text-emerald-200 hover:bg-emerald-500/20',
                          blue: 'bg-blue-500/12 border-blue-500/35 hover:border-blue-400/75 text-blue-200 hover:bg-blue-500/20',
                          cyan: 'bg-cyan-500/12 border-cyan-500/35 hover:border-cyan-400/75 text-cyan-200 hover:bg-cyan-500/20',
                          orange: 'bg-orange-500/12 border-orange-500/35 hover:border-orange-400/75 text-orange-200 hover:bg-orange-500/20',
                          amber: 'bg-amber-500/12 border-amber-500/35 hover:border-amber-400/75 text-amber-200 hover:bg-amber-500/20',
                          purple: 'bg-purple-500/12 border-purple-500/35 hover:border-purple-400/75 text-purple-200 hover:bg-purple-500/20',
                        };
                        const toneCls = toneMap[ch.tone] || toneMap.blue;
                        return (
                          <button
                            key={`${ch.label}-${cIdx}`}
                            type="button"
                            onClick={() => handleSend(ch.value || ch.label)}
                            className={`flex items-center gap-2 ${isNotebook ? 'px-2.5 py-1.5 text-[11px] rounded-lg' : 'px-3 py-2 text-xs rounded-xl'} border font-bold transition-all active:scale-95 ${toneCls}`}
                          >
                            {ch.iconImg ? (
                              <img src={ch.iconImg} alt={ch.label} className="w-4 h-4 rounded-full shrink-0" />
                            ) : ch.emoji ? (
                              <span className="text-sm leading-none shrink-0">{ch.emoji}</span>
                            ) : null}
                            <span className="truncate">{ch.label}</span>
                            {ch.sublabel && (
                              <span className="text-[10px] font-semibold opacity-75 shrink-0">{ch.sublabel}</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  
                  {/* Action Execution Button */}
                  {msg.action && !['SHOW_STATS', 'UI_AMOUNT_PROMPT', 'UI_WALLET_CHOICE', 'UI_WALLET_CONTEXT'].includes(msg.action.action) && (
                    <div className={`${isVisualOpCard ? (isNotebook ? 'mt-2' : 'mt-2.5') : `${isNotebook ? 'mt-2.5 pt-2.5' : 'mt-4 pt-4'} border-t border-dark-border/50`}`}>
                      {(() => {
                        const isThisExecuting = executingMsgIdx === idx;
                        const isActionExecuted = executedActions.has(idx);

                        const actType = msg.action.action;
                        const isAgentWalletAction = actType === 'UI_AGENT_FUND' || actType === 'UI_AGENT_WITHDRAW' || actType === 'UI_AGENT_SETUP' || actType === 'UI_AGENT_CAP';
                        if (isAgentWalletAction) {
                          const p = msg.action.payload || {};
                          if (isActionExecuted) {
                            return (
                              <div className={`w-full ${isNotebook ? 'py-2 text-xs' : 'py-2.5 text-sm'} bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 font-bold rounded-xl flex items-center justify-center gap-2`}>
                                <svg className="w-4 h-4 text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                                </svg>
                                <span>
                                  {actType === 'UI_AGENT_WITHDRAW'
                                    ? 'Withdrawn to Main Wallet'
                                    : 'Added to Agent Wallet'}
                                </span>
                              </div>
                            );
                          }

                          let agentBtnLabel = 'Open Agent Wallet ➔';
                          let agentBtnGradient = 'from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 shadow-[0_0_15px_rgba(16,185,129,0.35)]';
                          if (actType === 'UI_AGENT_FUND') {
                            agentBtnLabel = p.openModalOnly
                              ? 'Adjust Amount in Deposit ➔'
                              : (p.amount && p.tokenSymbol ? `Deposit ${p.amount} ${p.tokenSymbol} to Agent ➔` : 'Open Deposit ➔');
                          } else if (actType === 'UI_AGENT_WITHDRAW') {
                            agentBtnGradient = 'from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 shadow-[0_0_15px_rgba(37,99,235,0.35)]';
                            agentBtnLabel = p.openModalOnly
                              ? 'Adjust Amount in Withdraw ➔'
                              : p.withdrawAll
                                ? 'Withdraw All from Agent ➔'
                                : (p.amount && p.tokenSymbol ? `Withdraw ${p.amount} ${p.tokenSymbol} ➔` : 'Open Withdraw ➔');
                          } else if (actType === 'UI_AGENT_SETUP') {
                            agentBtnLabel = unlockedAgent ? 'Open Agent Wallet ➔' : (hasAgentKey ? 'Authorize Session ➔' : 'Create Agent Wallet ➔');
                          } else if (actType === 'UI_AGENT_CAP') {
                            agentBtnLabel = p.spendingLimit ? `Update Safe Cap (${p.spendingLimit} USDC) ➔` : 'Configure Safe Cap ➔';
                          }

                          return (
                            <button
                              type="button"
                              disabled={isThisExecuting}
                              onClick={() => executeAIAction(msg.action, idx)}
                              className={`w-full ${isNotebook ? 'py-2 text-xs' : 'py-2.5 text-sm'} bg-gradient-to-r ${agentBtnGradient} text-white font-bold rounded-xl transition-all flex items-center justify-center gap-2 active:scale-[0.98] disabled:opacity-80`}
                            >
                              {isThisExecuting ? (
                                <>
                                  <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin shrink-0" />
                                  <span>{actType === 'UI_AGENT_WITHDRAW' ? 'Withdrawing to Main...' : 'Sending to Agent...'}</span>
                                </>
                              ) : (
                                <span>{agentBtnLabel}</span>
                              )}
                            </button>
                          );
                        }

                        const actionAmount = Number(msg.action.payload?.amount || 0);
                        const sourceSym = msg.action.action === 'UI_PREPARE_BRIDGE' ? 'USDC' : (msg.action.payload?.from || 'USDC');
                        const actionUsdValue = getSyncEstimatedUsdcValue(
                          sourceSym,
                          actionAmount,
                          msg.action.payload?.usdcEquivalent
                        );
                        const isInboundBridge = msg.action.action === 'UI_PREPARE_BRIDGE' && msg.action.payload?.direction === 'inbound';
                        const isInvoiceAction = msg.action.action === 'UI_GENERATE_INVOICE';
                        const isActionAutonomous = !isInboundBridge && isAutonomousMode && (msg.action.action === 'UI_PREPARE_SWAP' || msg.action.action === 'UI_PREPARE_BRIDGE');
                        const isWithinAutonomousCap = isActionAutonomous && actionUsdValue !== null && actionUsdValue <= remainingLimit;
                        const isOverCap = isActionAutonomous && (actionUsdValue === null || actionUsdValue > remainingLimit);
                        const isCopilotAgentSelected = !isAutonomousMode && msg.action.payload?.sourceWallet === 'agent';
                        const usesDedicatedAgent = (isWithinAutonomousCap || isCopilotAgentSelected) && (msg.action.action === 'UI_PREPARE_BRIDGE' || (msg.action.action === 'UI_PREPARE_SWAP' && isMainnet));

                        if (!isActionExecuted && usesDedicatedAgent) {
                          if (!unlockedAgent) {
                            return (
                              <button
                                type="button"
                                onClick={() => openAgentModal(hasAgentKey ? 'unlock' : 'create')}
                                className={`w-full ${isNotebook ? 'py-2 text-xs' : 'py-2.5 text-sm'} bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold rounded-xl transition-all flex items-center justify-center gap-2`}
                              >
                                <span>{hasAgentKey ? 'Authorize Session ➔' : 'Create Agent Wallet ➔'}</span>
                              </button>
                            );
                          }

                          const agentBal = getAgentTokenBalance(sourceSym);
                          if (actionAmount > agentBal) {
                            return (
                              <div className="space-y-2">
                                <div className={`w-full ${isNotebook ? 'py-1.5 px-3 text-[11px]' : 'py-2 px-3 text-xs'} bg-amber-500/10 border border-amber-500/30 text-amber-300 font-bold rounded-xl flex items-center justify-between gap-2`}>
                                  <span className="truncate">Agent Balance low ({agentBal.toFixed(sourceSym.toUpperCase() === 'CIRBTC' ? 8 : 2)} {sourceSym})</span>
                                  <button
                                    type="button"
                                    onClick={() => openAgentModal('fund')}
                                    className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold shrink-0"
                                  >
                                    Deposit ➔
                                  </button>
                                </div>
                              </div>
                            );
                          }
                        }

                        if (!isActionExecuted && !usesDedicatedAgent && isInboundBridge) {
                          const extDest = msg.action.payload?.destination;
                          const extBalRaw = extDest && externalBalances && typeof externalBalances[extDest] === 'number'
                            ? externalBalances[extDest]
                            : null;
                          if (extBalRaw !== null && actionAmount > extBalRaw + 1e-12) {
                            const flooredExt = (Math.floor((extBalRaw + 1e-12) * 100) / 100).toFixed(2);
                            return (
                              <div className={`w-full ${isNotebook ? 'py-1.5 px-3 text-[11px]' : 'py-2 px-3 text-xs'} bg-red-500/10 border border-red-500/30 text-red-400 font-bold rounded-xl flex items-center justify-between`}>
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <svg className="w-4 h-4 text-red-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                                  </svg>
                                  <span className="truncate">Insufficient Balance ({flooredExt} USDC on {extDest})</span>
                                </div>
                                <button
                                  onClick={refetchAllBalances}
                                  className="text-[10px] bg-red-500/20 hover:bg-red-500/30 text-red-300 px-2 py-0.5 rounded transition-all shrink-0 ml-1 flex items-center gap-1 active:scale-95"
                                  title="Refresh wallet balance"
                                >
                                  <span>Refresh</span>
                                  <span>🔄</span>
                                </button>
                              </div>
                            );
                          }
                        }

                        if (!isActionExecuted && !usesDedicatedAgent && !isInboundBridge) {
                          const sourceBal = getTokenBalance(sourceSym);
                          const isInsufficient = (msg.action.action === 'UI_PREPARE_SWAP' || msg.action.action === 'UI_PREPARE_BRIDGE') &&
                            actionAmount > sourceBal;

                          if (isInsufficient) {
                            const flooredStable = Math.floor((sourceBal + 1e-12) * 100) / 100;
                            const flooredBtc = Math.floor((sourceBal + 1e-12) * 100000000) / 100000000;
                            const formattedSourceBal = sourceSym.toUpperCase() === 'CIRBTC'
                              ? (flooredBtc <= 0 ? '0.00' : flooredBtc.toFixed(8).replace(/0+$/, '').replace(/\.$/, ''))
                              : flooredStable < 0.01
                                ? '0.00'
                                : flooredStable.toFixed(2);
                            return (
                              <div className={`w-full ${isNotebook ? 'py-1.5 px-3 text-[11px]' : 'py-2 px-3 text-xs'} bg-red-500/10 border border-red-500/30 text-red-400 font-bold rounded-xl flex items-center justify-between`}>
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <svg className="w-4 h-4 text-red-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                                  </svg>
                                  <span className="truncate">Insufficient Balance ({formattedSourceBal} {sourceSym})</span>
                                </div>
                                <button
                                  onClick={refetchAllBalances}
                                  className="text-[10px] bg-red-500/20 hover:bg-red-500/30 text-red-300 px-2 py-0.5 rounded transition-all shrink-0 ml-1 flex items-center gap-1 active:scale-95"
                                  title="Refresh wallet balance"
                                >
                                  <span>Refresh</span>
                                  <span>🔄</span>
                                </button>
                              </div>
                            );
                          }
                        }

                        let buttonLabel = 'Confirm & Execute ➔';
                        let buttonGradient = 'from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 shadow-[0_0_15px_rgba(37,99,235,0.4)]';

                        if (isInvoiceAction && isAutonomousMode) {
                          buttonLabel = `Generate Invoice Link (${actionAmount} ${msg.action.payload?.currency || 'USDC'}) ➔`;
                          buttonGradient = 'from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 shadow-[0_0_15px_rgba(16,185,129,0.4)]';
                        } else if (isWithinAutonomousCap) {
                          buttonLabel = `Execute within Safe Cap (${actionAmount} ${msg.action.payload?.from || 'USDC'}) ➔`;
                          buttonGradient = 'from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 shadow-[0_0_15px_rgba(16,185,129,0.4)]';
                        } else if (isCopilotAgentSelected) {
                          buttonLabel = msg.action.action === 'UI_PREPARE_BRIDGE'
                            ? `Bridge via Agent Wallet (${msg.action.payload?.amount} USDC) ➔`
                            : `Swap via Agent Wallet (${msg.action.payload?.amount} ${msg.action.payload?.from || 'USDC'}) ➔`;
                          buttonGradient = 'from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 shadow-[0_0_15px_rgba(16,185,129,0.4)]';
                        } else if (msg.action.action === 'UI_PREPARE_SWAP') {
                          buttonLabel = `Confirm & Swap (${msg.action.payload?.amount} ${msg.action.payload?.from || 'USDC'}) ➔`;
                        } else if (msg.action.action === 'UI_PREPARE_BRIDGE') {
                          buttonLabel = isInboundBridge
                            ? `Bridge ${msg.action.payload?.amount} USDC → ${msg.action.payload?.targetWallet === 'agent' ? 'Agent Wallet' : 'Main Wallet'} ➔`
                            : `Confirm & Bridge (${msg.action.payload?.amount} USDC) ➔`;
                        } else if (isInvoiceAction) {
                          buttonLabel = `Open Invoice Generator ➔`;
                        }

                        return (
                          <div className="space-y-1.5">
                            {isOverCap && (
                              <div className="p-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-[11px] font-bold flex items-center gap-1.5">
                                <svg className="w-3.5 h-3.5 text-amber-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                                </svg>
                                <span>
                                  {actionUsdValue === null
                                    ? `Unable to price ${sourceSym} in USD. Manual confirmation required.`
                                    : sourceSym.toUpperCase() !== 'USDC'
                                      ? `Exceeds Safe Cap (${actionAmount} ${sourceSym} ≈ ${actionUsdValue.toFixed(2)} > ${remainingLimit.toFixed(2)} USDC). Manual confirmation required.`
                                      : `Exceeds Safe Cap (${actionAmount} > ${remainingLimit.toFixed(2)} USDC). Manual confirmation required.`}
                                </span>
                              </div>
                            )}

                            {isActionExecuted ? (
                              <div className={`w-full ${
                                isNotebook ? 'py-2 text-xs' : 'py-2.5 text-sm'
                              } bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 font-bold rounded-xl flex items-center justify-center gap-2`}>
                                <svg className="w-4 h-4 text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                                </svg>
                                <span>
                                  {msg.action.action === 'UI_PREPARE_BRIDGE'
                                    ? 'Bridge Executed Successfully'
                                    : msg.action.action === 'UI_GENERATE_INVOICE'
                                      ? 'Invoice Generated Successfully'
                                      : 'Swap Executed Successfully'}
                                </span>
                              </div>
                            ) : (
                              <button
                                disabled={isThisExecuting}
                                onClick={() => executeAIAction(msg.action, idx)}
                                className={`w-full ${
                                  isNotebook ? 'py-2 text-xs' : 'py-2.5 text-sm'
                                } bg-gradient-to-r ${buttonGradient} text-white font-bold rounded-xl transition-all flex items-center justify-center gap-2 active:scale-[0.98] ${
                                  isThisExecuting ? 'opacity-80 cursor-wait' : ''
                                }`}
                              >
                                {isThisExecuting ? (
                                  <>
                                    <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin shrink-0" />
                                    <span>Executing within Safe Cap...</span>
                                  </>
                                ) : (
                                  <>
                                    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
                                    </svg>
                                    <span>{buttonLabel}</span>
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  {/* Invoice Payment Link & Copy Buttons */}
                  {msg.invoiceUrl && (
                    <div className={`${isNotebook ? 'mt-2.5 pt-2.5 gap-2' : 'mt-4 pt-3.5 gap-2.5'} border-t border-dark-border/60 flex flex-wrap`}>
                      <a
                        href={msg.invoiceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`flex-1 min-w-[130px] ${
                          isNotebook ? 'py-1.5 px-2.5 text-[11px]' : 'py-2.5 px-3 text-xs'
                        } bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-400 border border-emerald-500/30 font-bold rounded-xl transition-all flex items-center justify-center gap-1.5 group active:scale-[0.98]`}
                      >
                        <span>Open Payment Link</span>
                        <svg className="w-3.5 h-3.5 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                        </svg>
                      </a>
                      <button
                        onClick={() => {
                          navigator.clipboard.writeText(msg.invoiceUrl);
                          setCopiedHash(msg.invoiceUrl);
                          setTimeout(() => setCopiedHash(null), 2000);
                        }}
                        className={`${
                          isNotebook ? 'py-1.5 px-2.5 text-[11px]' : 'py-2.5 px-3.5 text-xs'
                        } bg-dark-bg hover:bg-dark-border/50 text-gray-300 hover:text-white border border-dark-border font-bold rounded-xl transition-all flex items-center justify-center gap-1.5 active:scale-[0.98]`}
                      >
                        <span className={copiedHash === msg.invoiceUrl ? 'text-green-400' : ''}>
                          {copiedHash === msg.invoiceUrl ? 'Copied!' : 'Copy Link'}
                        </span>
                      </button>
                    </div>
                  )}

                  {/* Transaction Explorer & Copy Buttons */}
                  {(msg.txHash || (msg.destExplorerUrl && (msg.destTxHash || address))) && (
                    <div className={`${isNotebook ? 'mt-2.5 pt-2.5 gap-2' : 'mt-4 pt-3.5 gap-2.5'} border-t border-dark-border/60 flex flex-wrap`}>
                      {msg.txHash && (
                        <a
                          href={`${explorerUrl}/tx/${msg.txHash}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={`flex-1 min-w-[130px] ${
                            isNotebook ? 'py-1.5 px-2.5 text-[11px]' : 'py-2.5 px-3 text-xs'
                          } bg-blue-600/15 hover:bg-blue-600/25 text-blue-400 border border-blue-500/30 font-bold rounded-xl transition-all flex items-center justify-center gap-1.5 group active:scale-[0.98]`}
                        >
                          <span>View on {explorerName}</span>
                          <svg className="w-3.5 h-3.5 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                          </svg>
                        </a>
                      )}

                      {msg.destExplorerUrl && (msg.destTxHash || address) && (
                        <a
                          href={msg.destTxHash
                            ? `${msg.destExplorerUrl}/tx/${msg.destTxHash}`
                            : `${msg.destExplorerUrl}/address/${address}#tokentxns`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={`flex-1 min-w-[140px] ${
                            isNotebook ? 'py-1.5 px-2.5 text-[11px]' : 'py-2.5 px-3 text-xs'
                          } bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-400 border border-emerald-500/30 font-bold rounded-xl transition-all flex items-center justify-center gap-1.5 group active:scale-[0.98]`}
                        >
                          <span>{msg.destTxHash ? `View on ${msg.destChainName || 'Destination'}` : `Verify on ${msg.destChainName || 'Destination'}`}</span>
                          <svg className="w-3.5 h-3.5 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                          </svg>
                        </a>
                      )}
                      
                      {msg.txHash && (
                        <button
                          onClick={() => {
                            navigator.clipboard.writeText(msg.txHash);
                            setCopiedHash(msg.txHash);
                            setTimeout(() => setCopiedHash(null), 2000);
                          }}
                          className={`${
                            isNotebook ? 'py-1.5 px-2.5 text-[11px]' : 'py-2.5 px-3.5 text-xs'
                          } bg-dark-bg hover:bg-dark-border/50 text-gray-300 hover:text-white border border-dark-border font-bold rounded-xl transition-all flex items-center justify-center gap-1.5 active:scale-[0.98]`}
                        >
                          {copiedHash === msg.txHash ? (
                            <>
                              <svg className="w-3.5 h-3.5 text-green-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                              </svg>
                              <span className="text-green-400">Copied!</span>
                            </>
                          ) : (
                            <>
                              <svg className="w-3.5 h-3.5 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                              </svg>
                              <span>Copy Hash</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
              );
            })}
            <div ref={messagesEndRef} />
          </div>

          {/* Input Area */}
          <div className={`${isNotebook ? 'p-2 sm:p-2.5' : 'p-4'} border-t border-dark-border bg-dark-bg/90 shrink-0`}>
            <div className="relative flex items-center w-full">
              {!isConnected ? (
                <button
                  onClick={() => setIsWalletModalOpen(true)}
                  className={`w-full ${
                    isNotebook ? 'py-2 sm:py-2.5 text-xs sm:text-sm rounded-xl' : 'py-4 rounded-2xl text-lg'
                  } transition-all active:scale-[0.98] bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.05] text-white font-bold`}
                >
                  Connect Wallet
                </button>
              ) : (
                <>
                  <input
                    type="text"
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyPress={(e) => e.key === 'Enter' && handleSend()}
                    placeholder="Ask the agent to swap, bridge, or create invoice..."
                    className={`w-full bg-dark-input border border-dark-border ${
                      isNotebook ? 'rounded-xl py-2 sm:py-2.5 pl-3 pr-10 text-xs' : 'rounded-2xl py-4 pl-5 pr-14 text-sm'
                    } text-white placeholder-dark-muted focus:outline-none focus:border-blue-500/50 transition-all shadow-inner`}
                  />
                  <button 
                    onClick={() => handleSend()}
                    className={`absolute ${
                      isNotebook ? 'right-1.5 p-1.5' : 'right-2 p-2.5'
                    } bg-blue-600 text-white rounded-xl hover:bg-blue-500 transition-all shadow-[0_0_15px_rgba(37,99,235,0.4)] active:scale-95`}
                  >
                    <svg className={`${isNotebook ? 'w-3.5 h-3.5' : 'w-5 h-5'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
                    </svg>
                  </button>
                </>
              )}
            </div>
            <div className={`text-center ${isNotebook ? 'mt-1' : 'mt-3'}`}>
              <span className="text-[9px] text-dark-muted font-bold uppercase tracking-[0.2em] opacity-50">
                Powered by Aura Autonomous Agent Stack
              </span>
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: Prompts and Logs */}
        <div className={`${
          isNotebook 
            ? 'flex w-[195px] xl:w-[220px] gap-2 overflow-hidden' 
            : 'hidden xl:flex w-[300px] gap-6 overflow-y-auto pr-1'
        } flex-col h-full shrink-0`}>
          {/* Agent Mode Card */}
          <div className={`bg-dark-card border border-dark-border ${
            isNotebook ? 'rounded-xl p-2.5' : 'rounded-3xl p-4'
          } shadow-2xl shrink-0`}>
            <div className="flex items-center justify-between mb-1.5 xl:mb-3">
              <h3 className={`${isNotebook ? 'text-[8px]' : 'text-[10px]'} font-black text-dark-muted uppercase tracking-widest`}>Agent Mode</h3>
            </div>

            {/* Mode Toggle — single compact row */}
            <div className="flex gap-1.5">
              <button
                onClick={() => {
                  setIsAutonomousMode(false);
                  addLog('[MODE] Copilot Mode active: manual confirmation required.');
                }}
                className={`flex-1 flex items-center justify-center gap-1.5 ${isNotebook ? 'py-1.5 px-1 rounded-lg' : 'py-2 px-2 rounded-xl'} border transition-all ${
                  !isAutonomousMode || !isConnected
                    ? 'bg-blue-600/15 border-blue-500/50 text-blue-400'
                    : 'bg-dark-input border-dark-border/40 text-dark-muted hover:text-gray-300 hover:border-dark-border'
                }`}
              >
                <svg className={`${isNotebook ? 'w-3 h-3' : 'w-3.5 h-3.5'} shrink-0`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                </svg>
                <span className={`${isNotebook ? 'text-[8px]' : 'text-[10px]'} font-bold`}>Copilot</span>
              </button>

              <button
                onClick={() => {
                  if (!isConnected) {
                    setIsWalletModalOpen(true);
                    addLog('[WALLET] Connect your wallet to enable Autonomous Mode.');
                    return;
                  }
                  setIsAutonomousMode(true);
                  addLog(`[MODE] Autonomous Mode active: Safe Cap ${remainingLimit.toFixed(2)} USDC.`);
                  if (!unlockedAgent) {
                    openAgentModal(hasAgentKey ? 'unlock' : 'create');
                  }
                }}
                className={`flex-1 flex items-center justify-center gap-1.5 ${isNotebook ? 'py-1.5 px-1 rounded-lg' : 'py-2 px-2 rounded-xl'} border transition-all ${
                  isAutonomousMode && isConnected
                    ? 'bg-emerald-600/15 border-emerald-500/50 text-emerald-400'
                    : 'bg-dark-input border-dark-border/40 text-dark-muted hover:text-gray-300 hover:border-dark-border'
                }`}
                title={!isConnected ? 'Connect your wallet to enable Autonomous Mode' : 'Autonomous Mode'}
              >
                <div className="relative shrink-0">
                  {!isConnected ? (
                    <svg className={`${isNotebook ? 'w-3 h-3' : 'w-3.5 h-3.5'} text-dark-muted`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                    </svg>
                  ) : (
                    <svg className={`${isNotebook ? 'w-3 h-3' : 'w-3.5 h-3.5'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
                    </svg>
                  )}
                  {isAutonomousMode && isConnected && (
                    <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 bg-emerald-400 rounded-full animate-pulse" />
                  )}
                </div>
                <span className={`${isNotebook ? 'text-[8px]' : 'text-[10px]'} font-bold`}>Autonomous</span>
              </button>
            </div>

            {/* Safe Cap & Quick Actions inside Agent Mode card */}
            {isAutonomousMode && isConnected && (
              <div className={isNotebook ? 'mt-1.5 space-y-1.5' : 'mt-2.5 space-y-2'}>
                {unlockedAgent ? (
                  <>

                    <button
                      onClick={() => openLimitModal(spendingLimit)}
                      className={`w-full flex items-center justify-between ${isNotebook ? 'px-2.5 py-1.5 rounded-lg' : 'px-3 py-2 rounded-xl'} border transition-all ${
                        spentAmount >= spendingLimit
                          ? 'bg-amber-500/5 hover:bg-amber-500/10 border-amber-500/40 hover:border-amber-400/60'
                          : 'bg-dark-input hover:bg-dark-border border-emerald-500/25 hover:border-emerald-500/50'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <svg className={`${isNotebook ? 'w-2.5 h-2.5' : 'w-3.5 h-3.5'} ${spentAmount >= spendingLimit ? 'text-amber-400' : 'text-emerald-400/60'} shrink-0`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                        </svg>
                        <span className={`${isNotebook ? 'text-[8px]' : 'text-[10px]'} font-semibold text-dark-muted uppercase tracking-wider`}>Safe Cap</span>
                      </div>
                      <div
                        className="flex items-baseline gap-1"
                        title={
                          spentAmount >= spendingLimit
                            ? `Cap reached (${spentAmount.toFixed(2)} / ${spendingLimit.toFixed(0)} USDC) — click to adjust or reset`
                            : `Used: ${spentAmount.toFixed(2)} of ${spendingLimit.toFixed(0)} USDC`
                        }
                      >
                        <span className={`${isNotebook ? 'text-xs' : 'text-sm'} font-black ${spentAmount >= spendingLimit ? 'text-amber-400' : 'text-white'}`}>
                          {spentAmount > 0 ? spentAmount.toFixed(2) : '0.00'}
                        </span>
                        <span className={`${isNotebook ? 'text-[7px]' : 'text-[9px]'} font-bold text-dark-muted`}>
                          / {spendingLimit.toFixed(0)} USDC
                        </span>
                      </div>
                    </button>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openAgentModal('fund')}
                        className={`flex-1 ${isNotebook ? 'py-1 px-2 text-[9px] rounded-lg' : 'py-1.5 px-2.5 text-[11px] rounded-xl'} bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 font-bold transition-all`}
                      >
                        Deposit
                      </button>
                      <button
                        type="button"
                        onClick={() => openAgentModal('return')}
                        className={`flex-1 ${isNotebook ? 'py-1 px-2 text-[9px] rounded-lg' : 'py-1.5 px-2.5 text-[11px] rounded-xl'} bg-blue-500/15 hover:bg-blue-500/25 border border-blue-500/30 text-blue-300 font-bold transition-all`}
                      >
                        Withdraw
                      </button>
                    </div>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => openAgentModal(hasAgentKey ? 'unlock' : 'create')}
                    className={`w-full ${isNotebook ? 'py-1.5 text-[9px] rounded-lg' : 'py-2 text-xs rounded-xl'} bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 font-bold transition-all`}
                  >
                    {hasAgentKey ? '🔒 Authorize Session' : '+ Create Agent Wallet'}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Suggested Actions */}
          <div className={`bg-dark-card border border-dark-border ${
            isNotebook ? 'rounded-xl p-2.5' : 'rounded-3xl p-6'
          } shadow-2xl shrink-0`}>
            <h3 className={`${isNotebook ? 'text-[8px] mb-1.5' : 'text-xs mb-4'} font-black text-dark-muted uppercase tracking-widest`}>Suggested Actions</h3>
            <div className={`${isNotebook ? 'space-y-1' : 'space-y-2'}`}>
              {suggestedPrompts.map((prompt, idx) => (
                <button 
                  key={idx}
                  onClick={() => handleSend(prompt)}
                  className={`w-full text-left ${
                    isNotebook ? 'p-1.5 rounded-lg' : 'p-3 rounded-xl'
                  } bg-dark-input border border-dark-border/50 hover:bg-dark-border hover:border-blue-500/30 transition-all group flex items-center justify-between`}
                >
                  <span className={`${isNotebook ? 'text-[10px]' : 'text-xs'} font-bold text-gray-300 group-hover:text-white transition-colors line-clamp-1`}>{prompt}</span>
                  <svg className={`${isNotebook ? 'w-3 h-3' : 'w-4 h-4'} text-dark-muted group-hover:text-blue-400 transition-colors shrink-0 ml-1`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
                </button>
              ))}
            </div>
          </div>

          {/* Agent Terminal Logs */}
          <div className={`bg-dark-bg border border-dark-border ${
            isNotebook ? 'rounded-xl p-2.5' : 'rounded-3xl p-5'
          } shadow-inner flex-1 min-h-0 flex flex-col overflow-hidden relative`}>
            {/* Terminal Top Bar */}
            <div className={`flex items-center gap-2 ${isNotebook ? 'mb-1.5' : 'mb-4'} shrink-0`}>
              <div className={`${isNotebook ? 'w-2 h-2' : 'w-2.5 h-2.5'} rounded-full bg-red-500/80`}></div>
              <div className={`${isNotebook ? 'w-2 h-2' : 'w-2.5 h-2.5'} rounded-full bg-yellow-500/80`}></div>
              <div className={`${isNotebook ? 'w-2 h-2' : 'w-2.5 h-2.5'} rounded-full bg-green-500/80`}></div>
              <span className={`ml-2 text-[10px] font-mono text-dark-muted`}>agent-logs.sh</span>
            </div>
            
            <div className={`flex-1 min-h-0 overflow-y-auto overflow-x-hidden ${
              isNotebook ? 'space-y-1 text-[8px] sm:text-[9px] pb-6' : 'space-y-2 text-[10px] pb-12'
            } font-mono leading-relaxed scrollbar-none`}>
              <AnimatePresence>
                {logs.map((log, idx) => (
                  <motion.div 
                    key={idx}
                    initial={{ opacity: 0, x: -10 }}
                    animate={{ opacity: 1, x: 0 }}
                    className={`
                      ${log.startsWith('[SYSTEM]') ? 'text-blue-400' : ''}
                      ${log.startsWith('[AGENT]') ? 'text-green-400' : ''}
                      ${log.startsWith('[USER]') ? 'text-purple-400' : ''}
                      ${log.startsWith('[POLICY]') ? 'text-emerald-400 font-bold' : ''}
                      ${log.startsWith('[AUTONOMOUS]') ? 'text-cyan-300 font-bold' : ''}
                      ${log.startsWith('[SECURITY]') ? 'text-red-400 font-bold' : ''}
                      ${log.startsWith('[MODE]') ? 'text-yellow-300 font-bold' : ''}
                    `}
                  >
                    <span className="opacity-50 select-none mr-2">{'>'}</span>
                    {log}
                  </motion.div>
                ))}
              </AnimatePresence>
              <div ref={logsEndRef} />
            </div>
            <div className={`absolute bottom-0 left-0 w-full ${isNotebook ? 'h-6' : 'h-12'} bg-gradient-to-t from-dark-bg to-transparent pointer-events-none`}></div>
          </div>
        </div>

      </div>

      {swapModalData && (
        <SwapModal
          isOpen={isSwapModalOpen}
          onClose={() => {
            setIsSwapModalOpen(false);
            refetchAllBalances();
          }}
          tokenIn={swapModalData.tokenIn}
          tokenOut={swapModalData.tokenOut}
          amountIn={swapModalData.amountIn}
          amountOut={swapModalData.amountOut}
          rawAmountIn={swapModalData.rawAmountIn}
          userAddress={address}
          slippage={swapModalData.slippage || '0.5'}
          quote={swapModalData.quote}
          selectedDEX={isMainnet ? 'uniswap' : 'synthra'}
          onComplete={handleSwapSuccess}
        />
      )}

      {bridgeModalData && (
        <BridgeModal
          isOpen={isBridgeModalOpen}
          onClose={() => {
            setIsBridgeModalOpen(false);
            refetchAllBalances();
          }}
          amount={bridgeModalData.amount}
          fromChain={bridgeModalData.fromChain}
          toChain={bridgeModalData.toChain}
          token={bridgeModalData.token}
          userAddress={address}
          receiverAddress={bridgeModalData.receiverAddress || address}
          onComplete={handleBridgeSuccess}
        />
      )}

      <WalletModal
        isOpen={isWalletModalOpen}
        onClose={() => setIsWalletModalOpen(false)}
        connectors={connectors}
        onSelectWallet={(connector) => {
            connect({ connector });
            setIsWalletModalOpen(false);
        }}
      />

      <AgentWalletModal
        isOpen={isAgentModalOpen}
        onClose={() => setIsAgentModalOpen(false)}
        mainAddress={address}
        mainUsdcBalance={currentUsdcBalance}
        mainBalances={{
          USDC: currentUsdcBalance,
          EURC: currentEurcBalance,
          cirBTC: currentCirbtcBalance,
          USDT: currentUsdtBalance,
        }}
        tokenUsdRates={tokenUsdRates}
        chainId={chainId}
        networkName={networkName}
        switchChainAsync={switchChainAsync}
        hasKeystore={hasAgentKey}
        storedAgentAddress={storedAgentAddr}
        unlockedAgent={unlockedAgent}
        agentBalances={agentBalances}
        initialSection={agentModalSection}
        initialAsset={agentModalAsset}
        initialAmount={agentModalAmount}
        explorerUrl={explorerUrl}
        onTxCompleted={({ type, amount, symbol, txHash }) => {
          if (!txHash) return;
          const content = type === 'withdraw'
            ? `💸 **Withdrawal Completed!**\n\nReturned **${amount} ${symbol}** from Agent Wallet to your **Main Wallet**.`
            : `⚡ **Deposit Completed!**\n\nAdded **${amount} ${symbol}** from Main Wallet to your **Agent Wallet**.`;
          setMessages(prev => [...prev, { role: 'assistant', content, txHash }]);
        }}
        onAgentUnlocked={(unlocked, isNew = false) => {
          setUnlockedAgent(unlocked);
          setHasAgentKey(true);
          setStoredAgentAddr(unlocked.address);
          if (isNew) setSpentAmount(0);
          refreshAgentBalances(unlocked.address);
        }}
        onAgentLocked={() => {
          clearCachedAgentSession(address);
          setUnlockedAgent(null);
          setSpentAmount(0);
          addLog('[AGENT WALLET] Session locked.');
        }}
        onRefreshBalances={refetchAllBalances}
        onLog={addLog}
      />

      {/* Policy Engine / Spending Cap Modal */}
      <AnimatePresence>
        {isLimitModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            {/* Backdrop */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsLimitModalOpen(false)}
              className="absolute inset-0 bg-black/75 backdrop-blur-sm"
            />

            {/* Modal Card */}
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 10 }}
              transition={{ duration: 0.2 }}
              className="relative w-full max-w-md bg-[#0d131f] border border-[#1e293b] rounded-2xl p-5 sm:p-6 shadow-2xl shadow-black/60 z-10 overflow-hidden"
            >
              {/* Top Accent Gradient */}
              <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-emerald-500 via-teal-400 to-cyan-500" />

              {/* Header */}
              <div className="flex items-start justify-between mb-5">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
                    </svg>
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-white leading-tight">Safe Spending Cap</h3>
                    <p className="text-xs text-dark-muted mt-0.5">Autonomous Agent Policies (Arc Network)</p>
                  </div>
                </div>
                <button
                  onClick={() => setIsLimitModalOpen(false)}
                  className="text-dark-muted hover:text-white transition-colors p-1 rounded-lg hover:bg-white/5"
                >
                  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>

              {/* Status Overview Grid */}
              <div className="grid grid-cols-3 gap-2.5 mb-5 p-3 rounded-xl bg-[#080d16] border border-white/5">
                <div className="text-center">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-muted">Total Cap</div>
                  <div className="text-sm font-bold text-white mt-0.5">{spendingLimit.toFixed(2)}</div>
                  <div className="text-[9px] text-dark-muted">USDC</div>
                </div>
                <div className="text-center border-x border-white/5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-muted">Spent</div>
                  <div className="text-sm font-bold text-amber-400 mt-0.5">{spentAmount.toFixed(2)}</div>
                  <div className="text-[9px] text-dark-muted">USDC</div>
                </div>
                <div className="text-center">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-dark-muted">Available</div>
                  <div className="text-sm font-bold text-emerald-400 mt-0.5">{remainingLimit.toFixed(2)}</div>
                  <div className="text-[9px] text-dark-muted">USDC</div>
                </div>
              </div>

              {/* Progress Bar */}
              <div className="mb-5">
                <div className="flex items-center justify-between text-xs text-dark-muted mb-1.5">
                  <span>Session quota usage</span>
                  <span className="font-semibold text-white">
                    {spendingLimit > 0 ? Math.min(100, Math.round((spentAmount / spendingLimit) * 100)) : 0}%
                  </span>
                </div>
                <div className="w-full h-2 rounded-full bg-white/5 overflow-hidden">
                  <div
                    className={`h-full transition-all duration-300 ${
                      spentAmount >= spendingLimit
                        ? 'bg-gradient-to-r from-amber-500 to-red-500'
                        : 'bg-gradient-to-r from-emerald-500 to-teal-400'
                    }`}
                    style={{
                      width: `${spendingLimit > 0 ? Math.min(100, (spentAmount / spendingLimit) * 100) : 0}%`
                    }}
                  />
                </div>
              </div>

              {/* Preset Buttons */}
              <div className="mb-4">
                <label className="block text-xs font-semibold text-dark-muted mb-2">Quick Presets (USDC)</label>
                <div className="grid grid-cols-4 gap-2">
                  {[5, 10, 25, 50].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => handleLimitInputChange(String(preset))}
                      className={`py-1.5 rounded-lg text-xs font-bold border transition-all ${
                        Number(customLimitInput) === preset
                          ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300 shadow-sm'
                          : 'bg-white/5 border-white/10 text-gray-300 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      {preset} USDC
                    </button>
                  ))}
                </div>
              </div>

              {/* Custom Input */}
              <div className="mb-4">
                <label className="block text-xs font-semibold text-dark-muted mb-2">Custom Amount</label>
                <div className="relative">
                  <input
                    type="number"
                    min="1"
                    max="1000"
                    step="0.5"
                    value={customLimitInput}
                    onChange={(e) => handleLimitInputChange(e.target.value)}
                    placeholder="Ex: 15"
                    className="w-full bg-[#080d16] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm font-semibold text-white placeholder-gray-500 focus:outline-none focus:border-emerald-500/50 focus:ring-1 focus:ring-emerald-500/50"
                  />
                  <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-dark-muted">
                    USDC
                  </span>
                </div>
              </div>

              {/* Policy / Reset Cycle Choice */}
              {spentAmount > 0 ? (() => {
                const draftCap = parseFloat(customLimitInput);
                const effectiveCap = !isNaN(draftCap) && draftCap > 0 ? draftCap : spendingLimit;
                const exceedsDraft = spentAmount >= effectiveCap;
                const previewAvail = resetUsageOnSave ? effectiveCap : Math.max(0, effectiveCap - spentAmount);
                return (
                  <label
                    className={`mb-5 p-3 rounded-xl border flex items-start gap-2.5 cursor-pointer transition-colors ${
                      exceedsDraft && !resetUsageOnSave
                        ? 'bg-amber-500/10 border-amber-500/35'
                        : 'bg-[#080d16] border-white/10 hover:border-emerald-500/35'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={resetUsageOnSave}
                      onChange={(e) => setResetUsageOnSave(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded accent-emerald-500 shrink-0 cursor-pointer"
                    />
                    <div className="min-w-0 text-xs leading-snug">
                      <div className="font-bold text-white">
                        Start fresh cycle (reset {spentAmount.toFixed(2)} USDC spent)
                      </div>
                      <div className={`mt-0.5 font-medium ${exceedsDraft && !resetUsageOnSave ? 'text-amber-300' : 'text-emerald-400/90'}`}>
                        {resetUsageOnSave
                          ? `Available after save: ${effectiveCap.toFixed(2)} USDC`
                          : exceedsDraft
                            ? '0.00 USDC left until usage is reset'
                            : `Available after save: ${previewAvail.toFixed(2)} USDC`}
                      </div>
                    </div>
                  </label>
                );
              })() : (
                <div className="p-3 rounded-xl bg-blue-500/5 border border-blue-500/20 text-xs text-blue-300/90 leading-relaxed mb-5">
                  Transactions within your available cap execute seamlessly in Autonomous Mode. Larger or out-of-policy transactions always require manual approval.
                </div>
              )}

              {/* Action Buttons */}
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    const parsed = parseFloat(customLimitInput);
                    if (!isNaN(parsed) && parsed > 0) {
                      setSpendingLimit(parsed);
                      if (resetUsageOnSave) {
                        setSpentAmount(0);
                        addLog(`[POLICY] Safe Cap updated to ${parsed.toFixed(2)} USDC (usage reset to 0.00).`);
                      } else {
                        addLog(`[POLICY] Safe Cap updated to ${parsed.toFixed(2)} USDC.`);
                      }
                      setIsLimitModalOpen(false);
                    }
                  }}
                  className="w-full py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-xs font-bold text-white shadow-lg shadow-emerald-500/20 transition-all active:scale-98"
                >
                  Save Cap
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </section>
  );
}
