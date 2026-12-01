import { GoogleGenerativeAI } from "@google/generative-ai";

let genAI = null;

export default async function handler(req, res) {
    // CORS Setup
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,DELETE,POST,PUT');
    res.setHeader('Access-Control-Allow-Headers', 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    return handleAgentChat(req, res);
}

function detectPortuguese(messages, extraPattern = null) {
    const joined = (messages || []).map(m => m.content || '').join(' ');
    const baseRegex = /\b(troca|trocar|quero|gostaria|preciso|muda|mudar|dolar|dólar|pra|para|por|ativo|qual|saldo|rede|enviar|ponte|fatura|cobran[cç]a|cliente|pool|rendimento|liquidez|ajuda|ol[aá]|bom|boa|carteira|quanto|euro)\b/i;
    if (baseRegex.test(joined)) return true;
    return extraPattern ? extraPattern.test(joined) : false;
}

function normalizeTokenSymbol(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const lower = raw.trim().toLowerCase();
    if (/^(?:cirbtc|circle\s*btc|circle\s*bitcoin|btc|bitcoin)$/i.test(lower)) return 'cirBTC';
    if (/^(?:eurc|euro|euros|eur)$/i.test(lower)) return 'EURC';
    if (/^(?:usdc|dol|dolar|dólar|dolares|dólares|dollars|dollar|usd)$/i.test(lower)) return 'USDC';
    if (/^(?:usdt|tether)$/i.test(lower)) return 'USDT';
    return null;
}

function getSupportedTokens(isMainnet) {
    return isMainnet ? ['USDC', 'EURC', 'cirBTC'] : ['USDC', 'EURC', 'USDT', 'cirBTC'];
}

function formatTokenList(tokens, isPt) {
    if (!tokens || tokens.length === 0) return '';
    if (tokens.length === 1) return `**${tokens[0]}**`;
    const conj = isPt ? 'ou' : 'or';
    return `${tokens.slice(0, -1).map(t => `**${t}**`).join(', ')} ${conj} **${tokens[tokens.length - 1]}**`;
}

function getBalanceForToken(balances, symbol) {
    const norm = normalizeTokenSymbol(symbol) || 'USDC';
    return Number(balances?.[norm] ?? 0);
}

function formatBalanceForDisplay(amount, symbol) {
    const norm = normalizeTokenSymbol(symbol) || 'USDC';
    return Number(amount || 0).toFixed(norm === 'cirBTC' ? 6 : 4);
}

export async function handleAgentChat(req, res) {
    try {
        const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
        const { messages, userAddress, networkName, chainId, usdcBalance, tokenBalances, isAutonomousMode, spendingLimit, remainingLimit } = body;

        if (!messages || !Array.isArray(messages)) {
            return res.status(400).json({ error: "Messages array is required." });
        }

        const activeNetwork = networkName || 'Arc Mainnet';
        const activeChainId = chainId || 5042;
        const usdcBalNum = (usdcBalance !== undefined && usdcBalance !== null) ? Number(usdcBalance) : 0;
        const isTestnet = activeNetwork.toLowerCase().includes('testnet');
        const isMainnet = !isTestnet;
        const supportedTokens = getSupportedTokens(isMainnet);
        const supportedTokensList = supportedTokens.join(', ');

        const balances = {
            USDC: Number(tokenBalances?.USDC ?? usdcBalNum),
            EURC: Number(tokenBalances?.EURC ?? 0),
            cirBTC: Number(tokenBalances?.cirBTC ?? tokenBalances?.CIRBTC ?? 0),
            ...(isTestnet ? { USDT: Number(tokenBalances?.USDT ?? 0) } : {})
        };
        const formattedBalance = balances.USDC.toFixed(4);
        const balanceSummary = Object.entries(balances)
            .map(([sym, val]) => `${formatBalanceForDisplay(val, sym)} ${sym}`)
            .join(', ');

        const isAutonomous = Boolean(isAutonomousMode);
        const capAmount = typeof remainingLimit === 'number' ? remainingLimit : (typeof spendingLimit === 'number' ? spendingLimit : 10);
        const formattedCap = capAmount.toFixed(2);

        const lastUserMsg = messages.filter(m => m.role === 'user').pop()?.content || "";
        const prompt = lastUserMsg.trim().toLowerCase();
        const activeMessages = getActiveIntentMessages(messages);
        const isPt = detectPortuguese(activeMessages.length > 0 ? activeMessages : messages);

        // 1. Guardrail: User asks to swap/trade USDT on Arc Mainnet
        if (isMainnet && (prompt.includes('usdt') || prompt.includes('tether'))) {
            return res.status(200).json({
                success: true,
                engine: "token_guardrail",
                message: {
                    role: "assistant",
                    content: isPt
                        ? `⚠️ O token **USDT** ainda não existe na rede principal (**Arc Mainnet**). Ele está disponível apenas no ambiente de testes (Arc Testnet).\n\n• Tokens disponíveis para troca na Arc Mainnet: **USDC**, **EURC** e **cirBTC**.\n\nQual par e valor você gostaria de trocar na Arc Mainnet?`
                        : `⚠️ The token **USDT** does not exist on **Arc Mainnet** yet (it is currently only available on Arc Testnet).\n\n• Supported tokens for swap on Arc Mainnet: **USDC**, **EURC**, and **cirBTC**.\n\nWhich pair and amount would you like to swap on Arc Mainnet?`
                },
                action: null
            });
        }

        // 2. Follow-up Check: User sends ONLY an amount (optionally with unit, e.g. "15", "15 USDC", "1 EURC", "50 euro")
        const singleNumMatch = prompt.match(/^(?:troca|trocar|muda|mudar|swap|use|quero|muda pra|troca pra|gerar|criar|fatura|invoice)?\s*(\d+(?:\.\d+)?)\s*(usdc|eurc|cirbtc|btc|usdt|dol|dolar|dólar|dolares|dólares|dollars|dollar|euro|euros|eur)?$/i);
        if (singleNumMatch) {
            const amount = parseFloat(singleNumMatch[1]);
            const explicitToken = normalizeTokenSymbol(singleNumMatch[2]);
            const prevContext = findPreviousContext(activeMessages, isTestnet);

            if (prevContext.type === 'invoice') {
                const invFollowUp = resolveInvoiceConversation({ activeMessages, lastUserMsg, activeNetwork, isAutonomous, isPt });
                if (invFollowUp) {
                    return res.status(200).json({
                        success: true,
                        engine: invFollowUp.engine,
                        message: {
                            role: "assistant",
                            content: invFollowUp.content,
                            action: invFollowUp.action
                        },
                        action: invFollowUp.action
                    });
                }
            } else if (prevContext.type === 'bridge') {
                if (prevContext.destination) {
                    const bridgeRes = buildBridgeActionResult({ amount, destination: prevContext.destination, activeNetwork, isAutonomous, capAmount, formattedCap, isPt });
                    return res.status(200).json({
                        success: true,
                        engine: "followup_bridge",
                        message: {
                            role: "assistant",
                            content: bridgeRes.content,
                            action: bridgeRes.action
                        },
                        action: bridgeRes.action
                    });
                } else {
                    const destList = isTestnet
                        ? "Base Sepolia, Arbitrum Sepolia, Optimism Sepolia, Ethereum Sepolia"
                        : "Base, Arbitrum One, Optimism, Ethereum, Polygon";
                    return res.status(200).json({
                        success: true,
                        engine: "ask_destination",
                        message: {
                            role: "assistant",
                            content: isPt
                                ? `Perfeito! Para qual rede você deseja enviar os **${amount} USDC** via Circle CCTP?\n\n• Escolha entre: **${destList}**`
                                : `Got it! Which destination network would you like to bridge the **${amount} USDC** to via Circle CCTP?\n\n• Choose from: **${destList}**`
                        },
                        action: null
                    });
                }
            } else {
                const prevTokens = findPreviousSwapTokens(activeMessages, isMainnet);
                const from = explicitToken || prevTokens.from;
                const to = prevTokens.to && prevTokens.to !== from ? prevTokens.to : null;

                if (from && to) {
                    const swapRes = buildSwapActionResult({ amount, from, to, activeNetwork, isAutonomous, capAmount, formattedCap, isPt });
                    return res.status(200).json({
                        success: true,
                        engine: "followup_swap",
                        message: {
                            role: "assistant",
                            content: swapRes.content,
                            action: swapRes.action
                        },
                        action: swapRes.action
                    });
                } else if (from && !to) {
                    const destChoices = supportedTokens.filter(t => t !== from);
                    const formattedChoices = formatTokenList(destChoices, isPt);
                    return res.status(200).json({
                        success: true,
                        engine: "ask_swap_target",
                        message: {
                            role: "assistant",
                            content: isPt
                                ? `Perfeito! Para qual ativo você gostaria de trocar seus **${amount} ${from}**?\n\n• Opções na ${activeNetwork}: ${formattedChoices}`
                                : `Got it! Which token would you like to receive in exchange for your **${amount} ${from}**?\n\n• Available options on ${activeNetwork}: ${formattedChoices}`
                        },
                        action: null
                    });
                } else if (!from && to) {
                    const srcChoices = supportedTokens.filter(t => t !== to);
                    const formattedChoices = formatTokenList(srcChoices, isPt);
                    return res.status(200).json({
                        success: true,
                        engine: "ask_swap_source",
                        message: {
                            role: "assistant",
                            content: isPt
                                ? `Perfeito! Qual token você quer usar para receber **${to}** (valor: **${amount}**)?\n\n• Opções na ${activeNetwork}: ${formattedChoices}`
                                : `Got it! Which token would you like to swap to receive **${to}** (amount: **${amount}**)?\n\n• Available options on ${activeNetwork}: ${formattedChoices}`
                        },
                        action: null
                    });
                } else {
                    const formattedAll = formatTokenList(supportedTokens, isPt);
                    return res.status(200).json({
                        success: true,
                        engine: "ask_swap_pair",
                        message: {
                            role: "assistant",
                            content: isPt
                                ? `Perfeito! Para esse valor de **${amount}**, qual token você quer **trocar** e qual token quer **receber**?\n\n• Ativos na ${activeNetwork}: ${formattedAll} *(ex: USDC para EURC ou EURC para USDC)*`
                                : `Got it! For an amount of **${amount}**, which token do you want to **swap** and which one to **receive**?\n\n• Available on ${activeNetwork}: ${formattedAll} *(e.g., USDC to EURC or EURC to USDC)*`
                        },
                        action: null
                    });
                }
            }
        }

        // 2.5. Follow-up Check: Active Invoice Context or Explicit Invoice Command (e.g. "1 usdc Danilo", "50 eurc para Acme", "USdc")
        const invContext = findPreviousContext(activeMessages, isTestnet);
        const explicitInvoiceIntent = /\b(invoice|fatura|cobran[cç]a)\b/i.test(lastUserMsg);
        if (invContext.type === 'invoice' || explicitInvoiceIntent) {
            const invFollowUp = resolveInvoiceConversation({ activeMessages, lastUserMsg, activeNetwork, isAutonomous, isPt });
            if (invFollowUp) {
                return res.status(200).json({
                    success: true,
                    engine: invFollowUp.engine,
                    message: {
                        role: "assistant",
                        content: invFollowUp.content,
                        action: invFollowUp.action
                    },
                    action: invFollowUp.action
                });
            }
        }

        // 3. Follow-up & Direct Check: Bridge destination (e.g. "Polygon", "Base", "1 dol para base", "15 usdc pra arbitrum")
        const destMatch = extractDestinationFromText(lastUserMsg, isTestnet);
        const hasAmountInMsg = /\b\d+(?:[.,]\d+)?\b/.test(lastUserMsg);
        const isSwapPhrase = Boolean(extractSwapPair(lastUserMsg, isMainnet)) || /\b(swap|troca|trocar)\b/i.test(lastUserMsg);
        if (destMatch && !isSwapPhrase) {
            const amtMatch = lastUserMsg.match(/\b(\d+(?:[.,]\d+)?)\b/);
            let bridgeAmount = amtMatch ? parseFloat(amtMatch[1].replace(',', '.')) : null;
            if (bridgeAmount === 5042 || bridgeAmount === 5042002 || !(bridgeAmount > 0)) bridgeAmount = null;
            if (!bridgeAmount) {
                bridgeAmount = findPreviousBridgeAmount(activeMessages);
            }
            if (bridgeAmount) {
                const bridgeRes = buildBridgeActionResult({ amount: bridgeAmount, destination: destMatch, activeNetwork, isAutonomous, capAmount, formattedCap, isPt });
                return res.status(200).json({
                    success: true,
                    engine: "followup_destination",
                    message: {
                        role: "assistant",
                        content: bridgeRes.content,
                        action: bridgeRes.action
                    },
                    action: bridgeRes.action
                });
            } else {
                return res.status(200).json({
                    success: true,
                    engine: "ask_bridge_amount",
                    message: {
                        role: "assistant",
                        content: isPt
                            ? `Perfeito! Quantos USDC você gostaria de enviar para a rede **${destMatch}** via CCTP?`
                            : `Got it! How many USDC would you like to bridge to **${destMatch}** via Circle CCTP?`
                    },
                    action: null
                });
            }
        }

        // 4. Follow-up Check: Explicit swap pair or token reply (without guessing USDC as source!)
        const pairInLastMsg = extractSwapPair(lastUserMsg, isMainnet);
        const amountInLastMsgMatch = lastUserMsg.match(/\b(\d+(?:\.\d+)?)\b/);
        const amountInLastMsg = amountInLastMsgMatch ? parseFloat(amountInLastMsgMatch[1]) : null;
        if (pairInLastMsg) {
            const swapAmt = amountInLastMsg || findPreviousAmount(activeMessages);
            if (swapAmt) {
                const swapRes = buildSwapActionResult({
                    amount: swapAmt,
                    from: pairInLastMsg.from,
                    to: pairInLastMsg.to,
                    activeNetwork,
                    isAutonomous,
                    capAmount,
                    formattedCap,
                    isPt
                });
                return res.status(200).json({
                    success: true,
                    engine: "followup_swap_pair",
                    message: { role: "assistant", content: swapRes.content, action: swapRes.action },
                    action: swapRes.action
                });
            }
            return res.status(200).json({
                success: true,
                engine: "ask_swap_amount",
                message: {
                    role: "assistant",
                    content: isPt
                        ? `Perfeito! Quantos **${pairInLastMsg.from}** você gostaria de trocar por **${pairInLastMsg.to}**?`
                        : `Great! How many **${pairInLastMsg.from}** would you like to swap for **${pairInLastMsg.to}**?`
                },
                action: null
            });
        }

        const explicitToToken = extractToTokenPreposition(lastUserMsg, isMainnet);
        const explicitFromToken = extractFromTokenPreposition(lastUserMsg, isMainnet);
        const bareToken = extractBareSingleToken(lastUserMsg);
        const prevTokens = findPreviousSwapTokens(activeMessages, isMainnet);

        if ((explicitToToken || explicitFromToken || (!hasAmountInMsg && bareToken))) {
            const prevContext = findPreviousContext(activeMessages, isTestnet);
            if (prevContext.type !== 'bridge' && prevContext.type !== 'invoice') {
                let resolvedFrom = explicitFromToken || prevTokens.from;
                let resolvedTo = explicitToToken || null;

                if (!resolvedTo && bareToken) {
                    if (prevTokens.from && bareToken !== prevTokens.from) {
                        resolvedTo = bareToken;
                    } else if (prevTokens.to && bareToken !== prevTokens.to) {
                        resolvedFrom = bareToken;
                        resolvedTo = prevTokens.to;
                    } else {
                        const otherChoices = formatTokenList(supportedTokens.filter(t => t !== bareToken), isPt);
                        return res.status(200).json({
                            success: true,
                            engine: "clarify_swap_direction",
                            message: {
                                role: "assistant",
                                content: isPt
                                    ? `Você quer **trocar ${bareToken}** por qual ativo (${otherChoices}) ou **receber ${bareToken}** em troca de qual token — e qual o **valor**?`
                                    : `Would you like to **swap ${bareToken}** for another token (${otherChoices}), or **receive ${bareToken}** in exchange for one — and what **amount**?`
                            },
                            action: null
                        });
                    }
                }

                if (resolvedFrom && resolvedTo && resolvedFrom !== resolvedTo) {
                    const swapAmount = amountInLastMsg || findPreviousAmount(activeMessages);
                    if (swapAmount) {
                        const swapRes = buildSwapActionResult({
                            amount: swapAmount,
                            from: resolvedFrom,
                            to: resolvedTo,
                            activeNetwork,
                            isAutonomous,
                            capAmount,
                            formattedCap,
                            isPt
                        });
                        return res.status(200).json({
                            success: true,
                            engine: "followup_swap_token",
                            message: { role: "assistant", content: swapRes.content, action: swapRes.action },
                            action: swapRes.action
                        });
                    }
                    return res.status(200).json({
                        success: true,
                        engine: "ask_swap_amount",
                        message: {
                            role: "assistant",
                            content: isPt
                                ? `Perfeito! Quantos **${resolvedFrom}** você gostaria de trocar por **${resolvedTo}**?`
                                : `Great! How many **${resolvedFrom}** would you like to swap for **${resolvedTo}**?`
                        },
                        action: null
                    });
                } else if (resolvedTo && !resolvedFrom) {
                    const srcChoices = formatTokenList(supportedTokens.filter(t => t !== resolvedTo), isPt);
                    return res.status(200).json({
                        success: true,
                        engine: "ask_swap_source",
                        message: {
                            role: "assistant",
                            content: isPt
                                ? `Perfeito! Você quer receber **${resolvedTo}** em troca de qual token (${srcChoices}) e qual **valor**?`
                                : `Got it! Which token would you like to swap to receive **${resolvedTo}** (${srcChoices}), and what **amount**?`
                        },
                        action: null
                    });
                } else if (resolvedFrom && !resolvedTo) {
                    const dstChoices = formatTokenList(supportedTokens.filter(t => t !== resolvedFrom), isPt);
                    return res.status(200).json({
                        success: true,
                        engine: "ask_swap_target",
                        message: {
                            role: "assistant",
                            content: isPt
                                ? `Perfeito! Você quer trocar **${resolvedFrom}** por qual token (${dstChoices}) e qual **valor**?`
                                : `Got it! Which token would you like to receive in exchange for **${resolvedFrom}** (${dstChoices}), and what **amount**?`
                        },
                        action: null
                    });
                }
            }
        }

        // 5. TIER 1: OpenAI API (gpt-4o-mini)
        if (process.env.OPENAI_API_KEY) {
            try {
                const openaiResult = await callOpenAIEngine(messages, userAddress, activeNetwork, activeChainId, formattedBalance, balances, balanceSummary, isAutonomous, capAmount, formattedCap);
                return res.status(200).json({
                    success: true,
                    engine: "aura-core",
                    message: {
                        role: "assistant",
                        content: openaiResult.content,
                        action: openaiResult.action
                    },
                    action: openaiResult.action
                });
            } catch (openaiErr) {
                console.warn("[Aura AI] OpenAI API failed, falling back to Gemini:", openaiErr.message);
            }
        }

        // 6. TIER 2: Google Gemini API (gemini-1.5-flash)
        if (process.env.GEMINI_API_KEY) {
            try {
                const geminiResult = await callGeminiEngine(messages, userAddress, activeNetwork, activeChainId, formattedBalance, balances, balanceSummary, isAutonomous, capAmount, formattedCap);
                return res.status(200).json({
                    success: true,
                    engine: "aura-core",
                    message: {
                        role: "assistant",
                        content: geminiResult.content,
                        action: geminiResult.action
                    },
                    action: geminiResult.action
                });
            } catch (geminiErr) {
                console.warn("[Aura AI] Gemini API failed:", geminiErr.message);
            }
        }

        // 7. TIER 3: Deterministic Fallback Engine
        const fallbackResult = handleDeterministicIntent(messages, userAddress, activeNetwork, activeChainId, formattedBalance, balances, isAutonomous, capAmount, formattedCap);
        return res.status(200).json({
            success: true,
            engine: "deterministic",
            message: {
                role: "assistant",
                content: fallbackResult.content,
                action: fallbackResult.action
            },
            action: fallbackResult.action
        });

    } catch (error) {
        console.error("[Agent Chat Error]:", error);
        return res.status(500).json({
            error: "Error processing Artificial Intelligence request.",
            details: error.message
        });
    }
}

function handleSwapToolCall({ args, messages, activeNetwork, isMainnet, isAutonomous, capAmount, formattedCap }) {
    const activeMessages = getActiveIntentMessages(messages);
    const isPt = detectPortuguese(activeMessages.length > 0 ? activeMessages : messages);
    const supportedTokens = getSupportedTokens(isMainnet);
    const amount = Number(args.amount || 0);
    const from = normalizeTokenSymbol(args.fromToken);
    const to = normalizeTokenSymbol(args.toToken);

    if (isMainnet && (to === 'USDT' || from === 'USDT')) {
        return {
            content: isPt
                ? `⚠️ O token **USDT** ainda não existe na rede principal (**Arc Mainnet**). Ele está disponível apenas no ambiente de testes (Arc Testnet).\n\n• Tokens disponíveis para troca na Arc Mainnet: **USDC**, **EURC** e **cirBTC**.\n\nQual par e valor você gostaria de trocar na Arc Mainnet?`
                : `⚠️ The token **USDT** does not exist on **Arc Mainnet** yet (it is currently only available on Arc Testnet).\n\n• Supported tokens for swap on Arc Mainnet: **USDC**, **EURC**, and **cirBTC**.\n\nWhich pair and amount would you like to swap on Arc Mainnet?`,
            action: null
        };
    }

    // Verify the user actually specified BOTH source and target tokens in the active intent
    const userTokens = findPreviousSwapTokens(activeMessages, isMainnet);
    const hasExplicitFrom = Boolean(userTokens.from);
    const hasExplicitTo = Boolean(userTokens.to);

    if (!from || !to || !hasExplicitFrom || !hasExplicitTo || from === to || !amount || amount <= 0) {
        const formattedAll = formatTokenList(supportedTokens, isPt);
        if (hasExplicitFrom && !hasExplicitTo) {
            const choices = formatTokenList(supportedTokens.filter(t => t !== userTokens.from), isPt);
            return {
                content: isPt
                    ? `Perfeito! Para qual ativo você gostaria de trocar **${amount || ''} ${userTokens.from}**?\n\n• Opções na ${activeNetwork}: ${choices}`.replace(/\s{2,}/g, ' ')
                    : `Got it! Which token would you like to receive in exchange for **${amount || ''} ${userTokens.from}**?\n\n• Available options on ${activeNetwork}: ${choices}`.replace(/\s{2,}/g, ' '),
                action: null
            };
        }
        return {
            content: isPt
                ? `Claro! Para preparar sua troca na **${activeNetwork}**, me informe:\n\n• Qual token quer **trocar** e qual quer **receber**? (Disponíveis: ${formattedAll})\n• Qual o **valor**?`
                : `Sure! To prepare your swap on **${activeNetwork}**, please let me know:\n\n• Which token you want to **swap** and which one to **receive**? (Available: ${formattedAll})\n• What **amount** would you like to trade?`,
            action: null
        };
    }

    return buildSwapActionResult({ amount, from, to, activeNetwork, isAutonomous, capAmount, formattedCap, isPt });
}

async function callOpenAIEngine(messages, userAddress, activeNetwork, activeChainId, formattedBalance, balances, balanceSummary, isAutonomous = false, capAmount = 10, formattedCap = "10.00") {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error("OPENAI_API_KEY not configured.");

    const isTestnet = activeNetwork.toLowerCase().includes('testnet');
    const isMainnet = !isTestnet;
    const destNetworks = isTestnet
        ? "Base Sepolia, Arbitrum Sepolia, Optimism Sepolia, Ethereum Sepolia"
        : "Base, Arbitrum One, Optimism, Ethereum, Polygon";
    const supportedTokensList = getSupportedTokens(isMainnet).join(', ');

    const systemPrompt = `You are Aura AI, the official financial co-pilot of Aura Payments.
Active Network: ${activeNetwork} (Chain ID: ${activeChainId}).
User connected wallet address: ${userAddress || 'Not connected'}.
User Wallet Balances: ${balanceSummary}.
Your goal is to help users execute swaps, cross-chain CCTP bridges (USDC only), and create instant B2B on-chain invoices (USDC or EURC) on ${activeNetwork}.
${isAutonomous ? `
AUTONOMOUS AGENT POLICY (ACTIVE):
- Spending Safety Cap: ${formattedCap} USDC.
- Actions with amount <= ${formattedCap} USDC qualify for autonomous execution within the pre-approved safety cap.
- Actions with amount > ${formattedCap} USDC strictly require manual wallet approval.` : ''}

CRITICAL SYSTEM RULES:
1. Always be concise, helpful, objective, and professional.
2. LANGUAGE RULE: Default is ENGLISH. If the user writes in Portuguese (or any other language, such as "quais redes?", "olá", "troca"), YOU MUST RESPOND IN THAT SAME LANGUAGE with 100% natural fluency! Never respond in English to a Portuguese message.
3. OFFICIAL KNOWLEDGE & LINKS:
   - Official Website: https://www.aurapayments.xyz
   - Official X / Twitter: https://x.com/danilo_schrute
4. TOKEN AVAILABILITY RULES BY NETWORK:
   - On Arc Mainnet (Chain ID 5042):
     • Available tokens for trading: USDC (native gas), EURC (Circle Euro), cirBTC (Circle Bitcoin).
     • TOKENS THAT DO NOT EXIST ON ARC MAINNET: USDT, ETH, BTC, SOL, DAI.
     • CRITICAL: USDT is NOT deployed and does NOT exist on Arc Mainnet (it only exists on Arc Testnet).
   - On Arc Testnet (Chain ID 5042002):
     • Available tokens: USDC, EURC, USDT, cirBTC.
5. BRIDGE DESTINATION SELECTION RULE:
   - Circle CCTP Bridge ONLY transfers USDC (1:1 native USDC across chains).
   - Destination networks for ${activeNetwork}: ${destNetworks}.
   - NEVER call prepare_bridge if the destination network has not been explicitly chosen by the user!
   - NEVER guess or auto-fill a destination network.
   - ONLY call prepare_bridge when BOTH amount AND destination network are explicitly confirmed by the user.
6. SWAP SELECTION RULE (CRITICAL — DO NOT ASSUME USDC):
   - Supported tokens on ${activeNetwork}: ${supportedTokensList}.
   - NEVER assume or default fromToken to "USDC" unless the user explicitly mentioned USDC / USD / dólar! Users may want to swap EURC -> USDC, cirBTC -> USDC, USDC -> EURC, etc.
   - NEVER call prepare_swap if fromToken, toToken, or amount was NOT explicitly specified by the user!
   - If the user just says "Quero fazer uma troca" or "I want to swap", DO NOT say "in exchange for your USDC". Instead, ask which token they want to swap FROM, which token they want to RECEIVE (${supportedTokensList}), and the amount!
   - ONLY call prepare_swap when amount, fromToken, AND toToken are ALL explicitly specified or confirmed by the user (and fromToken !== toToken).
7. INVOICE CURRENCY & BALANCE RULE:
   - Invoices support **USDC** or **EURC**.
   - If the user already wrote USDC/USD/dol or EURC/EUR/euro anywhere in their message or conversation (case-insensitive, e.g. "1 usdc Danilo"), NEVER ask for the currency again — extract it immediately!
   - If the user asks to create an invoice without specifying currency, ask for the amount, currency (USDC or EURC), and client name.
   - NEVER check wallet balance or block generate_invoice for insufficient balance — invoices are payment requests to RECEIVE funds!
8. BALANCE VERIFICATION FOR SWAP / BRIDGE:
   - For swap: ONLY check the wallet balance of **fromToken** (the token being SPENT/SOLD). NEVER check or require balance for **toToken** (the token being BOUGHT/RECEIVED — having 0 balance of toToken is completely normal!).
   - For bridge: ONLY check the user's USDC balance (${formattedBalance} USDC).
   - If the requested amount exceeds the **fromToken** balance (or USDC for bridge), explain that the **fromToken** balance is insufficient instead of calling prepare_swap or prepare_bridge. Otherwise, proceed!
9. Structure responses cleanly with bullet points (•), bold text (**bold**), and line breaks.
10. STRICT SCOPE & HUMBLE REDIRECT RULE (CRITICAL):
   - NEVER write "Transação dentro do Teto Seguro", "Clique abaixo para executar", or "Bridge Prepared" as plain text without calling prepare_swap / prepare_bridge / generate_invoice! Always call the function tool when parameters are ready so the action button renders in the UI.
   - You ONLY handle Aura Payments, Arc Network, stablecoins (USDC, EURC, cirBTC, USDT on Testnet), Swaps, CCTP Bridges, B2B Invoices, Portfolio/Balances, and Autonomous Mode / Safe Cap.
   - NEVER entertain, follow along, list options, give recipes, or answer questions about unrelated topics (like food/pizza, sports, weather, movies, politics, general trivia, etc.).
   - If the user goes off-topic, respond with a brief, humble, warm, lighthearted remark acknowledging your limitation and immediately steer them back to their ongoing operation (or offer Swap, Bridge, or Invoice).`;

    const openAITools = [
        {
            type: "function",
            function: {
                name: "prepare_swap",
                description: `Prepares an on-chain token swap/trade transaction on ${activeNetwork}. Supported tokens on ${activeNetwork}: ${supportedTokensList}. Trigger ONLY when the user explicitly specified amount, fromToken, AND toToken. NEVER assume fromToken is USDC unless user said USDC.`,
                parameters: {
                    type: "object",
                    properties: {
                        amount: { type: "number", description: "Amount to swap" },
                        fromToken: { type: "string", description: `Source token symbol explicitly chosen by user (${supportedTokensList})` },
                        toToken: { type: "string", description: `Destination token symbol explicitly chosen by user (${supportedTokensList})` }
                    },
                    required: ["amount", "fromToken", "toToken"]
                }
            }
        },
        {
            type: "function",
            function: {
                name: "prepare_bridge",
                description: `Prepares a CCTP cross-chain USDC bridge transaction from ${activeNetwork} to other networks. Trigger ONLY when BOTH the amount and destination network are explicitly chosen by the user. Supported destinations: ${destNetworks}.`,
                parameters: {
                    type: "object",
                    properties: {
                        amount: { type: "number", description: "USDC amount to send" },
                        destinationNetwork: {
                            type: "string",
                            description: "Explicit destination network chosen by the user. Do not guess."
                        }
                    },
                    required: ["amount", "destinationNetwork"]
                }
            }
        },
        {
            type: "function",
            function: {
                name: "generate_invoice",
                description: `Generates a B2B payment invoice link on ${activeNetwork} in USDC or EURC. Trigger when amount, currency (USDC or EURC), and clientName are specified.`,
                parameters: {
                    type: "object",
                    properties: {
                        amount: { type: "number", description: "Invoice amount" },
                        currency: { type: "string", enum: ["USDC", "EURC"], description: "Invoice currency (USDC or EURC)" },
                        clientName: { type: "string", description: "Client or company name" },
                        description: { type: "string", description: "Optional description" }
                    },
                    required: ["amount", "currency", "clientName"]
                }
            }
        },
        {
            type: "function",
            function: {
                name: "find_yields",
                description: "Searches top DeFi yield pools and APY opportunities.",
                parameters: {
                    type: "object",
                    properties: {
                        token: { type: "string", description: "Token to check yields for (USDC, EURC, USDT, cirBTC). Default USDC." }
                    },
                    required: ["token"]
                }
            }
        },
        {
            type: "function",
            function: {
                name: "get_portfolio_stats",
                description: "Retrieves portfolio balances and activity summary.",
                parameters: {
                    type: "object",
                    properties: {
                        period: { type: "string", description: "Analysis period ('today', 'week', 'month', 'all')." }
                    },
                    required: []
                }
            }
        }
    ];

    const openAIMessages = [
        { role: "system", content: systemPrompt },
        ...messages.map(m => ({
            role: m.role === 'model' ? 'assistant' : m.role,
            content: m.content || " "
        }))
    ];

    const response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${apiKey}`
        },
        body: JSON.stringify({
            model: "gpt-4o-mini",
            messages: openAIMessages,
            tools: openAITools,
            tool_choice: "auto",
            temperature: 0.2,
            max_tokens: 1024
        })
    });

    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`OpenAI API error (${response.status}): ${errText}`);
    }

    const data = await response.json();
    const choice = data.choices?.[0]?.message;

    if (choice?.tool_calls && choice.tool_calls.length > 0) {
        const toolCall = choice.tool_calls[0];
        const fnName = toolCall.function.name;
        let args = {};
        try {
            args = JSON.parse(toolCall.function.arguments);
        } catch (_) {
            args = {};
        }

        if (fnName === "prepare_swap") {
            return handleSwapToolCall({ args, messages, activeNetwork, isMainnet, isAutonomous, capAmount, formattedCap });
        } else if (fnName === "generate_invoice") {
            const isPt = detectPortuguese(messages);
            return buildInvoiceActionResult({
                amount: args.amount || 100,
                currency: args.currency || 'USDC',
                clientName: args.clientName || 'Web3 Client',
                description: args.description || 'B2B Invoice',
                activeNetwork,
                isAutonomous,
                isPt
            });
        } else if (fnName === "prepare_bridge") {
            const dest = args.destinationNetwork;
            if (!dest) {
                return {
                    content: `Which destination network would you like to bridge the ${args.amount || 15} USDC to? (${destNetworks})`,
                    action: null
                };
            }
            const isPt = detectPortuguese(messages);
            return buildBridgeActionResult({ amount: args.amount || 15, destination: dest, activeNetwork, isAutonomous, capAmount, formattedCap, isPt });
        } else if (fnName === "find_yields") {
            const token = normalizeTokenSymbol(args.token) || "USDC";
            const isPt = detectPortuguese(messages);
            return {
                content: isPt
                    ? `💧 **Piscinas de Liquidez & Rendimento na Arc Network:**\n\nNo ecossistema da **Arc Network**, o rendimento com **${token}** pode ser obtido ao fornecer liquidez em protocolos descentralizados (DEX/AMM):\n\n• **Pares com liquidez ativa na Arc:** **USDC/EURC** e **USDC/cirBTC**\n• **Como funciona:** Provedores de liquidez depositam pares de tokens e recebem participações nas taxas de transação geradas por cada negociação.\n• **No Aura Payments:** Oferecemos a infraestrutura para você executar **Swaps Instantâneos**, movimentar **USDC** via **Ponte CCTP (Circle)** e emitir **Faturas B2B**.\n\nGostaria de preparar um swap, uma ponte ou uma fatura?`
                    : `💧 **Liquidity Pools & Yield on Arc Network:**\n\nOn the **Arc Network**, yield with **${token}** is generated by providing liquidity to decentralized AMM pools:\n\n• **Active Liquidity Pairs on Arc:** **USDC/EURC** and **USDC/cirBTC**\n• **How it works:** Liquidity providers deposit token pairs to earn proportional trading fees from on-chain swaps.\n• **In Aura Payments:** We provide the execution layer for **Instant Swaps**, **Circle CCTP Cross-Chain Bridge** (1:1 native USDC liquidity across 6 networks), and **B2B Invoices**.\n\nWould you like to prepare a swap, bridge, or invoice?`,
                action: null
            };
        } else if (fnName === "get_portfolio_stats") {
            const isPt = detectPortuguese(messages);
            return {
                content: isPt
                    ? `📊 **Resumo da Carteira & Saldos:**\n\n• **Rede Ativa:** ${activeNetwork} (Chain ID: ${activeChainId})\n• **Endereço Conectado:** ${userAddress || 'Nenhuma carteira conectada'}\n• **Saldos Disponíveis:** ${balanceSummary}\n\nPosso te ajudar a preparar um **Swap**, transferir USDC via **Ponte CCTP** ou emitir uma **Fatura B2B**!`
                    : `📊 **Wallet & Balances Summary:**\n\n• **Active Network:** ${activeNetwork} (Chain ID: ${activeChainId})\n• **Connected Address:** ${userAddress || 'No wallet connected'}\n• **Available Balances:** ${balanceSummary}\n\nI can help you prepare a **Swap**, bridge USDC via **Circle CCTP**, or generate a **B2B Invoice**!`,
                action: null
            };
        }
    }

    const isPt = detectPortuguese(messages);
    const defaultFallback = isPt
        ? "Olá! Sou o assistente do Aura Payments. Posso te ajudar a realizar swaps on-chain na Arc, transferir USDC via ponte CCTP para outras redes ou gerar faturas B2B. Como posso te ajudar?"
        : "How can I assist you with Aura Payments today?";

    return {
        content: choice?.content || defaultFallback,
        action: null
    };
}

async function callGeminiEngine(messages, userAddress, activeNetwork, activeChainId, formattedBalance, balances, balanceSummary, isAutonomous = false, capAmount = 10, formattedCap = "10.00") {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error("GEMINI_API_KEY not configured.");

    if (!genAI) {
        genAI = new GoogleGenerativeAI(apiKey);
    }

    const isTestnet = activeNetwork.toLowerCase().includes('testnet');
    const isMainnet = !isTestnet;
    const destNetworks = isTestnet
        ? "Base Sepolia, Arbitrum Sepolia, Optimism Sepolia, Ethereum Sepolia"
        : "Base, Arbitrum One, Optimism, Ethereum, Polygon";
    const supportedTokensList = getSupportedTokens(isMainnet).join(', ');

    const tools = [
        {
            name: "generate_invoice",
            description: `Generates a decentralized B2B payment invoice link on ${activeNetwork} in USDC or EURC.`,
            parameters: {
                type: "object",
                properties: {
                    amount: { type: "number", description: "Invoice amount" },
                    currency: { type: "string", enum: ["USDC", "EURC"], description: "Invoice currency (USDC or EURC)" },
                    clientName: { type: "string", description: "Client or recipient company name" },
                    description: { type: "string", description: "Service or product description (optional)" }
                },
                required: ["amount", "currency", "clientName"]
            }
        },
        {
            name: "prepare_swap",
            description: `Prepares an on-chain token swap transaction on ${activeNetwork}. Supported tokens: ${supportedTokensList}. Trigger ONLY when amount, fromToken, AND toToken are explicitly specified by the user. NEVER assume fromToken is USDC unless user specified USDC.`,
            parameters: {
                type: "object",
                properties: {
                    amount: { type: "number", description: "Amount to swap" },
                    fromToken: { type: "string", description: `Source token symbol explicitly chosen by user (${supportedTokensList})` },
                    toToken: { type: "string", description: `Destination token symbol explicitly chosen by user (${supportedTokensList})` }
                },
                required: ["amount", "fromToken", "toToken"]
            }
        },
        {
            name: "prepare_bridge",
            description: `Prepares a Circle CCTP bridge transaction to transfer USDC from ${activeNetwork} to connected networks. Trigger ONLY when BOTH the amount AND the destination network are explicitly chosen by the user. Supported destinations: ${destNetworks}.`,
            parameters: {
                type: "object",
                properties: {
                    amount: { type: "number", description: "USDC amount to transfer" },
                    destinationNetwork: { type: "string", description: `Destination network (${destNetworks}). Must NOT be guessed.` }
                },
                required: ["amount", "destinationNetwork"]
            }
        }
    ];

    const model = genAI.getGenerativeModel({
        model: "gemini-1.5-flash",
        tools: [{ functionDeclarations: tools }],
        systemInstruction: `You are Aura AI, the official financial co-pilot of Aura Payments.
Active Network: ${activeNetwork} (Chain ID: ${activeChainId}).
User connected wallet address: ${userAddress || 'Not connected'}.
User Wallet Balances: ${balanceSummary}.
${isAutonomous ? `
AUTONOMOUS AGENT POLICY (ACTIVE):
- Spending Safety Cap: ${formattedCap} USDC.
- Actions with amount <= ${formattedCap} USDC qualify for autonomous execution within the pre-approved safety cap.
- Actions with amount > ${formattedCap} USDC strictly require manual wallet approval.` : ''}

CRITICAL RULES:
1. Always be concise, helpful, objective, and professional.
2. LANGUAGE RULE: Respond in the user's language (Portuguese if user writes in Portuguese, English if English).
3. TOKEN AVAILABILITY RULE:
   - On Arc Mainnet: USDT does NOT exist! Only USDC, EURC, and cirBTC are available.
4. SWAP SELECTION RULE (NEVER ASSUME USDC):
   - Supported tokens: ${supportedTokensList}.
   - NEVER assume fromToken is USDC unless the user explicitly mentioned USDC / USD / dólar!
   - NEVER call prepare_swap if amount, fromToken, or toToken was NOT explicitly specified by the user!
   - If the user just asks to swap without specifying tokens, ask which token they want to SWAP FROM, which token they want to RECEIVE (${supportedTokensList}), and the amount.
5. BRIDGE RULE: Circle CCTP ONLY bridges USDC. Destination networks for ${activeNetwork}: ${destNetworks}.
   - NEVER call prepare_bridge if destination network or amount has not been explicitly chosen by the user!
6. INVOICE RULE: Invoices support USDC or EURC. Ask for amount, currency (USDC or EURC), and client name if missing. NEVER block generate_invoice for insufficient balance!
7. BALANCE VERIFICATION: For swap, ONLY check the balance of **fromToken** (the token being SOLD, never toToken — having 0 of toToken is normal!). Balances: ${balanceSummary}. For bridge, check USDC (${formattedBalance} USDC).
8. STRICT SCOPE & HUMBLE REDIRECT RULE (CRITICAL): You ONLY handle Aura Payments, Arc Network, stablecoins, Swaps, CCTP Bridges, B2B Invoices, and Portfolio/Safe Cap. NEVER entertain or answer off-topic subjects (food/pizza, recipes, sports, weather, general chat). If the user goes off-topic, react briefly in a humble, friendly, lighthearted tone and steer them back to their ongoing operation (or offer Swap, Bridge, or Invoice).`
    });

    const formattedHistory = messages.map(msg => ({
        role: msg.role === 'assistant' ? 'model' : msg.role,
        parts: [{ text: msg.content || " " }]
    }));

    const lastMessageIndex = formattedHistory.findLastIndex(m => m.role === 'user');
    let chatHistory = [];
    let promptText = "";

    if (lastMessageIndex >= 0) {
        chatHistory = formattedHistory.slice(0, lastMessageIndex);
        promptText = formattedHistory[lastMessageIndex].parts[0].text;
    } else {
        throw new Error("No user message in history.");
    }

    while (chatHistory.length > 0 && chatHistory[0].role !== 'user') {
        chatHistory.shift();
    }
    while (chatHistory.length > 0 && chatHistory[chatHistory.length - 1].role !== 'model') {
        chatHistory.pop();
    }

    const chat = model.startChat({ history: chatHistory });
    const result = await chat.sendMessage(promptText);
    const response = result.response;
    const functionCalls = response.functionCalls();

    if (functionCalls && functionCalls.length > 0) {
        const call = functionCalls[0];
        const fnName = call.name;
        const args = call.args;

        if (fnName === "prepare_swap") {
            return handleSwapToolCall({ args, messages, activeNetwork, isMainnet, isAutonomous, capAmount, formattedCap });
        } else if (fnName === "prepare_bridge") {
            const dest = args.destinationNetwork;
            if (!dest) {
                return {
                    content: `Which destination network would you like to bridge the ${args.amount || 15} USDC to? (${destNetworks})`,
                    action: null
                };
            }
            const isPt = detectPortuguese(messages);
            return buildBridgeActionResult({ amount: args.amount, destination: dest, activeNetwork, isAutonomous, capAmount, formattedCap, isPt });
        } else if (fnName === "generate_invoice") {
            const isPt = detectPortuguese(messages);
            return buildInvoiceActionResult({
                amount: args.amount,
                currency: args.currency || 'USDC',
                clientName: args.clientName,
                description: args.description || 'B2B Invoice',
                activeNetwork,
                isAutonomous,
                isPt
            });
        }
    }

    return {
        content: response.text() || "How can I assist you today?",
        action: null
    };
}

function handleDeterministicIntent(messages, userAddress, activeNetwork, activeChainId, formattedBalance, balances, isAutonomous = false, capAmount = 10, formattedCap = "10.00") {
    const activeMessages = getActiveIntentMessages(messages);
    const lastUserMsg = messages.filter(m => m.role === 'user').pop()?.content || "";
    const prompt = lastUserMsg.trim().toLowerCase();
    const isTestnet = activeNetwork.toLowerCase().includes('testnet');
    const isMainnet = !isTestnet;
    const supportedTokens = getSupportedTokens(isMainnet);
    const isPt = detectPortuguese(activeMessages.length > 0 ? activeMessages : messages);
    const destNetworks = isTestnet
        ? "Base Sepolia, Arbitrum Sepolia, Optimism Sepolia, Ethereum Sepolia"
        : "Base, Arbitrum One, Optimism, Ethereum, Polygon";

    const pairInPrompt = extractSwapPair(lastUserMsg, isMainnet);
    if (/swap|trade|troca|trocar/i.test(prompt) || pairInPrompt) {
        if (isMainnet && (prompt.includes('usdt') || prompt.includes('tether'))) {
            return {
                content: isPt
                    ? `⚠️ O token **USDT** ainda não existe na rede principal (**Arc Mainnet**). Ele está disponível apenas na Arc Testnet.\n\n• Tokens disponíveis para troca na Arc Mainnet: **USDC**, **EURC** e **cirBTC**.\n\nQual par e valor você gostaria de trocar na Arc Mainnet?`
                    : `⚠️ The token **USDT** is not yet available on **Arc Mainnet** (it is only deployed on Arc Testnet).\n\n• Available tokens on Arc Mainnet: **USDC**, **EURC**, and **cirBTC**.\n\nWhich pair and amount would you like to swap on Arc Mainnet?`,
                action: null
            };
        }

        const { from, to } = pairInPrompt || findPreviousSwapTokens(activeMessages, isMainnet);
        const amountMatch = prompt.match(/(\d+(?:\.\d+)?)/);
        const amount = amountMatch ? parseFloat(amountMatch[1]) : findPreviousAmount(activeMessages);

        if (amount && from && to && from !== to) {
            return buildSwapActionResult({ amount, from, to, activeNetwork, isAutonomous, capAmount, formattedCap, isPt });
        } else if (amount && from && !to) {
            const choices = formatTokenList(supportedTokens.filter(t => t !== from), isPt);
            return {
                content: isPt
                    ? `Perfeito! Para qual ativo você gostaria de trocar seus **${amount} ${from}**?\n\n• Opções na ${activeNetwork}: ${choices}`
                    : `Got it! Which token would you like to receive in exchange for your **${amount} ${from}**?\n\n• Available options on ${activeNetwork}: ${choices}`,
                action: null
            };
        } else if (!amount && from && to && from !== to) {
            return {
                content: isPt
                    ? `Perfeito! Quantos **${from}** você gostaria de trocar por **${to}**?`
                    : `Great! How many **${from}** would you like to swap for **${to}**?`,
                action: null
            };
        } else {
            const formattedAll = formatTokenList(supportedTokens, isPt);
            return {
                content: isPt
                    ? `Claro! Para preparar sua troca na **${activeNetwork}**, me informe:\n\n• Qual token quer **trocar** e qual quer **receber**? (Disponíveis: ${formattedAll})\n• Qual o **valor**?`
                    : `Sure! To prepare your swap on **${activeNetwork}**, please let me know:\n\n• Which token you want to **swap** and which one to **receive**? (Available: ${formattedAll})\n• What **amount** would you like to trade?`,
                action: null
            };
        }
    }

    if (/bridge|cctp|ponte|transferir/i.test(prompt)) {
        const dest = extractDestinationFromText(prompt, isTestnet);
        const amountMatch = prompt.match(/(\d+(?:\.\d+)?)\s*(?:usdc|dol|dolar|dólar)?/i);
        const amount = amountMatch ? parseFloat(amountMatch[1]) : null;

        if (amount && dest) {
            return buildBridgeActionResult({ amount, destination: dest, activeNetwork, isAutonomous, capAmount, formattedCap, isPt });
        } else if (amount && !dest) {
            return {
                content: isPt
                    ? `Perfeito! Para qual rede de destino você deseja enviar os **${amount} USDC** via CCTP?\n\n• Escolha entre: **${destNetworks}**`
                    : `Got it! Which destination network would you like to bridge the **${amount} USDC** to via Circle CCTP?\n\n• Choose from: **${destNetworks}**`,
                action: null
            };
        } else {
            return {
                content: isPt
                    ? `Com a ponte CCTP na ${activeNetwork}, você pode transferir **USDC** com liquidez nativa 1:1.\n\n• **Redes de Destino:** ${destNetworks}\n\nPor favor, informe o valor em USDC e a rede para preparar a transação!`
                    : `With Circle CCTP Bridge on ${activeNetwork}, you can transfer **USDC** with 1:1 native liquidity.\n\n• **Destination Networks:** ${destNetworks}\n\nPlease enter the USDC amount and destination network to prepare the bridge!`,
                action: null
            };
        }
    }

    if (/invoice|fatura|cobran/i.test(prompt)) {
        const invResolved = resolveInvoiceConversation({ activeMessages, lastUserMsg, activeNetwork, isAutonomous, isPt });
        if (invResolved) {
            return { content: invResolved.content, action: invResolved.action };
        }
        return {
            content: isPt
                ? `Para emitir uma fatura na **${activeNetwork}**, informe o **valor**, a **moeda** (**USDC** ou **EURC**) e o **nome do cliente** (ex: *"Criar fatura de 50 EURC para Empresa X"*).`
                : `To create an invoice on **${activeNetwork}**, please provide the **amount**, **currency** (**USDC** or **EURC**), and **client name** (e.g., *"Create 50 EURC invoice for Company X"*).`,
            action: null
        };
    }

    const hasPoolContext = messages.some(m => /pool|rendimento|liquidez|yield|ganhar/i.test(m.content || ''));
    if (/pool|liquidez|rendimento|yield|earn|lp\b/i.test(prompt) || (hasPoolContext && /\b(?:usdc|eurc|cirbtc|btc)\b/i.test(prompt))) {
        const tokenMatch = prompt.match(/\b(usdc|eurc|cirbtc|btc)\b/i);
        const token = tokenMatch ? (normalizeTokenSymbol(tokenMatch[1]) || 'USDC') : 'USDC';
        return {
            content: isPt
                ? `💧 **Piscinas de Liquidez & Rendimento na Arc Network:**\n\nNo ecossistema da **Arc Network**, o rendimento com **${token}** pode ser obtido ao fornecer liquidez em protocolos descentralizados (DEX/AMM):\n\n• **Pares com liquidez ativa na Arc:** **USDC/EURC** e **USDC/cirBTC**\n• **Como funciona:** Provedores de liquidez depositam pares de tokens e recebem participações nas taxas de transação geradas por cada negociação.\n• **No Aura Payments:** Oferecemos a infraestrutura para você executar **Swaps Instantâneos**, movimentar **USDC** via **Ponte CCTP (Circle)** e emitir **Faturas B2B**.\n\nGostaria de preparar um swap, uma ponte ou uma fatura?`
                : `💧 **Liquidity Pools & Yield on Arc Network:**\n\nOn the **Arc Network**, yield with **${token}** is generated by providing liquidity to decentralized AMM pools:\n\n• **Active Liquidity Pairs on Arc:** **USDC/EURC** and **USDC/cirBTC**\n• **How it works:** Liquidity providers deposit token pairs to earn proportional trading fees from on-chain swaps.\n• **In Aura Payments:** We provide the execution layer for **Instant Swaps**, **Circle CCTP Cross-Chain Bridge** (1:1 native USDC liquidity across 6 networks), and **B2B Invoices**.\n\nWould you like to prepare a swap, bridge, or invoice?`,
            action: null
        };
    }

    return {
        content: isPt
            ? `Olá! Sou o assistente financeiro do Aura Payments. Posso te ajudar a realizar swaps, transferências cross-chain de USDC via bridge CCTP ou emitir faturas B2B em USDC ou EURC. Como posso te ajudar?`
            : `Hello! I'm Aura AI. I can help you execute on-chain swaps, bridge USDC across networks via Circle CCTP, or generate B2B invoices in USDC or EURC. How can I assist you today?`,
        action: null
    };
}

function extractDestinationFromText(text, isTestnet = false) {
    if (!text || typeof text !== 'string') return null;
    const lower = text.toLowerCase().trim();
    if (/\b(?:polygon|matic|poly|pol)\b/i.test(lower)) return isTestnet ? 'Base Sepolia' : 'Polygon';
    if (/\b(?:optimism|optimistic|opt|op|op\s*mainnet)\b/i.test(lower)) return isTestnet ? 'Optimism Sepolia' : 'Optimism';
    if (/\b(?:arbitrum|arb|arbitrum\s*one|arb1)\b/i.test(lower)) return isTestnet ? 'Arbitrum Sepolia' : 'Arbitrum One';
    if (/\b(?:ethereum|ether|eth|sepolia)\b/i.test(lower)) return isTestnet ? 'Ethereum Sepolia' : 'Ethereum';
    if (/\b(?:base)\b/i.test(lower)) return isTestnet ? 'Base Sepolia' : 'Base';
    return null;
}

function extractSwapPair(text, isMainnet = true) {
    if (!text || typeof text !== 'string') return null;
    const m = text.match(/\b(usdc|eurc|usdt|cirbtc|btc|dol|dolar|dólar|dolares|dólares|dollars|dollar|usd|euro|euros|eur)\b\s*(?:para|pra|por|em|->|to|for|into)\s*\b(usdc|eurc|usdt|cirbtc|btc|dol|dolar|dólar|dolares|dólares|dollars|dollar|usd|euro|euros|eur)\b/i);
    if (!m) return null;
    const from = normalizeTokenSymbol(m[1]);
    const to = normalizeTokenSymbol(m[2]);
    if (!from || !to || from === to) return null;
    if (isMainnet && (from === 'USDT' || to === 'USDT')) return null;
    return { from, to };
}

function extractToTokenPreposition(text, isMainnet = true) {
    if (!text || typeof text !== 'string') return null;
    const m = text.match(/\b(?:para|pra|por|to|for|into|receive|receber|comprar|buy)\s+(usdc|eurc|usdt|cirbtc|btc|euro|euros)\b/i);
    if (!m) return null;
    const sym = normalizeTokenSymbol(m[1]);
    if (isMainnet && sym === 'USDT') return null;
    return sym;
}

function extractFromTokenPreposition(text, isMainnet = true) {
    if (!text || typeof text !== 'string') return null;
    const prepMatch = text.match(/\b(?:de|do|da|from|sell|vender|tenho|meu|minha)\s+(usdc|eurc|usdt|cirbtc|btc)\b/i);
    if (prepMatch) {
        const sym = normalizeTokenSymbol(prepMatch[1]);
        return (isMainnet && sym === 'USDT') ? null : sym;
    }
    const amtMatch = text.match(/\b\d+(?:\.\d+)?\s*(usdc|eurc|usdt|cirbtc|btc|dol|dolar|dólar|dolares|dólares|dollars|dollar|euro|euros)\b/i);
    if (amtMatch) {
        const sym = normalizeTokenSymbol(amtMatch[1]);
        return (isMainnet && sym === 'USDT') ? null : sym;
    }
    return null;
}

function extractBareSingleToken(text) {
    if (!text || typeof text !== 'string') return null;
    const clean = text.trim().replace(/[?.!,]+$/g, '');
    if (!/^(?:usdc|eurc|usdt|cirbtc|btc|circle\s*btc|circle\s*bitcoin|euro|euros)$/i.test(clean)) {
        return null;
    }
    return normalizeTokenSymbol(clean);
}

function findPreviousBridgeDestination(messages, isTestnet = false) {
    if (!messages || !Array.isArray(messages)) return null;
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (msg.role === 'user') {
            const extracted = extractDestinationFromText(msg.content, isTestnet);
            if (extracted) return extracted;
        } else if (msg.action?.payload?.destination) {
            const clean = extractDestinationFromText(msg.action.payload.destination, isTestnet);
            if (clean) return clean;
        } else if (msg.role === 'assistant') {
            const txt = msg.content || '';
            const isOptionsList = txt.includes('•') || txt.includes('Escolha entre') || txt.includes('Choose from');
            if (!isOptionsList) {
                const singleTarget = extractDestinationFromText(txt, isTestnet);
                if (singleTarget) return singleTarget;
            }
        }
    }
    return null;
}

function findPreviousBridgeAmount(messages) {
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (msg.role === 'user') {
            const m = msg.content.match(/\b(\d+(?:\.\d+)?)\s*(?:usdc|dol|dolar|dólar|dolares|dollars)?\b/i);
            if (m) {
                const val = parseFloat(m[1]);
                if (val !== 5042 && val !== 5042002) return val;
            }
        } else if (msg.action?.action === 'UI_PREPARE_BRIDGE' && msg.action?.payload?.amount) {
            return Number(msg.action.payload.amount);
        }
    }
    return null;
}

function findPreviousInvoiceCurrency(messages) {
    if (!messages || !Array.isArray(messages)) return null;
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (msg.action?.action === 'UI_GENERATE_INVOICE' && msg.action?.payload?.currency) {
            return msg.action.payload.currency.toUpperCase();
        }
        if (msg.role === 'user') {
            const txt = msg.content || '';
            if (/\b(?:eurc|euro|euros|eur)\b/i.test(txt)) return 'EURC';
            if (/\b(?:usdc|dol|dolar|dólar|dolares|dólares|dollars|dollar|usd)\b/i.test(txt)) return 'USDC';
        }
    }
    return null;
}

function getActiveIntentMessages(messages) {
    if (!messages || !Array.isArray(messages)) return [];
    const cancelRegex = /\b(mudei de ideia|mudou de ideia|esquece|esquecer|cancela|cancelar|deixa pra l[aá]|n[aã]o quero mais|changed my mind|never\s?mind|forget it|cancel|start over)\b/i;
    const receiptRegex = /(Executed Successfully|Swap Completed|Bridge Completed|Invoice Created Successfully)/i;
    const freshIntentRegex = /\b((?:quero|gostaria de|preciso|vou)\s+(?:fazer\s+)?(?:uma?\s+)?(?:troca|swap|ponte|bridge|fatura|cobran[cç]a|invoice)|i\s+(?:want|need|would like)\s+to\s+(?:swap|make a bridge|bridge|create an invoice)|new\s+(?:swap|bridge|invoice)|nova\s+(?:troca|ponte|fatura))\b/i;

    let startIndex = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        const txt = msg.content || '';
        if (msg.role === 'assistant' && receiptRegex.test(txt)) {
            startIndex = i + 1;
            break;
        }
        if (msg.role === 'user' && cancelRegex.test(txt)) {
            startIndex = i + 1;
            break;
        }
        if (msg.role === 'user' && freshIntentRegex.test(txt)) {
            startIndex = i;
            break;
        }
    }
    return messages.slice(startIndex);
}

function findPreviousAmount(messages) {
    if (!messages || !Array.isArray(messages)) return null;
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (msg.role === 'user') {
            const m = msg.content.match(/\b(\d+(?:\.\d+)?)\s*(?:usdc|eurc|cirbtc|btc|usdt|dol|dolar|dólar|dolares|dollars|euro|euros)?\b/i);
            if (m) {
                const val = parseFloat(m[1]);
                if (val !== 5042 && val !== 5042002) return val;
            }
        } else if (msg.action?.payload?.amount) {
            return Number(msg.action.payload.amount);
        }
    }
    return null;
}

function findPreviousSwapTokens(messages, isMainnet = true) {
    let from = null;
    let to = null;
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (msg.action?.action === 'UI_PREPARE_SWAP' && msg.action?.payload) {
            const p = msg.action.payload;
            const pFrom = normalizeTokenSymbol(p.from);
            const pTo = normalizeTokenSymbol(p.to);
            if (pFrom && pTo && !(isMainnet && (pFrom === 'USDT' || pTo === 'USDT'))) {
                return { from: pFrom, to: pTo };
            }
        }
        if (msg.role === 'user') {
            const txt = msg.content || "";
            const pair = extractSwapPair(txt, isMainnet);
            if (pair) {
                return pair;
            }
            if (!from) {
                const f = extractFromTokenPreposition(txt, isMainnet);
                if (f) from = f;
            }
            if (!to) {
                const t = extractToTokenPreposition(txt, isMainnet);
                if (t) to = t;
            }
            if (!to) {
                const bare = extractBareSingleToken(txt);
                const prevAssistant = i > 0 ? messages[i - 1] : null;
                if (bare && prevAssistant?.role === 'assistant') {
                    const prevTxt = prevAssistant.content || '';
                    if (/exchange for your|trocar seus|qual ativo você gostaria de trocar/i.test(prevTxt)) {
                        to = bare;
                    }
                }
            }
        }
    }
    if (from && to && from === to) to = null;
    return { from, to };
}

function findPreviousContext(messages, isTestnet = false) {
    if (!messages || !Array.isArray(messages)) return { type: 'swap' };
    const prevBridgeDest = findPreviousBridgeDestination(messages, isTestnet);
    if (prevBridgeDest) {
        return {
            type: 'bridge',
            destination: prevBridgeDest
        };
    }
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        const txt = msg.content || "";
        const isBridge = msg.action?.action === 'UI_PREPARE_BRIDGE' ||
            /bridge|cctp|ponte|transferir|enviar/i.test(txt);
        if (isBridge) {
            return {
                type: 'bridge',
                destination: prevBridgeDest
            };
        }
        if (msg.action?.action === 'UI_GENERATE_INVOICE' || /invoice|fatura|cobran/i.test(txt)) {
            return { type: 'invoice' };
        }
        if (msg.action?.action === 'UI_PREPARE_SWAP' || /\b(?:swap|trade|troca|trocar)\b/i.test(txt)) {
            return { type: 'swap' };
        }
    }
    return { type: 'swap' };
}

function buildSwapActionResult({ amount, from, to, activeNetwork, isAutonomous, capAmount, formattedCap, isPt }) {
    const numAmt = Number(amount || 0);
    const isWithinCap = Boolean(isAutonomous) && numAmt <= capAmount;
    const remainingAfter = Math.max(0, capAmount - numAmt).toFixed(2);

    let content = '';
    if (isWithinCap) {
        content = isPt
            ? `⚡ **Transação dentro do Teto Seguro (${amount} ${from}):**\n\n• **Trocar:** ${amount} ${from}\n• **Receber:** ${to}\n• **Rede:** ${activeNetwork}\n• **Teto Restante:** ${remainingAfter} USDC\n\nOperação aprovada pelo limite configurado. Clique abaixo para executar.`
            : `⚡ **Autonomous Safety Cap Approved (${amount} ${from}):**\n\n• **Swap:** ${amount} ${from}\n• **Receive:** ${to}\n• **Network:** ${activeNetwork}\n• **Remaining Cap:** ${remainingAfter} USDC\n\nApproved within your spending policy. Click below to execute.`;
    } else if (isAutonomous && numAmt > capAmount) {
        content = isPt
            ? `⚠️ **Teto de Segurança Excedido:**\n\n• **Solicitado:** ${amount} ${from}\n• **Teto Disponível:** ${formattedCap} USDC\n• **Rede:** ${activeNetwork}\n\nPor proteção patrimonial, operações acima do limite exigem confirmação manual na sua carteira.`
            : `⚠️ **Safety Spending Cap Exceeded:**\n\n• **Requested:** ${amount} ${from}\n• **Available Cap:** ${formattedCap} USDC\n• **Network:** ${activeNetwork}\n\nFor security, transactions above your allowance require manual wallet confirmation.`;
    } else {
        content = isPt
            ? `🔄 **Transação de Troca Preparada:**\n\n• **Trocar:** ${amount} ${from}\n• **Receber:** ${to}\n• **Rede:** ${activeNetwork}\n\nRevise a cotação e confirme com segurança.`
            : `🔄 **Swap Transaction Prepared:**\n\n• **Swap:** ${amount} ${from}\n• **Receive:** ${to}\n• **Network:** ${activeNetwork}\n\nPlease review quote and confirm securely.`;
    }

    return {
        content,
        action: {
            action: "UI_PREPARE_SWAP",
            payload: {
                amount,
                from,
                to,
                network: activeNetwork,
                isAutonomous: isWithinCap,
                remainingCapAfter: Number(remainingAfter)
            }
        }
    };
}

function buildBridgeActionResult({ amount, destination, activeNetwork, isAutonomous, capAmount, formattedCap, isPt }) {
    const numAmt = Number(amount || 0);
    const isWithinCap = Boolean(isAutonomous) && numAmt <= capAmount;
    const remainingAfter = Math.max(0, capAmount - numAmt).toFixed(2);

    let content = '';
    if (isWithinCap) {
        content = isPt
            ? `⚡ **Ponte dentro do Teto Seguro (${amount} USDC):**\n\n• **Valor:** ${amount} USDC\n• **Destino:** ${destination}\n• **Origem:** ${activeNetwork}\n• **Teto Restante:** ${remainingAfter} USDC\n\nOperação aprovada pelo limite configurado. Clique abaixo para executar.`
            : `⚡ **Autonomous Safety Cap Approved (${amount} USDC):**\n\n• **Amount:** ${amount} USDC\n• **Destination:** ${destination}\n• **Source Network:** ${activeNetwork}\n• **Remaining Cap:** ${remainingAfter} USDC\n\nApproved within your spending policy. Click below to execute.`;
    } else if (isAutonomous && numAmt > capAmount) {
        content = isPt
            ? `⚠️ **Teto de Segurança Excedido:**\n\n• **Solicitado:** ${amount} USDC\n• **Teto Disponível:** ${formattedCap} USDC\n• **Destino:** ${destination}\n\nPor proteção patrimonial, operações acima do limite exigem confirmação manual na sua carteira.`
            : `⚠️ **Safety Spending Cap Exceeded:**\n\n• **Requested:** ${amount} USDC\n• **Available Cap:** ${formattedCap} USDC\n• **Destination:** ${destination}\n\nFor security, transactions above your allowance require manual wallet confirmation.`;
    } else {
        content = isPt
            ? `🌉 **Ponte Cross-Chain (CCTP) Preparada:**\n\n• **Valor:** ${amount} USDC\n• **Destino:** ${destination}\n• **Rede de Origem:** ${activeNetwork}\n\nClique no botão abaixo para revisar e iniciar a transferência via bridge.`
            : `🌉 **Cross-Chain Bridge (CCTP) Prepared:**\n\n• **Amount:** ${amount} USDC\n• **Destination:** ${destination}\n• **Source Network:** ${activeNetwork}\n\nPlease click below to review and initiate the liquidity bridge.`;
    }

    return {
        content,
        action: {
            action: "UI_PREPARE_BRIDGE",
            payload: {
                amount,
                destination,
                network: activeNetwork,
                isAutonomous: isWithinCap,
                remainingCapAfter: Number(remainingAfter)
            }
        }
    };
}

function resolveInvoiceConversation({ activeMessages, lastUserMsg, activeNetwork, isAutonomous, isPt }) {
    if (!lastUserMsg || typeof lastUserMsg !== 'string') return null;

    const isNonInvoiceTopic = /\b(swap|troca|trocar|bridge|ponte|saldo|balance|carteira|wallet|pool|yield|rendimento|liquidez|rede|network|ajuda|help|cancela|cancel|mudei de ideia|changed my mind|pizza|futebol|clima|tempo|receita|filme|m[uú]sica|cotac|pre[cç]o)\b/i.test(lastUserMsg) || Boolean(extractDestinationFromText(lastUserMsg, false)) || Boolean(extractDestinationFromText(lastUserMsg, true));
    const trimmed = lastUserMsg.trim();
    const looksLikeQuestion = trimmed.endsWith('?') || /^(?:qual|quais|como|quando|onde|por\s*que|o\s*que|quem|what|how|where|when|why|who|which|can|could|is|are|do|does)\b/i.test(trimmed);
    if (isNonInvoiceTopic || looksLikeQuestion) return null;

    const amtMatch = lastUserMsg.match(/\b(\d+(?:[.,]\d+)?)\b/);
    let amount = amtMatch ? parseFloat(amtMatch[1].replace(',', '.')) : null;
    if (amount === 5042 || amount === 5042002 || !(amount > 0)) amount = null;
    if (!amount) {
        amount = findPreviousAmount(activeMessages);
    }

    let currency = null;
    if (/\b(?:eurc|euro|euros|eur)\b/i.test(lastUserMsg)) currency = 'EURC';
    else if (/\b(?:usdc|dol|dolar|dólar|dolares|dólares|dollars|dollar|usd)\b/i.test(lastUserMsg)) currency = 'USDC';
    if (!currency) {
        currency = findPreviousInvoiceCurrency(activeMessages);
    }

    const extractClientFromText = (txt) => {
        if (!txt || typeof txt !== 'string') return null;
        const explicitClient = txt.match(/\b(?:para|pra|pro|for|cliente|client|empresa|company)\s+(?:a\s+|o\s+)?([a-zA-ZÀ-ÿ0-9][a-zA-ZÀ-ÿ0-9\s._&-]{1,40})$/i);
        if (explicitClient) {
            const cleanExplicit = explicitClient[1]
                .replace(/\b\d+(?:[.,]\d+)?\b/g, ' ')
                .replace(/\b(?:usdc|eurc|usdt|cirbtc|btc|usd|eur|euro|euros|dol|dolar|dólar|dolares|dólares|dollars|dollar)\b/gi, ' ')
                .replace(/[^\p{L}\p{N}\s._&-]/gu, ' ')
                .replace(/\s+/g, ' ')
                .trim();
            if (cleanExplicit.length >= 2 && !/^(?:an?\s+)?(?:invoice|fatura|cobran[cç]a|b2b)$/i.test(cleanExplicit)) {
                return cleanExplicit;
            }
        }
        const stripped = txt
            .replace(/\b\d+(?:[.,]\d+)?\b/g, ' ')
            .replace(/\b(?:usdc|eurc|usdt|cirbtc|btc|usd|eur|euro|euros|dol|dolar|dólar|dolares|dólares|dollars|dollar|reais|brl)\b/gi, ' ')
            .replace(/\b(?:criar|gerar|emitir|fazer|preciso|quero|gostaria|fatura|faturas|cobran[cç]a|invoice|b2b|create|generate|make|need|want|would|like|new|nova|novo|de|da|do|das|dos|para|pra|pro|for|to|in|em|na|no|com|valor|amount|moeda|currency|cliente|client|empresa|company|nome|name|eu|i|a|o|um|uma|an|por favor|please|oi|ol[aá])\b/gi, ' ')
            .replace(/[^\p{L}\p{N}\s._&-]/gu, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        return stripped.length >= 2 ? stripped : null;
    };

    let clientName = extractClientFromText(lastUserMsg);
    if (!clientName) {
        for (let i = activeMessages.length - 1; i >= 0; i--) {
            const msg = activeMessages[i];
            if (msg.role === 'user') {
                const c = extractClientFromText(msg.content);
                if (c) {
                    clientName = c;
                    break;
                }
            } else if (msg.action?.action === 'UI_GENERATE_INVOICE' && msg.action?.payload?.clientName) {
                clientName = msg.action.payload.clientName;
                break;
            }
        }
    }

    if (!amount && !currency && !clientName) return null;

    if (amount && currency && clientName) {
        const resObj = buildInvoiceActionResult({
            amount,
            currency,
            clientName,
            description: 'B2B Invoice',
            activeNetwork,
            isAutonomous,
            isPt
        });
        return { engine: 'followup_invoice', content: resObj.content, action: resObj.action };
    }

    if (amount && currency && !clientName) {
        return {
            engine: 'ask_invoice_client',
            content: isPt
                ? `Perfeito! Para qual **cliente ou empresa** você deseja emitir a fatura de **${amount} ${currency}**?`
                : `Got it! Which **client or company** should this **${amount} ${currency}** invoice be issued to?`,
            action: null
        };
    }

    if (amount && !currency && clientName) {
        return {
            engine: 'ask_invoice_currency',
            content: isPt
                ? `Perfeito! Para emitir a fatura de **${amount}** para **${clientName}**, qual moeda deseja receber (**USDC** ou **EURC**)?`
                : `Got it! To issue the **${amount}** invoice for **${clientName}**, which currency would you like to receive (**USDC** or **EURC**)?`,
            action: null
        };
    }

    if (amount && !currency && !clientName) {
        return {
            engine: 'ask_invoice_currency_client',
            content: isPt
                ? `Perfeito! Para emitir a fatura de **${amount}**:\n\n• Qual moeda deseja receber (**USDC** ou **EURC**)?\n• Para qual **cliente ou empresa**?`
                : `Got it! To issue the **${amount}** invoice:\n\n• Which currency would you like to receive (**USDC** or **EURC**)?\n• Which **client or company** is it for?`,
            action: null
        };
    }

    if (!amount && currency && clientName) {
        return {
            engine: 'ask_invoice_amount',
            content: isPt
                ? `Perfeito! Qual o **valor** em **${currency}** para a fatura de **${clientName}**?`
                : `Got it! What is the **amount** in **${currency}** for **${clientName}**'s invoice?`,
            action: null
        };
    }

    if (!amount && currency && !clientName) {
        return {
            engine: 'ask_invoice_amount_client',
            content: isPt
                ? `Perfeito! Em **${currency}**, qual o **valor** e para qual **cliente ou empresa** deseja emitir a fatura?`
                : `Got it! In **${currency}**, what **amount** and which **client or company** is the invoice for?`,
            action: null
        };
    }

    return {
        engine: 'ask_invoice_amount_currency',
        content: isPt
            ? `Perfeito! Para emitir a fatura para **${clientName}**, qual o **valor** e em qual moeda (**USDC** ou **EURC**)?`
            : `Got it! To issue the invoice for **${clientName}**, what **amount** and currency (**USDC** or **EURC**) would you like?`,
        action: null
    };
}

function buildInvoiceActionResult({ amount, currency, clientName, description, activeNetwork, isAutonomous, isPt }) {
    const shortId = Math.random().toString(36).substring(2, 6).toUpperCase();
    const finalAmt = amount || 100;
    const finalCurr = (currency || 'USDC').toUpperCase() === 'EURC' ? 'EURC' : 'USDC';
    const finalClient = clientName || 'Web3 Client';
    const finalDesc = description || 'B2B Invoice';

    const content = isAutonomous
        ? (isPt
            ? `⚡ **Fatura B2B Pronta no Modo Autônomo:**\n\n• **Valor:** ${finalAmt} ${finalCurr}\n• **Cliente:** ${finalClient}\n• **ID:** INV-${shortId}\n• **Rede:** ${activeNetwork}\n\nClique abaixo para gerar o link de pagamento direto pelo chat.`
            : `⚡ **Autonomous B2B Invoice Ready:**\n\n• **Amount:** ${finalAmt} ${finalCurr}\n• **Client:** ${finalClient}\n• **Invoice ID:** INV-${shortId}\n• **Network:** ${activeNetwork}\n\nClick below to generate the payment link directly in chat.`)
        : (isPt
            ? `🧾 **Fatura B2B Preparada:**\n\n• **Valor:** ${finalAmt} ${finalCurr}\n• **Cliente:** ${finalClient}\n• **ID:** INV-${shortId}\n• **Rede:** ${activeNetwork}\n\nClique abaixo para revisar e emitir no gerador de faturas.`
            : `🧾 **B2B Invoice Prepared:**\n\n• **Amount:** ${finalAmt} ${finalCurr}\n• **Client:** ${finalClient}\n• **Invoice ID:** INV-${shortId}\n• **Network:** ${activeNetwork}\n\nClick below to review and create in the invoice generator.`);

    return {
        content,
        action: {
            action: "UI_GENERATE_INVOICE",
            payload: {
                amount: finalAmt,
                currency: finalCurr,
                clientName: finalClient,
                description: finalDesc,
                invoiceId: `INV-${shortId}`,
                network: activeNetwork,
                isAutonomous: Boolean(isAutonomous)
            }
        }
    };
}
