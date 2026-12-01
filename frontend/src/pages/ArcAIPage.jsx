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
import { getTokenBySymbol } from '../config/tokens';
import { getChainById, getAllChains } from '../config/chains';
import { toRaw, arcGasHeadroom, waitForReceipt, ensureWalletChain } from '../utils/chainUtils';
import {
  fetchUniswapArcQuote,
  getUniswapAllowance,
  buildUniswapApproveTx,
  buildUniswapSwapTx
} from '../utils/uniswapArc';
import { executeCctpBridge } from '../utils/cctpBridge';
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

  const refetchAllBalances = () => {
    refetchBalance?.();
    refetchEurcBalance?.();
    refetchCirbtcBalance?.();
    refetchUsdtBalance?.();
  };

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

  const remainingLimit = Math.max(0, spendingLimit - spentAmount);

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
        setMessages(prev => [...prev, { 
          role: 'assistant', 
          content: data.message.content, 
          action: data.action || null 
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

  const handleSwapSuccess = (swapResult) => {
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
      setSpentAmount(prev => {
        const nextSpent = prev + parsedAmt;
        const newRemaining = Math.max(0, spendingLimit - nextSpent);
        addLog(`[POLICY] Cap debit recorded: ${parsedAmt} USDC. Remaining cap: ${newRemaining.toFixed(2)} USDC`);
        return nextSpent;
      });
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
    const destChainObj = bridgeResult?.toChain || bridgeModalData?.toChain;
    const destName = destChainObj?.name || 'Destination Chain';
    const destExplorerUrl = destChainObj?.explorer || '';

    addLog(`[AGENT] CCTP Bridge initiated & verified! ${burnHash ? `Tx: ${burnHash.slice(0, 10)}...${burnHash.slice(-8)}` : ''}`);
    addLog(`[SYSTEM] Cross-chain burn verified by Circle.`);
    refetchBalance?.();

    if (isAutonomousMode && amt) {
      const parsedAmt = Number(amt) || 0;
      setSpentAmount(prev => {
        const nextSpent = prev + parsedAmt;
        const newRemaining = Math.max(0, spendingLimit - nextSpent);
        addLog(`[POLICY] Cap debit recorded: ${parsedAmt} USDC. Remaining cap: ${newRemaining.toFixed(2)} USDC`);
        return nextSpent;
      });
    }

    if (burnHash) {
      setMessages(prev => [...prev, {
        role: 'assistant',
        content: `🌉 **Cross-Chain Bridge Completed!**\n\nBridged **${amt} USDC** from ${networkName} to **${destName}** via Circle CCTP.`,
        txHash: burnHash,
        destTxHash: receiveHash,
        destChainName: destName,
        destExplorerUrl
      }]);
    } else {
      setMessages(prev => [...prev, {
        role: 'assistant',
        content: `🌉 **Cross-Chain Bridge Completed!**\n\nBridged **${amt} USDC** from ${networkName} to **${destName}** via Circle CCTP.`,
        destTxHash: receiveHash,
        destChainName: destName,
        destExplorerUrl
      }]);
    }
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
      const sourceBalance = getTokenBalance(fromSymbol);

      // Strict balance check for the selected source token
      if (swapAmount > sourceBalance) {
        const balStr = sourceBalance.toFixed(fromSymbol === 'CIRBTC' ? 6 : 4);
        const displaySym = fromSymbol === 'CIRBTC' ? 'cirBTC' : fromSymbol;
        addLog(`[SECURITY] Blocked swap: Insufficient balance (${balStr} < ${swapAmount} ${displaySym})`);
        setMessages(prev => [...prev, {
          role: 'assistant',
          content: `⚠️ **Insufficient Balance:** Your wallet currently has **${balStr} ${displaySym}**, which is insufficient to swap **${swapAmount} ${displaySym}**. Please top up your wallet or enter a lower amount.`
        }]);
        return;
      }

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
      // AUTONOMOUS MODE: ZERO-MODAL DIRECT ON-CHAIN EXECUTION
      // ==========================================
      const isWithinCap = isAutonomousMode && swapAmount <= remainingLimit;
      if (isWithinCap && isMainnet) {
        setExecutingMsgIdx(msgIdx);
        addLog(`[AUTONOMOUS] Policy verified: ${swapAmount} <= ${remainingLimit.toFixed(2)} USDC cap.`);
        addLog(`[AUTONOMOUS] Routing swap on Uniswap V3 (${tIn.symbol} -> ${tOut.symbol})...`);

        try {
          addLog(`[SYSTEM] Verifying wallet network (${networkName})...`);
          await ensureWalletChain(chainId, switchChainAsync);

          const quote = await fetchUniswapArcQuote({
            tokenIn: tIn,
            tokenOut: tOut,
            amountInRaw: rawIn,
            slippage: 0.5
          });
          const calculatedOut = quote?.amountOutFormatted || '';

          // Step 1: Check token allowance and approve if needed
          const currentAllowance = await getUniswapAllowance(tIn.address, address);
          if (currentAllowance < BigInt(rawIn)) {
            addLog(`[AUTONOMOUS] Approving ${tIn.symbol} allowance for Uniswap Router...`);
            const approveTx = buildUniswapApproveTx(tIn.address, rawIn);
            const approveHash = await window.ethereum.request({
              method: 'eth_sendTransaction',
              params: [{ from: address, to: approveTx.to, data: approveTx.data }]
            });
            addLog(`[TX] Approval broadcasted: ${approveHash.slice(0, 10)}...`);
            await waitForReceipt(approveHash);
            addLog(`[TX] Allowance confirmed on-chain ✅`);
          }

          // Step 2: Build & Broadcast Swap Transaction
          addLog(`[AUTONOMOUS] Executing swap via SwapRouter02...`);
          const swapTx = buildUniswapSwapTx({
            tokenInAddress: tIn.address,
            tokenOutAddress: tOut.address,
            fee: quote?.fee || 500,
            recipient: address,
            amountInRaw: rawIn,
            amountOutRaw: quote?.amountOutRaw,
            slippage: 0.5,
            path: quote?.path,
            isMultihop: quote?.isMultihop
          });

          const hash = await window.ethereum.request({
            method: 'eth_sendTransaction',
            params: [{
              from: address,
              to: swapTx.to,
              data: swapTx.data,
              value: '0x0',
              gas: arcGasHeadroom(350000)
            }]
          });

          addLog(`[TX] Swap broadcasted! Hash: ${hash.slice(0, 10)}...${hash.slice(-6)}`);
          addLog(`[AUTONOMOUS] Waiting for block finalization on Arc Network...`);

          // Step 3: Wait for receipt
          await waitForReceipt(hash);
          addLog(`[CONFIRMED] Swap finalized on Arc Mainnet! ✅`);

          // Save trade to history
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
            provider: 'Uniswap V3 (Autonomous)'
          });

          // Update spent amount for policy engine
          setSpentAmount(prev => {
            const nextSpent = prev + swapAmount;
            addLog(`[POLICY] Session spend updated: ${nextSpent.toFixed(2)} / ${spendingLimit.toFixed(2)} USDC`);
            return nextSpent;
          });

          setExecutedActions(prev => new Set([...prev, msgIdx]));

          // Confetti celebration
          try {
            confetti({ particleCount: 90, spread: 65, origin: { y: 0.6 } });
          } catch (_) {}

          // Post receipt in chat
          setMessages(prev => [...prev, {
            role: 'assistant',
            content: `⚡ **Autonomous Swap Executed Successfully!**\n\nSwapped **${amount} ${tIn.symbol}** for **${calculatedOut || '~'} ${tOut.symbol}** directly via Uniswap V3 on Arc Mainnet within your Safe Cap policy.`,
            txHash: hash
          }]);

          refetchAllBalances();
        } catch (err) {
          console.error('[Autonomous Swap Error]:', err);
          const isUserRejection = err?.code === 4001 || err?.message?.includes('rejected') || err?.message?.includes('denied');
          if (isUserRejection) {
            addLog(`[AUTONOMOUS] Transaction cancelled by user in wallet.`);
          } else {
            addLog(`[AUTONOMOUS ERROR] ${err?.message?.slice(0, 50) || 'Failed to execute direct swap.'}`);
          }
        } finally {
          setExecutingMsgIdx(null);
        }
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
      const { amount, destination } = actionDetails.payload || {};
      const bridgeAmount = Number(amount || 0);

      if (bridgeAmount > currentUsdcBalance) {
        addLog(`[SECURITY] Blocked bridge: Insufficient balance (${currentUsdcBalance.toFixed(4)} < ${bridgeAmount} USDC)`);
        setMessages(prev => [...prev, {
          role: 'assistant',
          content: `⚠️ **Insufficient Balance:** Your wallet currently has **${currentUsdcBalance.toFixed(4)} USDC**, which is insufficient to bridge **${bridgeAmount} USDC**.`
        }]);
        return;
      }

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

      const bridgeToken = getTokenBySymbol('USDC', chainId);
      const isWithinCap = isAutonomousMode && bridgeAmount <= remainingLimit;

      // ==========================================
      // AUTONOMOUS MODE: ZERO-MODAL DIRECT CCTP EXECUTION
      // ==========================================
      if (isWithinCap) {
        setExecutingMsgIdx(msgIdx);
        addLog(`[AUTONOMOUS] Policy verified: ${bridgeAmount} <= ${remainingLimit.toFixed(2)} USDC cap.`);
        addLog(`[AUTONOMOUS] Routing CCTP bridge (${arcChain?.name} -> ${matchedChain?.name || destination})...`);

        try {
          const result = await executeCctpBridge({
            amount: String(amount),
            fromChain: arcChain,
            toChain: matchedChain,
            token: bridgeToken,
            userAddress: address,
            receiverAddress: address,
            switchChainAsync,
            onLog: (msg) => addLog(`[AUTONOMOUS] ${msg}`),
          });

          addLog(`[CONFIRMED] Bridge finalized via Circle CCTP! ✅`);

          setSpentAmount(prev => {
            const nextSpent = prev + bridgeAmount;
            addLog(`[POLICY] Session spend updated: ${nextSpent.toFixed(2)} / ${spendingLimit.toFixed(2)} USDC`);
            return nextSpent;
          });

          setExecutedActions(prev => new Set([...prev, msgIdx]));

          try {
            confetti({ particleCount: 90, spread: 65, origin: { y: 0.6 } });
          } catch (_) {}

          setMessages(prev => [...prev, {
            role: 'assistant',
            content: `⚡ **Autonomous Bridge Executed Successfully!**\n\nBridged **${amount} USDC** from ${networkName} to **${matchedChain?.name || destination}** via Circle CCTP within your Safe Cap policy.`,
            txHash: result?.burnTxHash,
            destTxHash: result?.receiveTxHash || '',
            destChainName: matchedChain?.name || destination,
            destExplorerUrl: matchedChain?.explorer || ''
          }]);

          refetchAllBalances();
        } catch (err) {
          console.error('[Autonomous Bridge Error]:', err);
          const isUserRejection = err?.code === 4001 || err?.message?.toLowerCase().includes('rejected') || err?.message?.toLowerCase().includes('denied') || err?.message?.toLowerCase().includes('cancelled');
          if (isUserRejection) {
            addLog(`[AUTONOMOUS] Transaction cancelled by user in wallet.`);
          } else {
            addLog(`[AUTONOMOUS ERROR] ${err?.message?.slice(0, 60) || 'Failed to execute direct bridge.'}`);
          }
        } finally {
          setExecutingMsgIdx(null);
        }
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
  };

  const suggestedPrompts = [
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
                <span className="text-dark-muted font-medium">Agent Wallet</span>
                <span className={`text-blue-400 font-mono bg-blue-500/10 px-2 py-0.5 rounded border border-blue-500/20 ${isNotebook ? 'text-[9px]' : 'text-xs'}`}>
                  {address ? `${address.slice(0,6)}...${address.slice(-4)}` : '0x0000...0000'}
                </span>
              </div>
            </div>
          </div>

          {/* Active Modules */}
          <div className={`bg-dark-card border border-dark-border ${
            isNotebook ? 'rounded-xl p-2.5 flex-1 min-h-0 flex flex-col justify-between' : 'rounded-3xl p-6 flex-1 flex flex-col justify-between'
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
            {messages.map((msg, idx) => (
              <div key={idx} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[85%] rounded-2xl ${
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
                  
                  {/* Action Execution Button */}
                  {msg.action && msg.action.action !== 'SHOW_STATS' && (
                    <div className={`${isNotebook ? 'mt-2.5 pt-2.5' : 'mt-4 pt-4'} border-t border-dark-border/50`}>
                      {(() => {
                        const sourceSym = msg.action.action === 'UI_PREPARE_BRIDGE' ? 'USDC' : (msg.action.payload?.from || 'USDC');
                        const sourceBal = getTokenBalance(sourceSym);
                        const isInsufficient = (msg.action.action === 'UI_PREPARE_SWAP' || msg.action.action === 'UI_PREPARE_BRIDGE') && 
                          Number(msg.action.payload?.amount || 0) > sourceBal;

                        if (isInsufficient) {
                          const formattedSourceBal = sourceSym.toUpperCase() === 'CIRBTC'
                            ? sourceBal.toFixed(6)
                            : (sourceBal >= 0.01 ? (Math.floor(sourceBal * 100) / 100).toFixed(2) : sourceBal.toFixed(4));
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

                        const actionAmount = Number(msg.action.payload?.amount || 0);
                        const isInvoiceAction = msg.action.action === 'UI_GENERATE_INVOICE';
                        const isActionAutonomous = isAutonomousMode && (msg.action.action === 'UI_PREPARE_SWAP' || msg.action.action === 'UI_PREPARE_BRIDGE');
                        const isWithinAutonomousCap = isActionAutonomous && actionAmount <= remainingLimit;
                        const isOverCap = isActionAutonomous && actionAmount > remainingLimit;

                        let buttonLabel = 'Confirm & Execute ➔';
                        let buttonGradient = 'from-blue-600 to-cyan-600 hover:from-blue-500 hover:to-cyan-500 shadow-[0_0_15px_rgba(37,99,235,0.4)]';

                        if (isInvoiceAction && isAutonomousMode) {
                          buttonLabel = `Generate Invoice Link (${actionAmount} ${msg.action.payload?.currency || 'USDC'}) ➔`;
                          buttonGradient = 'from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 shadow-[0_0_15px_rgba(16,185,129,0.4)]';
                        } else if (isWithinAutonomousCap) {
                          buttonLabel = `Execute within Safe Cap (${actionAmount} ${msg.action.payload?.from || 'USDC'}) ➔`;
                          buttonGradient = 'from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 shadow-[0_0_15px_rgba(16,185,129,0.4)]';
                        } else if (msg.action.action === 'UI_PREPARE_SWAP') {
                          buttonLabel = `Confirm & Swap (${msg.action.payload?.amount} ${msg.action.payload?.from || 'USDC'}) ➔`;
                        } else if (msg.action.action === 'UI_PREPARE_BRIDGE') {
                          buttonLabel = `Confirm & Bridge (${msg.action.payload?.amount} USDC) ➔`;
                        } else if (isInvoiceAction) {
                          buttonLabel = `Open Invoice Generator ➔`;
                        }

                        const isThisExecuting = executingMsgIdx === idx;
                        const isActionExecuted = executedActions.has(idx);

                        return (
                          <div className="space-y-1.5">
                            {isOverCap && (
                              <div className="p-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-[11px] font-bold flex items-center gap-1.5">
                                <svg className="w-3.5 h-3.5 text-amber-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                                </svg>
                                <span>Exceeds Safe Cap ({actionAmount} &gt; {remainingLimit.toFixed(2)} USDC). Manual confirmation required.</span>
                              </div>
                            )}

                            {isWithinAutonomousCap && !isActionExecuted && (
                              <div className="flex items-center justify-between px-1 text-[10px] text-emerald-400 font-bold">
                                <span>Approved by Security Policy</span>
                                <span>Remaining cap after: {Math.max(0, remainingLimit - actionAmount).toFixed(2)} USDC</span>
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
            ))}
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
              {!isConnected && (
                <span className={`${isNotebook ? 'text-[7px]' : 'text-[8px]'} font-semibold text-amber-400/90 bg-amber-400/10 px-1.5 py-0.5 rounded border border-amber-400/20`}>
                  Disconnected
                </span>
              )}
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

            {/* Safe Cap — single row, only shown when connected AND Autonomous Mode is active */}
            {isAutonomousMode && isConnected && (
              <button
                onClick={() => {
                  setCustomLimitInput(String(spendingLimit));
                  setIsLimitModalOpen(true);
                }}
                className={`w-full flex items-center justify-between ${isNotebook ? 'mt-2 px-2.5 py-1.5 rounded-lg' : 'mt-3 px-3 py-2 rounded-xl'} bg-dark-input hover:bg-dark-border border border-emerald-500/25 hover:border-emerald-500/50 transition-all`}
              >
                <div className="flex items-center gap-2">
                  <svg className={`${isNotebook ? 'w-2.5 h-2.5' : 'w-3.5 h-3.5'} text-emerald-400/60 shrink-0`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                  </svg>
                  <span className={`${isNotebook ? 'text-[8px]' : 'text-[10px]'} font-semibold text-dark-muted uppercase tracking-wider`}>Safe Cap</span>
                </div>
                <div className="flex items-baseline gap-1" title={`Used: ${spentAmount.toFixed(2)} of ${spendingLimit.toFixed(0)} USDC`}>
                  <span className={`${isNotebook ? 'text-xs' : 'text-sm'} font-black text-white`}>
                    {spentAmount > 0 ? spentAmount.toFixed(2) : '0.00'}
                  </span>
                  <span className={`${isNotebook ? 'text-[7px]' : 'text-[9px]'} font-bold text-dark-muted`}>
                    / {spendingLimit.toFixed(0)} USDC
                  </span>
                </div>
              </button>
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
          receiverAddress={address}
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
                    className="h-full bg-gradient-to-r from-emerald-500 to-teal-400 transition-all duration-300"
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
                      onClick={() => setCustomLimitInput(String(preset))}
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
              <div className="mb-5">
                <label className="block text-xs font-semibold text-dark-muted mb-2">Custom Amount</label>
                <div className="relative">
                  <input
                    type="number"
                    min="1"
                    max="1000"
                    step="0.5"
                    value={customLimitInput}
                    onChange={(e) => setCustomLimitInput(e.target.value)}
                    placeholder="Ex: 15"
                    className="w-full bg-[#080d16] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm font-semibold text-white placeholder-gray-500 focus:outline-none focus:border-emerald-500/50 focus:ring-1 focus:ring-emerald-500/50"
                  />
                  <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-dark-muted">
                    USDC
                  </span>
                </div>
              </div>

              {/* Notice */}
              <div className="p-3 rounded-xl bg-blue-500/5 border border-blue-500/20 text-xs text-blue-300/90 leading-relaxed mb-5">
                Transactions within your available cap execute seamlessly in Autonomous Mode. Larger or out-of-policy transactions always require manual approval.
              </div>

              {/* Action Buttons */}
              <div className="flex items-center gap-2.5">
                {spentAmount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSpentAmount(0);
                      addLog('[POLICY] Session usage history reset to zero.');
                    }}
                    className="px-3.5 py-2.5 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 text-xs font-semibold text-gray-300 hover:text-white transition-all"
                  >
                    Reset Usage
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const parsed = parseFloat(customLimitInput);
                    if (!isNaN(parsed) && parsed > 0) {
                      setSpendingLimit(parsed);
                      addLog(`[POLICY] Safe Cap updated to ${parsed.toFixed(2)} USDC.`);
                      setIsLimitModalOpen(false);
                    }
                  }}
                  className="flex-1 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-xs font-bold text-white shadow-lg shadow-emerald-500/20 transition-all active:scale-98"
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
