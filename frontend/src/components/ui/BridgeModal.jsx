import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { useSwitchChain } from 'wagmi';
import { BRIDGE_FEE } from '../../config/constants';
import { executeCctpBridge } from '../../utils/cctpBridge';

export default function BridgeModal({ isOpen, onClose, amount, fromChain, toChain, token, userAddress, receiverAddress, initialBurnTxHash, onComplete }) {
  const [currentStep, setCurrentStep] = useState(0);
  const [status, setStatus] = useState('idle');
  const [errorMsg, setErrorMsg] = useState('');
  const [burnTxHash, setBurnTxHash] = useState(initialBurnTxHash || '');
  const [receiveTxHash, setReceiveTxHash] = useState('');
  const [attestationStatus, setAttestationStatus] = useState(null);
  const [rescueHashInput, setRescueHashInput] = useState('');
  const [showRescueInput, setShowRescueInput] = useState(false);
  const isExecutingRef = useRef(false);
  const hasStartedRef = useRef(false);

  const handleClose = () => {
    hasStartedRef.current = false;
    isExecutingRef.current = false;
    const finalBurn = burnTxHash;
    const finalReceive = receiveTxHash;
    setBurnTxHash('');
    if (currentStep === 4 && onComplete) {
      onComplete({ burnTxHash: finalBurn, receiveTxHash: finalReceive, amount, fromChain, toChain, token });
    }
    if (onClose) {
      onClose();
    }
  };
  const { switchChainAsync } = useSwitchChain();

  // Helper component for timeline dots
  const StepIndicator = ({ stepIndex }) => {
    const isActive = currentStep === stepIndex;
    const isDone = currentStep > stepIndex || (stepIndex === steps.length - 1 && currentStep === stepIndex && status === 'idle');
    const isLoading = isActive && status === 'loading';
    if (isDone) return (
      <div className="w-5 h-5 rounded-full bg-[#4A90E2] border-2 border-[#4A90E2] flex items-center justify-center shrink-0">
        <svg className="w-3 h-3 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>
      </div>
    );
    if (isLoading) return <div className="w-5 h-5 rounded-full border-2 border-[#4A90E2] border-t-transparent animate-spin shrink-0 shadow-[0_0_12px_rgba(74,144,226,0.6)]" />;
    return <div className={`w-5 h-5 rounded-full border-2 shrink-0 transition-all ${isActive ? 'border-[#4A90E2] bg-[#4A90E2]/20 shadow-[0_0_12px_rgba(74,144,226,0.4)]' : 'border-dark-border bg-transparent'}`} />;
  };

  const executeBridge = async (existingHash = null) => {
    if (isExecutingRef.current) return;
    isExecutingRef.current = true;
    setStatus('loading');
    setErrorMsg('');
    try {
      await executeCctpBridge({
        amount,
        fromChain,
        toChain,
        token,
        userAddress,
        receiverAddress,
        existingBurnHash: existingHash || initialBurnTxHash || null,
        switchChainAsync,
        onStep: (step) => setCurrentStep(step),
        onBurnHash: (hash) => setBurnTxHash(hash),
        onReceiveHash: (hash) => setReceiveTxHash(hash),
        onAttestationProgress: (progress) => setAttestationStatus(progress),
      });

      setCurrentStep(4);
      setStatus('idle');
    } catch (err) {
      console.error('[BridgeModal CCTP]', err);
      const isUserReject = 
        err?.code === 4001 || 
        err?.cause?.code === 4001 ||
        err?.message?.toLowerCase().includes('user rejected') ||
        err?.message?.toLowerCase().includes('cancelled') ||
        err?.message?.toLowerCase().includes('canceled') ||
        err?.message?.toLowerCase().includes('denied');

      if (isUserReject) {
        setErrorMsg('Transaction cancelled in your wallet.');
      } else {
        setErrorMsg(err.message || 'Unknown error');
      }
      setStatus('error');
    } finally {
      isExecutingRef.current = false;
    }
  };

  useEffect(() => {
    if (isOpen) {
      if (hasStartedRef.current) return;
      hasStartedRef.current = true;

      setErrorMsg('');
      setReceiveTxHash('');
      const targetBurn = initialBurnTxHash || null;
      if (targetBurn) {
        setBurnTxHash(targetBurn);
        setCurrentStep(2);
        setStatus('loading');
        executeBridge(targetBurn);
        return undefined;
      }
      if (amount && Number(amount) > 0) {
        setBurnTxHash('');
        setCurrentStep(0);
        setStatus('idle');
        const t = setTimeout(() => {
          executeBridge();
        }, 250);
        return () => {
          clearTimeout(t);
          if (!isExecutingRef.current) {
            hasStartedRef.current = false;
          }
        };
      }
      setBurnTxHash('');
      setCurrentStep(0);
      setStatus('idle');
      setShowRescueInput(true);
    } else {
      hasStartedRef.current = false;
      isExecutingRef.current = false;
      setBurnTxHash('');
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const amtNum = Math.max(0, Number(amount || 0));
  const hasFee = BRIDGE_FEE > 0 && amtNum > BRIDGE_FEE;
  const netAmountNum = hasFee ? (amtNum - BRIDGE_FEE) : amtNum;
  const amountDisplay = amtNum.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 6 });
  const netAmountDisplay = netAmountNum.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 6 });

  const getEstimatedTime = (fromId, toId) => {
    const isEthL1 = fromId === 1 || fromId === 11155111 || toId === 1 || toId === 11155111;
    if (isEthL1) return '1-2 min';
    return '20-30 sec';
  };

  const steps = [
    { label: `Approve ${token?.symbol || 'USDC'}`, hint: 'Approving in your wallet' },
    { label: 'Burn', hint: 'Burning on source network' },
    { label: 'Fetch Attestation', hint: 'Circle validation in progress' },
    { label: `Wait ~${getEstimatedTime(fromChain?.id, toChain?.id)}`, hint: 'Processing cross-chain finality' },
    { label: `Mint ${netAmountDisplay} ${token?.symbol || 'USDC'} on ${toChain?.name || 'Arc'}`, hint: 'Delivering tokens to recipient' },
  ];

  const handleRescueSubmit = (e) => {
    e.preventDefault();
    if (!rescueHashInput || !rescueHashInput.startsWith('0x') || rescueHashInput.length < 32) {
      setErrorMsg('Please enter a valid transaction hash starting with 0x');
      return;
    }
    setShowRescueInput(false);
    setBurnTxHash(rescueHashInput.trim());
    executeBridge(rescueHashInput.trim());
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
        className="fixed inset-0 z-[9999] flex items-center justify-center p-3 sm:p-5 bg-black/75 backdrop-blur-md overflow-y-auto"
      >
        <motion.div
          initial={{ scale: 0.95, opacity: 0, y: 20 }}
          animate={{ scale: 1, opacity: 1, y: 0 }}
          exit={{ scale: 0.95, opacity: 0, y: 20 }}
          transition={{ type: 'spring', damping: 25, stiffness: 300 }}
          className="bg-[#1C1C1E] border border-white/10 rounded-2xl sm:rounded-[32px] w-full max-w-[420px] max-h-[90dvh] overflow-y-auto shadow-[0_0_50px_rgba(0,0,0,0.8)] p-5 sm:p-6 my-auto relative"
          onClick={(e) => e.stopPropagation()}
        >
          <button onClick={handleClose} className="absolute top-5 right-5 text-dark-muted hover:text-white transition-colors">
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
          </button>

          <div className="flex flex-col items-center mt-2 mb-6">
            <div className="relative mb-3">
              <div className="w-14 h-14 rounded-full bg-[#2775CA]/10 border border-[#2775CA]/20 flex items-center justify-center p-2.5 shadow-[0_0_20px_rgba(39,117,202,0.25)]">
                <img
                  src={token?.iconImg || '/tokens/usdc.svg'}
                  alt={token?.symbol || 'USDC'}
                  className="w-full h-full object-contain"
                />
              </div>
              <div className="absolute -bottom-1 -right-1 w-6 h-6 rounded-full bg-[#1C1C1E] border border-white/10 flex items-center justify-center p-0.5">
                <img src={fromChain?.icon} alt={fromChain?.name} className="w-full h-full rounded-full" />
              </div>
            </div>

            <h2 className="text-[22px] font-bold text-white tracking-tight mb-0.5 text-center">
              Bridge {netAmountDisplay} {token?.symbol || 'USDC'}
            </h2>
            <div className="flex items-center gap-1.5 text-xs text-dark-muted font-medium mb-3">
              <span>via Circle CCTP</span>
              {hasFee ? (
                <>
                  <span>•</span>
                  <span>{BRIDGE_FEE.toFixed(2)} fee</span>
                </>
              ) : (
                <>
                  <span>•</span>
                  <span className="text-emerald-400 font-semibold">Zero Fee (1:1)</span>
                </>
              )}
            </div>

            <div className="px-3 py-1 rounded-full bg-white/5 border border-white/10 text-[11px] font-bold text-white/80">
              Steps
            </div>
          </div>

          <div className="bg-white/[0.02] border border-white/5 shadow-[0_0_20px_rgba(0,0,0,0.3)] backdrop-blur-xl rounded-3xl p-5 relative">
            <div className="absolute left-[29px] top-[38px] bottom-[48px] w-[2px] bg-dark-border/40 z-0" />
            {steps.map((step, i) => (
              <div key={i} className={`flex items-center gap-4 relative z-10 ${i < steps.length - 1 ? 'mb-6' : ''}`}>
                <StepIndicator stepIndex={i} />
                <div className="flex-1 flex justify-between items-center">
                  <span className={`font-semibold text-[15px] transition-colors ${currentStep >= i ? (status === 'idle' && currentStep >= 4 ? 'text-green-400 drop-shadow-[0_0_8px_rgba(74,222,128,0.5)]' : 'text-white drop-shadow-[0_0_8px_rgba(255,255,255,0.3)]') : 'text-white/40'}`}>
                    {step.label}
                  </span>
                  {currentStep === i && status === 'loading' && step.hint && (
                    <span className="text-[13px] text-[#4A90E2] drop-shadow-[0_0_5px_rgba(74,144,226,0.5)] animate-pulse">{step.hint}</span>
                  )}
                  {((currentStep > i) || (status === 'idle' && currentStep >= 4)) && (
                    <span className="text-[13px] text-green-400 font-medium">✓ Done</span>
                  )}
                </div>
              </div>
            ))}
          </div>


          {/* Transaction Links Display (Visible immediately once burn hash is present) */}
          {(burnTxHash || receiveTxHash) && (
            <div className="mt-4 flex flex-col gap-1.5 items-center text-xs text-dark-muted bg-dark-bg/50 p-3 rounded-xl border border-dark-border/50">
              {burnTxHash && (
                <div>
                  Burn Tx:{' '}
                  <a
                    href={fromChain?.explorer ? `${fromChain.explorer}/tx/${burnTxHash}` : `https://basescan.org/tx/${burnTxHash}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-blue-400 hover:underline font-medium"
                  >
                    {burnTxHash.slice(0, 10)}...{burnTxHash.slice(-8)}
                  </a>
                </div>
              )}
              {receiveTxHash && (
                <div>
                  Receive Tx:{' '}
                  <a
                    href={toChain?.explorer ? `${toChain.explorer}/tx/${receiveTxHash}` : `#`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-emerald-400 hover:underline font-medium"
                  >
                    {receiveTxHash.slice(0, 10)}...{receiveTxHash.slice(-8)}
                  </a>
                </div>
              )}
            </div>
          )}

          {/* Rescue Option: Paste previous Hash if user previously closed the window */}
          {!burnTxHash && status === 'idle' && currentStep === 0 && (
            <div className="mt-3 text-center">
              {!showRescueInput ? (
                <button
                  type="button"
                  onClick={() => setShowRescueInput(true)}
                  className="text-[11px] text-blue-400 hover:text-blue-300 underline transition-colors"
                >
                  Burned tokens before? Paste transaction hash to claim
                </button>
              ) : (
                <form onSubmit={handleRescueSubmit} className="mt-2 space-y-2 p-3 bg-white/[0.02] border border-white/5 rounded-2xl">
                  <input
                    type="text"
                    placeholder="Paste burn transaction hash (0x...)"
                    value={rescueHashInput}
                    onChange={(e) => setRescueHashInput(e.target.value)}
                    className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white placeholder-white/30 focus:outline-none focus:border-blue-400 font-mono"
                  />
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      className="flex-1 py-1.5 bg-[#4A90E2] hover:bg-[#357ABD] text-white text-xs font-semibold rounded-lg transition-all"
                    >
                      Rescue / Claim Tokens
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowRescueInput(false)}
                      className="px-3 py-1.5 bg-white/10 text-white/70 text-xs rounded-lg hover:bg-white/20"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {errorMsg && (
            <div className="mt-4 p-4 bg-red-900/30 border border-red-500/50 rounded-2xl text-xs text-red-300 text-center">
              <div className="flex items-center justify-center gap-2 font-medium mb-1">
                <span>⚠️</span>
                <span>{errorMsg}</span>
              </div>
              <div className="flex items-center justify-center gap-3 mt-3">
                <button 
                  onClick={() => { setErrorMsg(''); executeBridge(burnTxHash); }} 
                  className="px-4 py-1.5 bg-[#4A90E2] hover:bg-[#357ABD] text-white rounded-lg font-semibold transition-all shadow-[0_0_10px_rgba(74,144,226,0.4)]"
                >
                  {burnTxHash ? 'Resume Verification' : 'Try Again'}
                </button>
                <button 
                  onClick={handleClose} 
                  className="px-4 py-1.5 bg-white/10 hover:bg-white/20 text-white/80 hover:text-white rounded-lg font-semibold transition-all"
                >
                  Close
                </button>
              </div>
            </div>
          )}

          {currentStep === 4 && status === 'idle' && (
            <button onClick={handleClose} className="w-full mt-4 bg-[#4A90E2] hover:bg-[#357ABD] text-white py-3 rounded-xl font-bold transition-all shadow-[0_0_20px_rgba(74,144,226,0.4)]">
              Completed ✓
            </button>
          )}
        </motion.div>
      </motion.div>
    </AnimatePresence>,
    document.body
  );
}
