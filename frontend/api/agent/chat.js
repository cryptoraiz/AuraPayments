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

function damerauLevenshtein(a, b) {
    const la = a.length;
    const lb = b.length;
    const dp = Array.from({ length: la + 1 }, () => new Array(lb + 1).fill(0));
    for (let i = 0; i <= la; i++) dp[i][0] = i;
    for (let j = 0; j <= lb; j++) dp[0][j] = j;
    for (let i = 1; i <= la; i++) {
        for (let j = 1; j <= lb; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
                dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
            }
        }
    }
    return dp[la][lb];
}

const TYPO_SHORT_ALIASES = {
    sawp: 'swap',
    swpa: 'swap',
    swp: 'swap',
    udsc: 'USDC',
    uscd: 'USDC',
    ucdc: 'USDC',
    usdx: 'USDC',
    eruc: 'EURC',
    euc: 'EURC',
    ustd: 'USDT',
    cibtc: 'cirBTC',
    crbtc: 'cirBTC',
    cirbct: 'cirBTC',
    bse: 'Base',
    pont: 'ponte',
    trca: 'troca',
    saqu: 'saque',
    sado: 'saldo',
    slado: 'saldo',
    sadlo: 'saldo',
    sldo: 'saldo',
    agnt: 'agente',
};

const TYPO_CANONICAL_WORDS = [
    'abastecer', 'carregar', 'recarregar', 'depositar', 'deposito',
    'retirar', 'sacar', 'saque', 'devolver', 'resgatar',
    'trocar', 'troca', 'ponte', 'transferir', 'trazer',
    'fatura', 'cobranca', 'saldo', 'saldos', 'carteira',
    'principal', 'agente', 'autonomo', 'limite',
    'supply', 'deposit', 'withdraw', 'bridge', 'transfer',
    'balance', 'balances', 'invoice', 'wallet', 'autonomous', 'agent',
    'USDC', 'EURC', 'USDT', 'cirBTC',
    'Base', 'Arbitrum', 'Optimism', 'Ethereum', 'Polygon', 'Sepolia',
];

const TYPO_STOPWORDS = new Set([
    'para', 'como', 'quero', 'fazer', 'mais', 'menos', 'muito', 'tudo', 'nada',
    'nome', 'valor', 'conta', 'pode', 'saber', 'hoje', 'onde', 'aqui', 'agora',
    'antes', 'depois', 'entre', 'sobre', 'favor', 'obrigado', 'valeu', 'amigo',
    'casa', 'caro', 'cada', 'pote', 'toca', 'cara', 'boca', 'fala', 'paga', 'pagar',
    'meu', 'minha', 'seus', 'suas', 'esse', 'essa', 'este', 'esta', 'isso',
    'from', 'with', 'this', 'that', 'have', 'your', 'want', 'make', 'into', 'main',
    'send', 'more', 'less', 'help', 'what', 'when', 'need', 'just', 'only',
    'pizza', 'futebol', 'clima', 'tempo', 'filme', 'musica', 'receita', 'banco',
]);

function resolveWordTypo(rawWord, wordIdx = 0) {
    if (!rawWord || rawWord.length < 3) return rawWord;
    if (/^(?:0x[a-f0-9]+|\d+([.,]\d+)?)$/i.test(rawWord)) return rawWord;
    const stripped = rawWord.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const lower = stripped.toLowerCase();
    if (TYPO_STOPWORDS.has(lower)) return rawWord;
    if (TYPO_SHORT_ALIASES[lower]) return TYPO_SHORT_ALIASES[lower];
    if (lower.length < 4) return rawWord;

    // Preserve mid-sentence TitleCase proper nouns (e.g., client names in invoices) unless long & unambiguous
    if (wordIdx > 0 && lower.length <= 6 && /^[A-Z]/.test(rawWord)) return rawWord;

    // If already exact match to a canonical word, keep canonical form (or original if valid)
    const exactMatch = TYPO_CANONICAL_WORDS.find((w) => w.toLowerCase() === lower);
    if (exactMatch) return exactMatch;

    let bestTarget = null;
    let bestDist = Infinity;

    for (const target of TYPO_CANONICAL_WORDS) {
        const tLower = target.toLowerCase();
        const maxLen = Math.max(lower.length, tLower.length);
        if (Math.abs(lower.length - tLower.length) > 2) continue;

        const maxAllowed = maxLen >= 7 ? 2 : 1;
        const dist = damerauLevenshtein(lower, tLower);
        if (dist > maxAllowed) continue;

        if (maxLen <= 5 && lower[0] !== tLower[0]) continue;
        if (maxLen === 6 && dist > 1) continue;
        if (maxLen >= 7 && dist === 2 && lower[0] !== tLower[0]) continue;

        if (dist < bestDist) {
            bestDist = dist;
            bestTarget = target;
        }
    }

    return bestTarget || rawWord;
}

function normalizeUserTypos(text) {
    if (!text || typeof text !== 'string') return text;
    if (/https?:\/\//i.test(text)) return text;
    let idx = 0;
    return text.replace(/[A-Za-zÀ-ÿ0-9]+/g, (word) => {
        const res = resolveWordTypo(word, idx);
        idx += 1;
        return res;
    });
}

function detectPortuguese(messages, extraPattern = null) {
    const joined = (messages || []).map(m => m.content || '').join(' ');
    const normalizedJoined = normalizeUserTypos(joined);
    const baseRegex = /\b(troca|trocar|quero|gostaria|preciso|muda|mudar|dolar|dólar|pra|para|por|ativo|qual|saldo|rede|enviar|ponte|fatura|cobran[cç]a|cliente|pool|rendimento|liquidez|ajuda|op[cç][oõ]es|opcoes|menu|ol[aá]|bom|boa|carteira|quanto|euro|depositar|dep[oó]sito|retirar|sacar|saque|mostre|mostrar|tenho|fundos|agente|limite|teto|aut[oô]nomo|abastecer|trazer|colocar|carregar|recarregar|devolver)\b/i;
    if (baseRegex.test(joined) || baseRegex.test(normalizedJoined)) return true;
    return extraPattern ? (extraPattern.test(joined) || extraPattern.test(normalizedJoined)) : false;
}

const TOKEN_VISUAL_META = {
    USDC: { iconImg: '/tokens/usdc.svg', tone: 'blue' },
    EURC: { iconImg: '/tokens/eurc.svg', tone: 'cyan' },
    cirBTC: { iconImg: '/cirbtc.svg', tone: 'orange' },
    USDT: { iconImg: '/tokens/usdt.svg', tone: 'emerald' },
};

const NETWORK_VISUAL_META = {
    'Base': { iconImg: '/chains/base.svg', tone: 'blue' },
    'Base Sepolia': { iconImg: '/chains/base.svg', tone: 'blue' },
    'Arbitrum One': { iconImg: '/chains/arbitrum.svg', tone: 'cyan' },
    'Arbitrum Sepolia': { iconImg: '/chains/arbitrum.svg', tone: 'cyan' },
    'Optimism': { iconImg: '/chains/optimism.svg', tone: 'amber' },
    'Optimism Sepolia': { iconImg: '/chains/optimism.svg', tone: 'amber' },
    'Ethereum': { iconImg: '/chains/ethereum.svg', tone: 'purple' },
    'Ethereum Sepolia': { iconImg: '/chains/ethereum.svg', tone: 'purple' },
    'Polygon': { iconImg: '/chains/polygon.svg', tone: 'purple' },
};

function buildTokenChoices(symbols, balances = null, valuePrefix = '') {
    const mapped = (symbols || []).map((sym) => {
        const meta = TOKEN_VISUAL_META[sym] || { iconImg: '/tokens/usdc.svg', tone: 'blue' };
        const rawBal = balances ? Number(balances[sym] ?? 0) : null;
        const minUnit = sym === 'cirBTC' ? 10000000 : 100;
        const hasBal = rawBal !== null && Number.isFinite(rawBal) && Math.floor((rawBal + 1e-12) * minUnit) >= 1;
        const sublabel = balances ? formatBalanceForDisplay(rawBal ?? 0, sym) : null;
        return {
            label: sym,
            sublabel,
            value: valuePrefix ? `${valuePrefix} ${sym}`.trim() : sym,
            iconImg: meta.iconImg,
            tone: meta.tone,
            _hasBal: hasBal,
        };
    });
    if (balances) {
        mapped.sort((a, b) => Number(b._hasBal) - Number(a._hasBal));
    }
    return mapped.map(({ _hasBal, ...item }) => item);
}

function buildNetworkChoices(isTestnet = false, valuePrefix = '', externalBalances = null) {
    const networks = isTestnet
        ? ['Base Sepolia', 'Arbitrum Sepolia', 'Optimism Sepolia', 'Ethereum Sepolia']
        : ['Base', 'Arbitrum One', 'Optimism', 'Ethereum', 'Polygon'];
    const mapped = networks.map((net) => {
        const meta = NETWORK_VISUAL_META[net] || { iconImg: '/chains/base.svg', tone: 'blue' };
        const rawBal = externalBalances && typeof externalBalances[net] === 'number'
            ? Number(externalBalances[net])
            : null;
        const hasBal = rawBal !== null && Number.isFinite(rawBal) && Math.floor((rawBal + 1e-12) * 100) >= 1;
        return {
            label: net,
            sublabel: rawBal !== null ? `${formatBalanceForDisplay(rawBal, 'USDC')} USDC` : undefined,
            value: valuePrefix ? `${valuePrefix} ${net}`.trim() : net,
            iconImg: meta.iconImg,
            tone: meta.tone,
            _hasBal: hasBal,
        };
    });
    if (externalBalances && Object.keys(externalBalances).length > 0) {
        mapped.sort((a, b) => Number(b._hasBal) - Number(a._hasBal));
    }
    return mapped.map(({ _hasBal, ...item }) => item);
}

function buildSupplyWalletResponse({ tokenHint = null, targetWallet = null, userAddress = null, mainBalances = {}, externalBalances = null, agentInfo = null, activeNetwork = 'Arc Mainnet', isMainnet = true, isTestnet = false, isPt = false }) {
    const shortMain = userAddress ? `${userAddress.slice(0, 6)}...${userAddress.slice(-4)}` : null;
    const shortAgent = agentInfo?.address ? `${agentInfo.address.slice(0, 6)}...${agentInfo.address.slice(-4)}` : null;
    const tokenSuffix = tokenHint ? ` ${tokenHint}` : '';

    // Step 1: If user has an Agent Wallet and hasn't specified WHICH wallet to fund, ask clearly first!
    if (!targetWallet && agentInfo?.exists) {
        return {
            content: isPt
                ? `💳 **Qual carteira** você quer abastecer?`
                : `💳 **Which wallet** would you like to fund?`,
            action: null,
            choices: [
                {
                    iconImg: '/chains/arc.svg',
                    label: 'Main Wallet',
                    sublabel: shortMain || activeNetwork,
                    value: isPt ? `abastecer${tokenSuffix} minha Main Wallet` : `fund${tokenSuffix} my Main Wallet`,
                    tone: 'blue',
                },
                {
                    iconImg: '/chains/arc.svg',
                    label: 'Agent Wallet',
                    sublabel: shortAgent || 'Circle Agent',
                    value: isPt ? `abastecer${tokenSuffix} minha Agent Wallet` : `fund${tokenSuffix} my Agent Wallet`,
                    tone: 'emerald',
                },
            ],
        };
    }

    // Step 2A: Funding Main Wallet -> only makes sense via inbound CCTP Bridge from another network
    if (targetWallet === 'main') {
        return buildInboundBridgeResponse({
            amount: null,
            sourceNetwork: null,
            targetWallet: 'main',
            userAddress,
            externalBalances,
            agentInfo,
            activeNetwork,
            isTestnet,
            isPt,
        });
    }

    // Step 2B: Funding Agent Wallet (or single wallet when no Agent exists) -> ask source (Main Wallet on Arc vs Bridge CCTP)
    const mainSummary = getFundedAssetsSummary(mainBalances, isMainnet);
    const destLabel = targetWallet === 'agent' || agentInfo?.exists ? 'Agent Wallet' : 'Main Wallet';
    const addrTag = destLabel === 'Agent Wallet' && shortAgent ? ` (${shortAgent})` : '';

    const content = isPt
        ? `💳 **Como você quer abastecer sua ${destLabel}${addrTag}?**`
        : `💳 **How would you like to fund your ${destLabel}${addrTag}?**`;

    const choices = [];
    if (destLabel === 'Agent Wallet' || agentInfo?.exists) {
        choices.push({
            iconImg: '/chains/arc.svg',
            label: isPt ? 'Da Main Wallet' : 'From Main Wallet',
            sublabel: mainSummary.plainText,
            value: isPt
                ? `depositar${tokenSuffix} na carteira do agente`
                : `deposit${tokenSuffix} to agent wallet`,
            tone: 'emerald',
        });
    }
    choices.push({
        iconImg: '/tokens/usdc.svg',
        label: isPt ? `De Outra Rede → ${destLabel}` : `From Other Networks → ${destLabel}`,
        sublabel: 'Bridge CCTP',
        value: destLabel === 'Agent Wallet'
            ? (isPt ? 'trazer USDC de outra rede para a Agent Wallet' : 'bring USDC from another network to Agent Wallet')
            : (isPt ? 'trazer USDC de outra rede para a Main Wallet' : 'bring USDC from another network to Main Wallet'),
        tone: 'blue',
    });

    return { content, action: null, choices };
}

function resolveOpSourceBalance({ tokenSymbol, mainBalances, agentInfo, isAutonomous, isMainnet, sourceWallet = null }) {
    const norm = normalizeTokenSymbol(tokenSymbol) || 'USDC';
    const useAgent = sourceWallet === 'agent' || (!sourceWallet && isAutonomous && isMainnet && agentInfo?.unlocked);
    if (useAgent) {
        return { balance: Number(agentInfo?.balances?.[norm] ?? 0), walletSource: 'Agent Wallet', sourceWallet: 'agent' };
    }
    return { balance: Number(mainBalances?.[norm] ?? 0), walletSource: 'Main Wallet', sourceWallet: 'main' };
}

function findSelectedSourceWallet(messages) {
    if (!Array.isArray(messages)) return null;
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (msg.action?.action === 'UI_WALLET_CHOICE') {
            break;
        }
        if (msg.action?.payload?.sourceWallet === 'agent' || msg.action?.payload?.sourceWallet === 'main') {
            return msg.action.payload.sourceWallet;
        }
        if (msg.role === 'user') {
            const txt = (msg.content || '').trim();
            const isExplicitMain = /\b(main\s*wallet|carteira\s*principal|minha\s*principal|pela\s*main|com\s+(?:a\s+)?main|usando\s+(?:a\s+)?main|using\s+main)\b/i.test(txt)
                || /^main$/i.test(txt);
            const isTransferCtx = /\b(depositar|dep[oó]sito|deposit|add\s*funds|retirar|sacar|saque|withdraw|abastecer|carregar|fund)\b/i.test(txt);
            const isExplicitAgent = !isTransferCtx && (
                /\b(agent\s*wallet|carteira\s*do\s*agente|pela\s*agent|com\s+(?:a\s+)?agent|usando\s+(?:a\s+)?agent|using\s+agent)\b/i.test(txt)
                || /^agent(?:e)?$/i.test(txt)
            );
            if (isExplicitMain) return 'main';
            if (isExplicitAgent) return 'agent';
            if (/\b(?:swap|trade|troca|trocar|bridge|ponte|cctp)\b/i.test(txt)
                && !/\b(main|agent|agente|principal)\b/i.test(txt)
                && !extractSwapPair(txt, true)
                && !extractSwapPair(txt, false)
                && !extractFromTokenPreposition(txt, true)
                && !extractToTokenPreposition(txt, true)
                && !extractDestinationFromText(txt, false)
                && !extractDestinationFromText(txt, true)) {
                break;
            }
        }
    }
    return null;
}

function shouldAskCopilotWallet({ isAutonomous, isMainnet, opType = 'swap', agentInfo, sourceWallet }) {
    if (isAutonomous || sourceWallet) return false;
    if (!agentInfo?.exists || !agentInfo?.summary?.funded?.length) return false;
    return opType === 'bridge' || isMainnet;
}

function buildCopilotWalletChoiceResponse({
    opType = 'swap',
    amount = null,
    from = null,
    to = null,
    destination = null,
    mainSummary,
    agentInfo,
    isPt = false,
}) {
    const buildVal = (walletTag) => {
        if (opType === 'bridge') {
            const parts = ['bridge'];
            if (amount) parts.push(String(amount), 'USDC');
            if (destination) parts.push(isPt ? 'para' : 'to', destination);
            parts.push(isPt ? 'com' : 'using', walletTag);
            return parts.join(' ');
        }
        const parts = ['swap'];
        if (amount) parts.push(String(amount));
        if (from && to) {
            parts.push(from, isPt ? 'por' : 'for', to);
        } else if (from) {
            parts.push(isPt ? `de ${from}` : `from ${from}`);
        } else if (to) {
            parts.push(isPt ? `para ${to}` : `to ${to}`);
        }
        parts.push(isPt ? 'com' : 'using', walletTag);
        return parts.join(' ');
    };

    const routeHint = opType === 'bridge'
        ? (destination ? ` (${amount ? `${amount} USDC ` : ''}➔ ${destination})` : '')
        : (from && to ? ` (${amount ? `${amount} ` : ''}${from} ➔ ${to})` : from ? ` (${from})` : '');

    const content = opType === 'bridge'
        ? (isPt
            ? `👛 **Qual carteira quer usar para a Bridge CCTP${routeHint}?**`
            : `👛 **Which wallet would you like to bridge from${routeHint}?**`)
        : (isPt
            ? `👛 **Qual carteira quer usar para o Swap${routeHint}?**`
            : `👛 **Which wallet would you like to swap from${routeHint}?**`);

    const choices = [
        {
            emoji: '💳',
            label: 'Main Wallet',
            sublabel: mainSummary?.plainText || '0.00 USDC',
            value: buildVal('Main Wallet'),
            tone: 'blue',
        },
        {
            iconImg: '/aura-icon.svg',
            label: 'Agent Wallet',
            sublabel: agentInfo?.summary?.plainText || '0.00 USDC',
            value: buildVal('Agent Wallet'),
            tone: 'emerald',
        },
    ];

    return {
        content,
        action: {
            action: 'UI_WALLET_CHOICE',
            payload: { mode: opType, amount, from, to, destination },
        },
        choices,
    };
}

function buildAmountPromptResponse({
    mode,
    tokenSymbol = 'USDC',
    fromLabel,
    toLabel,
    balance = null,
    walletSource = null,
    sourceWallet = null,
    activeNetwork = 'Arc Mainnet',
    extraChoices = [],
    fallbackChoices = null,
    isPt = false,
}) {
    const norm = normalizeTokenSymbol(tokenSymbol) || 'USDC';
    const hasBal = balance !== null && balance !== undefined && Number.isFinite(Number(balance));
    const formattedBal = hasBal ? formatBalanceForDisplay(balance, norm) : null;

    const titles = {
        swap: isPt ? `🔄 **Quanto de ${norm} quer trocar?**` : `🔄 **How much ${norm} would you like to swap?**`,
        bridge: isPt ? `🌉 **Quanto de ${norm} quer enviar?**` : `🌉 **How much ${norm} would you like to bridge?**`,
        inbound_bridge: isPt ? `🌉 **Quanto de ${norm} deseja trazer?**` : `🌉 **How much ${norm} would you like to bring?**`,
        deposit: isPt ? `⬆️ **Quanto de ${norm} quer depositar?**` : `⬆️ **How much ${norm} would you like to deposit?**`,
        withdraw: isPt ? `⬇️ **Quanto de ${norm} quer retirar?**` : `⬇️ **How much ${norm} would you like to withdraw?**`,
    };

    const finalChoices = extraChoices.length > 0
        ? extraChoices
        : (!hasBal && fallbackChoices ? fallbackChoices : []);

    return {
        content: titles[mode] || titles.swap,
        action: {
            action: 'UI_AMOUNT_PROMPT',
            payload: {
                mode,
                tokenSymbol: norm,
                fromLabel,
                toLabel,
                targetWallet: mode === 'inbound_bridge' ? (toLabel === 'Agent Wallet' ? 'agent' : 'main') : undefined,
                network: activeNetwork,
                walletSource: walletSource || null,
                sourceWallet: sourceWallet || (walletSource === 'Agent Wallet' ? 'agent' : (walletSource === 'Main Wallet' ? 'main' : null)),
                hasBalance: hasBal,
                formattedBalance: formattedBal,
                availableLabel: isPt ? 'Saldo disponível' : 'Available balance',
            },
        },
        choices: finalChoices.length > 0 ? finalChoices : null,
    };
}

function buildInboundBridgeResponse({ amount = null, sourceNetwork = null, targetWallet = 'main', userAddress = null, externalBalances = null, agentInfo = null, activeNetwork = 'Arc Mainnet', isTestnet = false, isPt = false }) {
    const resolvedTarget = targetWallet === 'agent' && agentInfo?.address ? 'agent' : 'main';
    const walletLabel = resolvedTarget === 'agent' ? 'Agent Wallet' : 'Main Wallet';
    const targetAddr = resolvedTarget === 'agent' ? agentInfo?.address : userAddress;
    const shortAddr = targetAddr ? `${targetAddr.slice(0, 6)}...${targetAddr.slice(-4)}` : null;

    if (!sourceNetwork) {
        return {
            content: isPt
                ? `🌉 **De qual rede** quer trazer USDC para abastecer sua **${walletLabel}**${shortAddr ? ` (${shortAddr})` : ''}?`
                : `🌉 **Which network** do you want to bring USDC from into your **${walletLabel}**${shortAddr ? ` (${shortAddr})` : ''}?`,
            action: null,
            choices: buildNetworkChoices(isTestnet, '', externalBalances),
        };
    }

    const knownSrcBal = externalBalances && typeof externalBalances[sourceNetwork] === 'number'
        ? Number(externalBalances[sourceNetwork])
        : null;
    const formattedSrcBal = knownSrcBal !== null ? formatBalanceForDisplay(knownSrcBal, 'USDC') : null;

    if (knownSrcBal !== null && knownSrcBal < 0.01) {
        return {
            content: isPt
                ? `⚠️ Sua **Main Wallet** está com **${formattedSrcBal} USDC** na rede **${sourceNetwork}**.\n\nEscolha outra rede com saldo disponível ou envie USDC para lá antes de fazer a ponte:`
                : `⚠️ Your **Main Wallet** currently has **${formattedSrcBal} USDC** on **${sourceNetwork}**.\n\nChoose another network with available balance or deposit USDC there first:`,
            action: null,
            choices: buildNetworkChoices(isTestnet, '', externalBalances),
        };
    }

    const numAmt = Number(amount || 0);
    if (!Number.isFinite(numAmt) || numAmt <= 0) {
        return buildAmountPromptResponse({
            mode: 'inbound_bridge',
            tokenSymbol: 'USDC',
            fromLabel: sourceNetwork,
            toLabel: walletLabel,
            balance: knownSrcBal,
            walletSource: sourceNetwork,
            activeNetwork,
            fallbackChoices: [
                { iconImg: '/tokens/usdc.svg', label: '10 USDC', value: '10', tone: 'blue' },
                { iconImg: '/tokens/usdc.svg', label: '50 USDC', value: '50', tone: 'blue' },
                { iconImg: '/tokens/usdc.svg', label: '100 USDC', value: '100', tone: 'blue' },
            ],
            isPt,
        });
    }

    if (knownSrcBal !== null && numAmt > knownSrcBal + 1e-12) {
        return {
            content: isPt
                ? `⚠️ Saldo insuficiente na **${sourceNetwork}**: você tem **${formattedSrcBal} USDC**, que é menor que **${numAmt} USDC**.\n\nInforme um valor menor ou escolha outra rede.`
                : `⚠️ Insufficient balance on **${sourceNetwork}**: you have **${formattedSrcBal} USDC**, which is less than **${numAmt} USDC**.\n\nEnter a smaller amount or pick another network.`,
            action: null,
            choices: buildNetworkChoices(isTestnet, '', externalBalances),
        };
    }

    return {
        content: isPt
            ? `🌉 **Ponte para ${walletLabel}:**`
            : `🌉 **Bridge to ${walletLabel}:**`,
        action: {
            action: 'UI_PREPARE_BRIDGE',
            payload: {
                amount: numAmt,
                destination: sourceNetwork,
                direction: 'inbound',
                targetWallet: resolvedTarget,
                targetAddress: shortAddr,
                network: activeNetwork,
                isAutonomous: false,
            },
        },
        choices: null,
    };
}

const TOKEN_WORD_PATTERN = 'usdc|udsc|uscd|eurc|eruc|usdt|cirbtc|cibtc|btc|circle\\s*btc|circle\\s*bitcoin|dol|dolar|dólar|dolares|dólares|dollars|dollar|usd|euro|euros|eur|tether';

function normalizeTokenSymbol(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const lower = raw.trim().toLowerCase();
    if (/^(?:cirbtc|cibtc|circle\s*btc|circle\s*bitcoin|btc|bitcoin)$/i.test(lower)) return 'cirBTC';
    if (/^(?:eurc|eruc|euro|euros|eur)$/i.test(lower)) return 'EURC';
    if (/^(?:usdc|udsc|uscd|dol|dolar|dólar|dolares|dólares|dollars|dollar|usd)$/i.test(lower)) return 'USDC';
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
    const num = Number(amount || 0);
    if (norm === 'cirBTC') {
        if (!Number.isFinite(num) || num <= 0) return '0.00000000';
        const floored8 = Math.floor((num + 1e-12) * 100000000) / 100000000;
        if (floored8 <= 0) return '0.00000000';
        if (floored8 < 1) return floored8.toFixed(8);
        return floored8.toFixed(8).replace(/(\.\d{4,}?)0+$/, '$1');
    }
    if (!Number.isFinite(num) || num <= 0) return '0.00';
    const floored2 = Math.floor((num + 1e-12) * 100) / 100;
    return floored2 < 0.01 ? '0.00' : floored2.toFixed(2);
}

function getFundedAssetsSummary(balances, isMainnet = true) {
    const symbols = isMainnet ? ['USDC', 'EURC', 'cirBTC'] : ['USDC', 'EURC', 'USDT', 'cirBTC'];
    const funded = symbols
        .map((sym) => {
            const val = Number(balances?.[sym] ?? 0);
            const minUnit = sym === 'cirBTC' ? 10000000 : 100;
            if (!Number.isFinite(val) || Math.floor((val + 1e-12) * minUnit) < 1) return null;
            return { symbol: sym, balance: val, formatted: formatBalanceForDisplay(val, sym) };
        })
        .filter(Boolean);
    const listText = funded.length > 0
        ? funded.map((a) => `**${a.formatted} ${a.symbol}**`).join(', ')
        : '**0.00 USDC**';
    const plainText = funded.length > 0
        ? funded.map((a) => `${a.formatted} ${a.symbol}`).join(', ')
        : '0.00 USDC';
    return { funded, listText, plainText };
}

function resolveAgentWalletContext(agentWalletRaw, isMainnet = true) {
    const raw = agentWalletRaw || {};
    const balSrc = raw.balances || {};
    const balances = {
        USDC: Number(balSrc.USDC ?? 0),
        EURC: Number(balSrc.EURC ?? 0),
        cirBTC: Number(balSrc.cirBTC ?? balSrc.CIRBTC ?? 0),
        ...(isMainnet ? {} : { USDT: Number(balSrc.USDT ?? 0) }),
    };
    return {
        exists: Boolean(raw.exists || raw.address),
        unlocked: Boolean(raw.unlocked && raw.address),
        address: raw.address || null,
        balances,
        summary: getFundedAssetsSummary(balances, isMainnet),
    };
}

function buildPortfolioResponse({ userAddress, balances, externalBalances = null, agentInfo, activeNetwork, activeChainId, isMainnet, isAutonomous = false, queryText = '', isPt }) {
    const q = String(queryText || '').toLowerCase();
    const wantsMainExplicit = /\b(main\s*wallet|carteira\s*principal|minha\s*principal|minha\s*carteira|pessoal|personal)\b/i.test(q);
    const wantsAgentExplicit = /\b(agent\s*wallet|carteira\s*do\s*agente|agente)\b/i.test(q);
    const wantsBothExplicit = /\b(ambas|todas(?:\s+as\s+carteiras)?|both|all\s+wallets|main\s+and\s+agent)\b/i.test(q);

    let showMain = true;
    let showAgent = true;
    if (isAutonomous) {
        if (wantsBothExplicit || (wantsMainExplicit && wantsAgentExplicit)) {
            showMain = true;
            showAgent = true;
        } else if (wantsMainExplicit) {
            showMain = true;
            showAgent = false;
        } else {
            showMain = false;
            showAgent = true;
        }
    }

    const mainSummary = getFundedAssetsSummary(balances, isMainnet);
    const isTestnet = !isMainnet;

    const toVisualAssets = (fundedList, allowZeroFallback = false) => {
        const source = Array.isArray(fundedList) && fundedList.length > 0
            ? fundedList
            : (allowZeroFallback ? [{ symbol: 'USDC', balance: 0, formatted: '0.00', zero: true }] : []);
        return source.map((a) => {
            const meta = TOKEN_VISUAL_META[a.symbol] || { iconImg: '/tokens/usdc.svg', tone: 'blue' };
            return {
                symbol: a.symbol,
                balance: Number(a.balance || 0),
                formatted: a.formatted,
                iconImg: meta.iconImg,
                zero: Boolean(a.zero),
            };
        });
    };

    const mainAssets = userAddress && showMain ? toVisualAssets(mainSummary.funded, true) : [];
    const agentAssets = agentInfo.exists && showAgent ? toVisualAssets(agentInfo.summary.funded, false) : [];

    const extNetOrder = isTestnet
        ? ['Base Sepolia', 'Arbitrum Sepolia', 'Optimism Sepolia', 'Ethereum Sepolia']
        : ['Base', 'Arbitrum One', 'Optimism', 'Ethereum', 'Polygon'];
    const externalNetworks = showMain
        ? extNetOrder
            .map((net) => {
                const rawBal = externalBalances && typeof externalBalances[net] === 'number'
                    ? Number(externalBalances[net])
                    : 0;
                if (!Number.isFinite(rawBal) || Math.floor((rawBal + 1e-12) * 100) < 1) return null;
                const meta = NETWORK_VISUAL_META[net] || { iconImg: '/chains/base.svg', tone: 'blue' };
                return {
                    network: net,
                    balance: rawBal,
                    formatted: formatBalanceForDisplay(rawBal, 'USDC'),
                    iconImg: meta.iconImg,
                };
            })
            .filter(Boolean)
            .sort((a, b) => b.balance - a.balance)
        : [];

    const agentStatusText = agentInfo.unlocked
        ? (isPt ? 'Ativa' : 'Active')
        : agentInfo.exists
            ? (isPt ? 'Bloqueada' : 'Locked')
            : (isPt ? 'Inativa' : 'Setup');

    if (!userAddress) {
        return {
            content: isPt
                ? `📊 **Saldos na ${activeNetwork}:**\nConecte sua carteira para visualizar seus saldos em tempo real.`
                : `📊 **Balances on ${activeNetwork}:**\nConnect your wallet to view your live balances.`,
            action: null,
            choices: null,
        };
    }

    const choices = [
        {
            label: 'Deposit',
            value: isPt ? 'fazer deposito na Agent Wallet' : 'deposit to Agent Wallet',
            emoji: '⬆️',
            tone: 'emerald',
        },
        ...(agentInfo.exists && agentInfo.summary.funded.length > 0
            ? [{
                label: 'Withdraw',
                value: isPt ? 'retirar da Agent Wallet' : 'withdraw from Agent Wallet',
                emoji: '⬇️',
                tone: 'blue',
            }]
            : []),
        {
            label: 'Swap',
            value: isPt ? 'quero fazer um swap' : 'swap tokens',
            emoji: '🔄',
            tone: 'cyan',
        },
        {
            label: 'Bridge',
            value: isPt ? 'quero fazer bridge CCTP' : 'bridge USDC via CCTP',
            emoji: '🌉',
            tone: 'purple',
        },
    ];

    const portfolioTitle = (!showMain && showAgent)
        ? (isPt ? `🤖 **Agent Wallet (${activeNetwork}):**` : `🤖 **Agent Wallet (${activeNetwork}):**`)
        : (showMain && !showAgent)
            ? (isPt ? `💳 **Main Wallet (${activeNetwork}):**` : `💳 **Main Wallet (${activeNetwork}):**`)
            : (isPt ? `📊 **Saldos na ${activeNetwork}:**` : `📊 **Balances on ${activeNetwork}:**`);

    return {
        content: portfolioTitle,
        action: {
            action: 'SHOW_STATS',
            payload: {
                network: activeNetwork,
                chainId: activeChainId,
                networkIcon: '/chains/arc.svg',
                showMain,
                showAgent,
                mainWallet: {
                    address: userAddress,
                    assets: mainAssets,
                },
                agentWallet: {
                    exists: Boolean(agentInfo.exists),
                    unlocked: Boolean(agentInfo.unlocked),
                    address: agentInfo.address || null,
                    statusLabel: agentStatusText,
                    assets: agentAssets,
                },
                externalNetworks,
                labels: {
                    empty: isPt ? 'Sem saldo' : 'No funds yet',
                    setup: isPt ? 'Ative via Deposit' : 'Activate via Deposit',
                    otherNetworks: isPt ? 'Outras redes' : 'Other networks',
                },
            },
        },
        choices,
    };
}

function buildAgentFundResult({ amount, tokenSymbol, mainBalances, agentInfo, userAddress, activeNetwork, isMainnet, isPt }) {
    if (!userAddress) {
        return {
            content: isPt
                ? `🔌 Conecte sua **Main Wallet** primeiro para poder depositar fundos na **Agent Wallet**.`
                : `🔌 Please connect your **Main Wallet** first before adding funds to your **Agent Wallet**.`,
            action: null,
        };
    }

    if (!agentInfo.exists || !agentInfo.unlocked) {
        return {
            content: isPt
                ? `🔐 Para adicionar fundos na **Agent Wallet**, primeiro ${agentInfo.exists ? 'autorize sua sessão' : 'crie sua carteira do agente'} na **${activeNetwork}**. Clique abaixo para abrir:`
                : `🔐 To add funds to your **Agent Wallet**, first ${agentInfo.exists ? 'authorize your session' : 'create your Agent Wallet'} on **${activeNetwork}**. Click below to open setup:`,
            action: { action: 'UI_AGENT_SETUP', payload: { mode: agentInfo.exists ? 'unlock' : 'create', network: activeNetwork } },
        };
    }

    const mainSummary = getFundedAssetsSummary(mainBalances, isMainnet);
    if (mainSummary.funded.length === 0) {
        return {
            content: isPt
                ? `⚠️ Sua **Main Wallet** está sem saldo útil disponível na **${activeNetwork}** para enviar ao agente.`
                : `⚠️ Your **Main Wallet** currently has no usable balance on **${activeNetwork}** to deposit into the Agent Wallet.`,
            action: null,
        };
    }

    const parsedAmt = Number(amount || 0);
    const hasAmt = Number.isFinite(parsedAmt) && parsedAmt > 0;
    const normToken = tokenSymbol ? normalizeTokenSymbol(tokenSymbol) : (mainSummary.funded.length === 1 && hasAmt ? mainSummary.funded[0].symbol : null);

    const supportedTokens = getSupportedTokens(isMainnet);
    if (!normToken) {
        return {
            content: isPt
                ? `💰 Qual ativo e quanto deseja depositar na **Agent Wallet**?`
                : `💰 Which asset and amount would you like to deposit into your **Agent Wallet**?`,
            action: null,
            choices: buildTokenChoices(supportedTokens, mainBalances),
        };
    }

    const tokenBal = getBalanceForToken(mainBalances, normToken);
    const formattedTokBal = formatBalanceForDisplay(tokenBal, normToken);

    if (!hasAmt) {
        return buildAmountPromptResponse({
            mode: 'deposit',
            tokenSymbol: normToken,
            fromLabel: 'Main Wallet',
            toLabel: 'Agent Wallet',
            balance: tokenBal,
            walletSource: 'Main Wallet',
            activeNetwork,
            isPt,
        });
    }

    if (parsedAmt > tokenBal + 1e-12) {
        return {
            content: isPt
                ? `⚠️ Saldo insuficiente na **Main Wallet**: você tem **${formattedTokBal} ${normToken}**, que é menor que **${parsedAmt} ${normToken}**.\n\n• Informe um valor menor ou clique abaixo para ajustar.`
                : `⚠️ Insufficient balance in **Main Wallet**: you have **${formattedTokBal} ${normToken}**, which is less than **${parsedAmt} ${normToken}**.\n\n• Enter a smaller amount or click below to adjust.`,
            action: { action: 'UI_AGENT_FUND', payload: { tokenSymbol: normToken, amount: parsedAmt, network: activeNetwork, openModalOnly: true } },
        };
    }

    return {
        content: isPt
            ? `⚡ **Depósito para Agent Wallet:**`
            : `⚡ **Agent Wallet Deposit:**`,
        action: { action: 'UI_AGENT_FUND', payload: { tokenSymbol: normToken, amount: parsedAmt, network: activeNetwork } },
    };
}

function buildAgentWithdrawResult({ amount, tokenSymbol, withdrawAll = false, targetWalletExplicit = false, agentInfo, mainBalances, activeNetwork, isMainnet, isPt }) {
    const mainSummary = getFundedAssetsSummary(mainBalances, isMainnet);
    const hasAgentFunds = agentInfo.summary.funded.length > 0;

    if (!targetWalletExplicit) {
        if (hasAgentFunds) {
            return {
                content: isPt
                    ? `🤔 **De qual carteira** você deseja retirar?`
                    : `🤔 **Which wallet** would you like to withdraw from?`,
                action: null,
                choices: [
                    {
                        iconImg: '/chains/arc.svg',
                        label: 'Agent → Main Wallet',
                        sublabel: agentInfo.summary.plainText,
                        value: isPt ? 'da carteira do agente' : 'from agent wallet',
                        tone: 'emerald',
                    },
                    {
                        iconImg: '/chains/base.svg',
                        label: isPt ? 'Main → Outra Rede' : 'Main → Another Network',
                        sublabel: 'Bridge CCTP',
                        value: isPt ? 'enviar USDC da Main para outra rede' : 'bridge USDC from main wallet',
                        tone: 'blue',
                    },
                ],
            };
        }
        return {
            content: isPt
                ? `🔎 Sua **Agent Wallet** está vazia no momento *(Main: ${mainSummary.listText})*. Deseja transferir USDC da Main Wallet para outra rede?`
                : `🔎 Your **Agent Wallet** is currently empty *(Main: ${mainSummary.listText})*. Would you like to bridge USDC from your Main Wallet to another network?`,
            action: null,
            choices: buildNetworkChoices(!isMainnet),
        };
    }

    if (!agentInfo.exists || !agentInfo.unlocked) {
        return {
            content: isPt
                ? `🔐 Autorize primeiro a sessão da sua **Agent Wallet** para poder retirar fundos de volta para a Main Wallet.`
                : `🔐 Please authorize your **Agent Wallet** session first to withdraw funds back to your Main Wallet.`,
            action: { action: 'UI_AGENT_SETUP', payload: { mode: agentInfo.exists ? 'unlock' : 'create', network: activeNetwork } },
        };
    }

    if (!hasAgentFunds) {
        return {
            content: isPt
                ? `⚠️ Sua **Agent Wallet** não possui saldo útil disponível no momento para retirar.`
                : `⚠️ Your **Agent Wallet** currently has no usable funds available to withdraw.`,
            action: null,
        };
    }

    if (withdrawAll) {
        return {
            content: isPt
                ? `💸 **Retirada Completa da Agent Wallet:**`
                : `💸 **Withdraw All Agent Funds:**`,
            action: {
                action: 'UI_AGENT_WITHDRAW',
                payload: {
                    withdrawAll: true,
                    tokenSymbol: agentInfo.summary.funded[0]?.symbol || 'USDC',
                    amount: null,
                    summaryText: agentInfo.summary.plainText,
                    assets: agentInfo.summary.funded.map((a) => ({ symbol: a.symbol, formatted: a.formatted })),
                    network: activeNetwork,
                },
            },
        };
    }

    const parsedAmt = Number(amount || 0);
    const hasAmt = Number.isFinite(parsedAmt) && parsedAmt > 0;
    const normToken = tokenSymbol ? normalizeTokenSymbol(tokenSymbol) : (agentInfo.summary.funded.length === 1 && hasAmt ? agentInfo.summary.funded[0].symbol : null);

    const supportedTokens = getSupportedTokens(isMainnet);
    if (!normToken) {
        return {
            content: isPt
                ? `💸 Qual ativo deseja retirar da **Agent Wallet**? *(ou diga "tudo")*`
                : `💸 Which asset would you like to withdraw from your **Agent Wallet**? *(or say "all")*`,
            action: null,
            choices: [
                ...buildTokenChoices(supportedTokens, agentInfo.balances),
                { emoji: '💸', label: isPt ? 'Retirar Tudo' : 'Withdraw All', value: isPt ? 'tudo' : 'all', tone: 'blue' },
            ],
        };
    }

    const agentBal = getBalanceForToken(agentInfo.balances, normToken);
    const formattedAgentBal = formatBalanceForDisplay(agentBal, normToken);

    if (!hasAmt) {
        return buildAmountPromptResponse({
            mode: 'withdraw',
            tokenSymbol: normToken,
            fromLabel: 'Agent Wallet',
            toLabel: 'Main Wallet',
            balance: agentBal,
            walletSource: 'Agent Wallet',
            activeNetwork,
            extraChoices: agentInfo.summary.funded.length > 1
                ? [{ emoji: '💸', label: isPt ? 'Retirar Tudo' : 'Withdraw All', value: isPt ? 'tudo' : 'all', tone: 'blue' }]
                : [],
            isPt,
        });
    }

    if (parsedAmt > agentBal + 1e-12) {
        return {
            content: isPt
                ? `⚠️ A **Agent Wallet** tem **${formattedAgentBal} ${normToken}**, menor que **${parsedAmt} ${normToken}**.\n\n• Escolha um valor até **${formattedAgentBal} ${normToken}** ou clique abaixo para ajustar.`
                : `⚠️ Your **Agent Wallet** holds **${formattedAgentBal} ${normToken}**, which is less than **${parsedAmt} ${normToken}**.\n\n• Choose up to **${formattedAgentBal} ${normToken}** or click below to adjust.`,
            action: { action: 'UI_AGENT_WITHDRAW', payload: { tokenSymbol: normToken, amount: parsedAmt, withdrawAll: false, network: activeNetwork, openModalOnly: true } },
        };
    }

    return {
        content: isPt
            ? `💸 **Retirada da Agent Wallet:**`
            : `💸 **Agent Wallet Withdrawal:**`,
        action: { action: 'UI_AGENT_WITHDRAW', payload: { tokenSymbol: normToken, amount: parsedAmt, withdrawAll: false, network: activeNetwork } },
    };
}

export async function handleAgentChat(req, res) {
    try {
        const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
        const { messages: rawMessages, userAddress, networkName, chainId, usdcBalance, tokenBalances, externalBalances, agentWallet, isAutonomousMode, spendingLimit, remainingLimit } = body;

        if (!rawMessages || !Array.isArray(rawMessages)) {
            return res.status(400).json({ error: "Messages array is required." });
        }

        const messages = rawMessages.map((m) =>
            m?.role === 'user' && typeof m.content === 'string'
                ? { ...m, content: normalizeUserTypos(m.content) }
                : m
        );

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
        const formattedBalance = formatBalanceForDisplay(balances.USDC, 'USDC');
        const mainWalletSummary = getFundedAssetsSummary(balances, isMainnet);
        const balanceSummary = mainWalletSummary.plainText;
        const agentInfo = resolveAgentWalletContext(agentWallet, isMainnet);

        const isAutonomous = Boolean(isAutonomousMode);
        const lastUserMsg = messages.filter(m => m.role === 'user').pop()?.content || "";
        const prompt = lastUserMsg.trim().toLowerCase();
        const activeMessages = getActiveIntentMessages(messages);
        const selectedSourceWallet = findSelectedSourceWallet(activeMessages);
        const effectiveSourceWallet = (isAutonomous && isMainnet && agentInfo.unlocked) ? 'agent' : selectedSourceWallet;
        const swapChipBalances = (effectiveSourceWallet === 'agent') ? agentInfo.balances : balances;
        const capAmount = typeof remainingLimit === 'number' ? remainingLimit : (typeof spendingLimit === 'number' ? spendingLimit : 10);
        const formattedCap = capAmount.toFixed(2);
        const isPt = detectPortuguese(activeMessages.length > 0 ? activeMessages : messages);
        const hasLlmEngine = Boolean(process.env.OPENAI_API_KEY || process.env.GEMINI_API_KEY);

        const priorIntentMessages = activeMessages.length > 1 ? activeMessages.slice(0, -1) : [];
        const priorContext = findPreviousContext(priorIntentMessages, isTestnet);

        // 0. Quick Portfolio / Help Options / Supply Wallet / Inbound Bridge & Ambiguous Withdraw Clarifications
        const isHelpOptionsQuery = /\b(op[cç][oõ]es|opcoes|menu|ajuda|help|o\s+que\s+(?:voc[eê]\s+|vc\s+)?(?:faz|pode\s+fazer)|what\s+can\s+you\s+do|capabilities|comandos)\b/i.test(prompt)
            && !/\b(swap|troca|trocar|bridge|ponte|depositar|deposit|retirar|sacar|withdraw|abastecer|fund|saldo|saldos|balance|balances|fatura|invoice)\b/i.test(prompt);
        if (isHelpOptionsQuery) {
            const menuChoices = [
                { label: isPt ? 'Saldo' : 'Balances', value: isPt ? 'qual meu saldo' : 'show my balances', emoji: '📊', tone: 'emerald' },
                { label: 'Swap', value: isPt ? 'quero fazer um swap' : 'swap tokens', emoji: '🔄', tone: 'cyan' },
                { label: 'Bridge CCTP', value: isPt ? 'quero fazer bridge CCTP' : 'bridge USDC via CCTP', emoji: '🌉', tone: 'purple' },
                { label: 'Deposit', value: isPt ? 'fazer deposito na Agent Wallet' : 'deposit to Agent Wallet', emoji: '⬆️', tone: 'blue' },
                { label: isPt ? 'Fatura' : 'Invoice', value: isPt ? 'quero criar uma fatura' : 'create an invoice', emoji: '🧾', tone: 'amber' },
            ];
            return res.status(200).json({
                success: true,
                engine: "help_menu",
                message: {
                    role: "assistant",
                    content: isPt
                        ? `⚡ **Escolha o que deseja fazer:**`
                        : `⚡ **Choose what you'd like to do:**`,
                    choices: menuChoices,
                },
                action: null,
                choices: menuChoices,
            });
        }

        const isPortfolioQuery = /\b(saldo|saldos|sadlo|balance|balances|quanto\s+(?:eu\s+)?tenho|me\s+mostre\s+(?:o\s+)?saldo|show\s+(?:my\s+)?balances?|portfolio|portifolio|ambas(?:\s+as\s+carteiras)?|todas(?:\s+as\s+carteiras)?|both\s+wallets|all\s+wallets|carteira\s+principal)\b/i.test(prompt)
            && !/\b(swap|troca|trocar|bridge|ponte|depositar|deposit|retirar|sacar|withdraw|abastecer|fund)\b/i.test(prompt);
        if (isPortfolioQuery) {
            const pRes = buildPortfolioResponse({
                userAddress,
                balances,
                externalBalances: externalBalances || null,
                agentInfo,
                activeNetwork,
                activeChainId,
                isMainnet,
                isAutonomous,
                queryText: lastUserMsg,
                isPt,
            });
            return res.status(200).json({
                success: true,
                engine: "portfolio_stats",
                message: { role: "assistant", content: pRes.content, action: pRes.action, choices: pRes.choices || null },
                action: pRes.action,
                choices: pRes.choices || null,
            });
        }

        const isInboundPhrase = /\b(trazer\s+(?:usdc\s+)?de\s+outra\s+rede|bring\s+(?:usdc\s+)?from\s+another\s+network|de\s+outra\s+rede|from\s+other\s+networks?)\b/i.test(prompt);
        if (isInboundPhrase || (priorContext.type === 'inbound_bridge' && (extractDestinationFromText(lastUserMsg, isTestnet) || /^\d+(?:[.,]\d+)?$/.test(prompt)))) {
            const srcNet = extractDestinationFromText(lastUserMsg, isTestnet) || priorContext.sourceNetwork || null;
            const explicitAgentTarget = /\b(agent|agente)\b/i.test(prompt);
            const explicitMainTarget = /\b(main\s*wallet|carteira\s*principal|minha\s*main)\b/i.test(prompt);
            const inboundTarget = explicitAgentTarget ? 'agent' : (explicitMainTarget ? 'main' : (priorContext.targetWallet || 'main'));
            const inAmtMatch = lastUserMsg.match(/\b(\d+(?:[.,]\d+)?)\b/);
            let inAmt = inAmtMatch ? parseFloat(inAmtMatch[1].replace(',', '.')) : null;
            if (inAmt === 5042 || inAmt === 5042002 || !(inAmt > 0)) inAmt = null;
            if (!inAmt) inAmt = findPreviousBridgeAmount(priorIntentMessages);
            const inRes = buildInboundBridgeResponse({
                amount: inAmt,
                sourceNetwork: srcNet,
                targetWallet: inboundTarget,
                userAddress,
                externalBalances: externalBalances || null,
                agentInfo,
                activeNetwork,
                isTestnet,
                isPt,
            });
            return res.status(200).json({
                success: true,
                engine: "inbound_bridge",
                message: { role: "assistant", content: inRes.content, action: inRes.action, choices: inRes.choices || null },
                action: inRes.action,
                choices: inRes.choices || null,
            });
        }

        const isSupplyPhrase = /\b(abastecer|carregar|fund\b|top\s*up)\b/i.test(prompt)
            && !extractDestinationFromText(lastUserMsg, isTestnet)
            && !/\b(swap|troca|trocar|retirar|sacar|withdraw)\b/i.test(prompt);
        if (isSupplyPhrase) {
            const supTokMatch = prompt.match(/\b(usdc|udsc|uscd|eurc|eruc|usdt|cirbtc|cibtc|btc)\b/i);
            const tokHint = supTokMatch ? normalizeTokenSymbol(supTokMatch[1]) : null;
            const targetWalletHint = /\b(agent|agente)\b/i.test(prompt)
                ? 'agent'
                : /\b(main\s*wallet|principal|minha\s*main)\b/i.test(prompt)
                    ? 'main'
                    : null;
            const supRes = buildSupplyWalletResponse({
                tokenHint: tokHint,
                targetWallet: targetWalletHint,
                userAddress,
                mainBalances: balances,
                externalBalances: externalBalances || null,
                agentInfo,
                activeNetwork,
                isMainnet,
                isTestnet,
                isPt,
            });
            return res.status(200).json({
                success: true,
                engine: "clarify_supply_wallet",
                message: { role: "assistant", content: supRes.content, action: supRes.action, choices: supRes.choices || null },
                action: supRes.action,
                choices: supRes.choices || null,
            });
        }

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

        // 2. Follow-up Check: User sends ONLY an amount (optionally with unit, e.g. "15", "1,5 USDC", "1 EURC", "50 euro")
        const singleNumMatch = prompt.match(/^(?:troca|trocar|muda|mudar|swap|use|quero|muda pra|troca pra|gerar|criar|fatura|invoice)?\s*(\d+(?:[.,]\d+)?)\s*(usdc|udsc|uscd|eurc|eruc|cirbtc|cibtc|btc|usdt|dol|dolar|dólar|dolares|dólares|dollars|dollar|euro|euros|eur)?$/i);
        if (singleNumMatch) {
            const amount = parseFloat(singleNumMatch[1].replace(',', '.'));
            const explicitToken = normalizeTokenSymbol(singleNumMatch[2]);
            const prevContext = findPreviousContext(activeMessages, isTestnet);

            if (prevContext.type === 'agent_fund') {
                const fundRes = buildAgentFundResult({
                    amount,
                    tokenSymbol: explicitToken || prevContext.token || null,
                    mainBalances: balances,
                    agentInfo,
                    userAddress,
                    activeNetwork,
                    isMainnet,
                    isPt,
                });
                return res.status(200).json({
                    success: true,
                    engine: "followup_agent_fund",
                    message: { role: "assistant", content: fundRes.content, action: fundRes.action },
                    action: fundRes.action,
                });
            } else if (prevContext.type === 'agent_withdraw') {
                const wRes = buildAgentWithdrawResult({
                    amount,
                    tokenSymbol: explicitToken || prevContext.token || null,
                    withdrawAll: false,
                    targetWalletExplicit: true,
                    agentInfo,
                    mainBalances: balances,
                    activeNetwork,
                    isMainnet,
                    isPt,
                });
                return res.status(200).json({
                    success: true,
                    engine: "followup_agent_withdraw",
                    message: { role: "assistant", content: wRes.content, action: wRes.action },
                    action: wRes.action,
                });
            } else if (prevContext.type === 'invoice') {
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
                    const bridgeRes = buildBridgeActionResult({ amount, destination: prevContext.destination, activeNetwork, isAutonomous, capAmount, formattedCap, sourceWallet: effectiveSourceWallet, isPt });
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
                    const netChoices = buildNetworkChoices(isTestnet, '', effectiveSourceWallet === 'agent' ? null : (externalBalances || null));
                    return res.status(200).json({
                        success: true,
                        engine: "ask_destination",
                        message: {
                            role: "assistant",
                            content: isPt
                                ? `🌉 **Bridge CCTP:** para qual rede deseja enviar **${amount} USDC**?`
                                : `🌉 Which network do you want to **bridge ${amount} USDC** to?`,
                            choices: netChoices,
                        },
                        action: null,
                        choices: netChoices,
                    });
                }
            } else {
                const prevTokens = findPreviousSwapTokens(activeMessages, isMainnet);
                const from = explicitToken || prevTokens.from;
                const to = prevTokens.to && prevTokens.to !== from ? prevTokens.to : null;

                if (from && to) {
                    const swapRes = await buildSwapActionResult({ amount, from, to, activeNetwork, isAutonomous, capAmount, formattedCap, sourceWallet: effectiveSourceWallet, isPt });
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
                                ? `🔄 Para qual ativo deseja trocar **${amount} ${from}**?`
                                : `🔄 Which token would you like to receive for **${amount} ${from}**?`,
                            choices: buildTokenChoices(destChoices, swapChipBalances),
                        },
                        action: null,
                        choices: buildTokenChoices(destChoices, swapChipBalances),
                    });
                } else if (!from && to) {
                    const srcChoices = supportedTokens.filter(t => t !== to);
                    return res.status(200).json({
                        success: true,
                        engine: "ask_swap_source",
                        message: {
                            role: "assistant",
                            content: isPt
                                ? `🔄 Qual token quer usar para receber **${to}** (valor: **${amount}**)?`
                                : `🔄 Which token would you like to swap to receive **${to}** (amount: **${amount}**)?`,
                            choices: buildTokenChoices(srcChoices, swapChipBalances),
                        },
                        action: null,
                        choices: buildTokenChoices(srcChoices, swapChipBalances),
                    });
                } else {
                    const pairChoices = buildTokenChoices(supportedTokens, swapChipBalances);
                    return res.status(200).json({
                        success: true,
                        engine: "ask_swap_pair",
                        message: {
                            role: "assistant",
                            content: isPt
                                ? `🔄 Para esse valor de **${amount}**, qual token quer trocar e qual quer receber?`
                                : `🔄 For an amount of **${amount}**, which token do you want to swap and which one to receive?`,
                            choices: pairChoices,
                        },
                        action: null,
                        choices: pairChoices,
                    });
                }
            }
        }

        // 2.2. Follow-up Check: User asks for max / all ("o maximo", "max", "tudo", "all")
        const normalizedMaxPrompt = prompt.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
        const isMaxFollowUp = /^(?:(?:o\s+)?maximo|max|tudo|todo|toda|all|100%|trocar\s+tudo|swap\s+(?:tudo|all|max)|bridge\s+(?:tudo|all|max))$/.test(normalizedMaxPrompt);
        if (isMaxFollowUp) {
            const prevContext = findPreviousContext(activeMessages, isTestnet);
            const floorAssetBal = (rawVal, sym) => {
                const factor = sym === 'cirBTC' ? 100000000 : 100;
                const floored = Math.floor((Number(rawVal || 0) + 1e-12) * factor) / factor;
                return floored > 0 ? floored : 0;
            };

            if (prevContext.type === 'agent_withdraw') {
                const tok = prevContext.token || null;
                const rawBal = tok ? Number(agentInfo?.balances?.[tok] ?? 0) : 0;
                const amt = tok ? floorAssetBal(rawBal, tok) : null;
                const wRes = buildAgentWithdrawResult({
                    amount: amt,
                    tokenSymbol: tok,
                    withdrawAll: !tok,
                    targetWalletExplicit: true,
                    agentInfo,
                    mainBalances: balances,
                    activeNetwork,
                    isMainnet,
                    isPt,
                });
                return res.status(200).json({
                    success: true,
                    engine: "followup_max_withdraw",
                    message: { role: "assistant", content: wRes.content, action: wRes.action, choices: wRes.choices || null },
                    action: wRes.action,
                    choices: wRes.choices || null,
                });
            }

            if (prevContext.type === 'agent_fund') {
                const tok = prevContext.token || null;
                const amt = tok ? floorAssetBal(balances?.[tok], tok) : null;
                const fRes = buildAgentFundResult({
                    amount: amt,
                    tokenSymbol: tok,
                    mainBalances: balances,
                    agentInfo,
                    userAddress,
                    activeNetwork,
                    isMainnet,
                    isPt,
                });
                return res.status(200).json({
                    success: true,
                    engine: "followup_max_deposit",
                    message: { role: "assistant", content: fRes.content, action: fRes.action, choices: fRes.choices || null },
                    action: fRes.action,
                    choices: fRes.choices || null,
                });
            }

            if (prevContext.type === 'bridge') {
                const { balance: maxUsdc, walletSource } = resolveOpSourceBalance({
                    tokenSymbol: 'USDC',
                    mainBalances: balances,
                    agentInfo,
                    isAutonomous,
                    isMainnet,
                });
                const usableUsdc = floorAssetBal(maxUsdc, 'USDC');
                if (usableUsdc <= 0) {
                    const mainUsdc = floorAssetBal(balances.USDC, 'USDC');
                    const extraDepositChip = walletSource === 'Agent Wallet' && mainUsdc > 0
                        ? [{ label: 'Deposit USDC', value: isPt ? 'depositar USDC na agent wallet' : 'deposit USDC to agent wallet', emoji: '⬆️', tone: 'emerald' }]
                        : null;
                    return res.status(200).json({
                        success: true,
                        engine: "insufficient_source_max",
                        message: {
                            role: "assistant",
                            content: isPt
                                ? `⚠️ Sua **${walletSource}** está com **0.00 USDC** disponíveis para bridge.${walletSource === 'Agent Wallet' && mainUsdc > 0 ? ` *(Você tem **${formatBalanceForDisplay(mainUsdc, 'USDC')} USDC** na Main Wallet.)*` : ''}`
                                : `⚠️ Your **${walletSource}** currently has **0.00 USDC** available to bridge.${walletSource === 'Agent Wallet' && mainUsdc > 0 ? ` *(You have **${formatBalanceForDisplay(mainUsdc, 'USDC')} USDC** in your Main Wallet.)*` : ''}`,
                            choices: extraDepositChip,
                        },
                        action: null,
                        choices: extraDepositChip,
                    });
                }
                if (prevContext.destination) {
                    const bRes = buildBridgeActionResult({ amount: usableUsdc, destination: prevContext.destination, activeNetwork, isAutonomous, capAmount, formattedCap, sourceWallet: effectiveSourceWallet, isPt });
                    return res.status(200).json({
                        success: true,
                        engine: "followup_max_bridge",
                        message: { role: "assistant", content: bRes.content, action: bRes.action },
                        action: bRes.action,
                    });
                }
                const netChoices = buildNetworkChoices(isTestnet, '', effectiveSourceWallet === 'agent' ? null : (externalBalances || null));
                return res.status(200).json({
                    success: true,
                    engine: "ask_destination",
                    message: {
                        role: "assistant",
                        content: isPt ? `🌉 **Bridge CCTP:** para qual rede deseja enviar **${usableUsdc} USDC**?` : `🌉 Which network do you want to **bridge ${usableUsdc} USDC** to?`,
                        choices: netChoices,
                    },
                    action: effectiveSourceWallet ? { action: 'UI_WALLET_CONTEXT', payload: { sourceWallet: effectiveSourceWallet } } : null,
                    choices: netChoices,
                });
            }

            const { from, to } = findPreviousSwapTokens(activeMessages, isMainnet);
            if (from && to) {
                const { balance: maxBal, walletSource } = resolveOpSourceBalance({
                    tokenSymbol: from,
                    mainBalances: balances,
                    agentInfo,
                    isAutonomous,
                    isMainnet,
                    sourceWallet: effectiveSourceWallet,
                });
                const usableAmt = floorAssetBal(maxBal, from);
                if (usableAmt <= 0) {
                    const mainTok = floorAssetBal(balances?.[from], from);
                    const formattedZero = formatBalanceForDisplay(0, from);
                    const depositChip = walletSource === 'Agent Wallet' && mainTok > 0
                        ? [{ label: `Deposit ${from}`, value: isPt ? `depositar ${from} na agent wallet` : `deposit ${from} to agent wallet`, emoji: '⬆️', tone: 'emerald' }]
                        : null;
                    return res.status(200).json({
                        success: true,
                        engine: "insufficient_source_max",
                        message: {
                            role: "assistant",
                            content: isPt
                                ? `⚠️ Sua **${walletSource}** tem **${formattedZero} ${from}** para swap autônomo.${walletSource === 'Agent Wallet' && mainTok > 0 ? `\n\nVocê tem **${formatBalanceForDisplay(mainTok, from)} ${from}** na **Main Wallet** — deposite na Agent Wallet ou mude para **Copilot**.` : ''}`
                                : `⚠️ Your **${walletSource}** holds **${formattedZero} ${from}** for autonomous swaps.${walletSource === 'Agent Wallet' && mainTok > 0 ? `\n\nYou have **${formatBalanceForDisplay(mainTok, from)} ${from}** in your **Main Wallet** — deposit to Agent Wallet or switch to **Copilot**.` : ''}`,
                            choices: depositChip,
                        },
                        action: null,
                        choices: depositChip,
                    });
                }
                const sRes = await buildSwapActionResult({ amount: usableAmt, from, to, activeNetwork, isAutonomous, capAmount, formattedCap, sourceWallet: effectiveSourceWallet, isPt });
                return res.status(200).json({
                    success: true,
                    engine: "followup_max_swap",
                    message: { role: "assistant", content: sRes.content, action: sRes.action },
                    action: sRes.action,
                });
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
            if (explicitInvoiceIntent) {
                const invChoices = buildTokenChoices(['USDC', 'EURC']);
                return res.status(200).json({
                    success: true,
                    engine: "ask_invoice_start",
                    message: {
                        role: "assistant",
                        content: isPt
                            ? `🧾 **Nova Fatura B2B (${activeNetwork}):**\nEscolha a moeda ou informe valor e cliente *(ex: "50 USDC para Acme")*:`
                            : `🧾 **New B2B Invoice (${activeNetwork}):**\nPick a currency or enter amount & client *(e.g. "50 USDC for Acme")*:`,
                        choices: invChoices,
                    },
                    action: null,
                    choices: invChoices,
                });
            }
        }

        // 2.8. Handle reply to Copilot Wallet Choice prompt ("Main Wallet" / "Agent Wallet")
        const prevAssistantMsg = [...priorIntentMessages].reverse().find(m => m.role === 'assistant') || null;
        if (prevAssistantMsg?.action?.action === 'UI_WALLET_CHOICE' && effectiveSourceWallet) {
            const wp = prevAssistantMsg.action.payload || {};
            const chosenWalletBalSrc = effectiveSourceWallet === 'agent' ? agentInfo.balances : balances;
            if (wp.mode === 'bridge') {
                if (wp.amount && wp.destination) {
                    const bRes = buildBridgeActionResult({
                        amount: wp.amount,
                        destination: wp.destination,
                        activeNetwork,
                        isAutonomous,
                        capAmount,
                        formattedCap,
                        sourceWallet: effectiveSourceWallet,
                        isPt,
                    });
                    return res.status(200).json({
                        success: true,
                        engine: "wallet_choice_bridge",
                        message: { role: "assistant", content: bRes.content, action: bRes.action },
                        action: bRes.action,
                    });
                }
                if (wp.destination) {
                    const { balance: srcUsdcBal, walletSource } = resolveOpSourceBalance({
                        tokenSymbol: 'USDC',
                        mainBalances: balances,
                        agentInfo,
                        isAutonomous,
                        isMainnet,
                        sourceWallet: effectiveSourceWallet,
                    });
                    const amtRes = buildAmountPromptResponse({
                        mode: 'bridge',
                        tokenSymbol: 'USDC',
                        fromLabel: activeNetwork,
                        toLabel: wp.destination,
                        balance: srcUsdcBal,
                        walletSource,
                        activeNetwork,
                        isPt,
                    });
                    return res.status(200).json({
                        success: true,
                        engine: "ask_bridge_amount",
                        message: { role: "assistant", content: amtRes.content, action: amtRes.action, choices: amtRes.choices },
                        action: amtRes.action,
                        choices: amtRes.choices,
                    });
                }
                const bridgeNetChoices = buildNetworkChoices(isTestnet, '', effectiveSourceWallet === 'agent' ? null : (externalBalances || null));
                return res.status(200).json({
                    success: true,
                    engine: "guided_bridge_start",
                    message: {
                        role: "assistant",
                        content: wp.amount
                            ? (isPt ? `🌉 **Bridge CCTP:** para qual rede deseja enviar **${wp.amount} USDC**?` : `🌉 Which network do you want to **bridge ${wp.amount} USDC** to?`)
                            : (isPt ? `🌉 **Bridge CCTP:** para qual rede deseja enviar **USDC**?` : `🌉 Which network do you want to **bridge USDC** to via CCTP?`),
                        choices: bridgeNetChoices,
                    },
                    action: { action: 'UI_WALLET_CONTEXT', payload: { sourceWallet: effectiveSourceWallet } },
                    choices: bridgeNetChoices,
                });
            }

            if (wp.amount && wp.from && wp.to && wp.from !== wp.to) {
                const sRes = await buildSwapActionResult({
                    amount: wp.amount,
                    from: wp.from,
                    to: wp.to,
                    activeNetwork,
                    isAutonomous,
                    capAmount,
                    formattedCap,
                    sourceWallet: effectiveSourceWallet,
                    isPt,
                });
                return res.status(200).json({
                    success: true,
                    engine: "wallet_choice_swap",
                    message: { role: "assistant", content: sRes.content, action: sRes.action },
                    action: sRes.action,
                });
            }
            if (wp.from && wp.to && wp.from !== wp.to) {
                const { balance: srcSwapBal, walletSource } = resolveOpSourceBalance({
                    tokenSymbol: wp.from,
                    mainBalances: balances,
                    agentInfo,
                    isAutonomous,
                    isMainnet,
                    sourceWallet: effectiveSourceWallet,
                });
                const amtRes = buildAmountPromptResponse({
                    mode: 'swap',
                    tokenSymbol: wp.from,
                    fromLabel: wp.from,
                    toLabel: wp.to,
                    balance: srcSwapBal,
                    walletSource,
                    activeNetwork,
                    isPt,
                });
                return res.status(200).json({
                    success: true,
                    engine: "ask_swap_amount",
                    message: { role: "assistant", content: amtRes.content, action: amtRes.action, choices: amtRes.choices },
                    action: amtRes.action,
                    choices: amtRes.choices,
                });
            }
            if (wp.from) {
                const targetChoices = buildTokenChoices(
                    supportedTokens.filter(t => t !== wp.from),
                    chosenWalletBalSrc,
                    isPt ? `trocar ${wp.from} por` : `swap ${wp.from} for`
                );
                return res.status(200).json({
                    success: true,
                    engine: "ask_swap_target",
                    message: {
                        role: "assistant",
                        content: isPt ? `🔄 Para qual ativo deseja trocar **${wp.from}**?` : `🔄 Which asset do you want to receive for **${wp.from}**?`,
                        choices: targetChoices,
                    },
                    action: { action: 'UI_WALLET_CONTEXT', payload: { sourceWallet: effectiveSourceWallet } },
                    choices: targetChoices,
                });
            }
            const startSwapChoices = buildTokenChoices(supportedTokens, chosenWalletBalSrc, isPt ? 'de' : 'from');
            return res.status(200).json({
                success: true,
                engine: "guided_swap_start",
                message: {
                    role: "assistant",
                    content: isPt
                        ? `🔄 Qual ativo você quer **trocar** na **${effectiveSourceWallet === 'agent' ? 'Agent Wallet' : 'Main Wallet'}**?`
                        : `🔄 Which token do you want to **swap** from your **${effectiveSourceWallet === 'agent' ? 'Agent Wallet' : 'Main Wallet'}**?`,
                    choices: startSwapChoices,
                },
                action: { action: 'UI_WALLET_CONTEXT', payload: { sourceWallet: effectiveSourceWallet } },
                choices: startSwapChoices,
            });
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
            if (shouldAskCopilotWallet({ isAutonomous, isMainnet, opType: 'bridge', agentInfo, sourceWallet: effectiveSourceWallet })) {
                const wc = buildCopilotWalletChoiceResponse({
                    opType: 'bridge',
                    amount: bridgeAmount,
                    destination: destMatch,
                    mainSummary: mainWalletSummary,
                    agentInfo,
                    isPt,
                });
                return res.status(200).json({
                    success: true,
                    engine: "ask_copilot_wallet",
                    message: { role: "assistant", content: wc.content, action: wc.action, choices: wc.choices },
                    action: wc.action,
                    choices: wc.choices,
                });
            }
            if (bridgeAmount) {
                const bridgeRes = buildBridgeActionResult({ amount: bridgeAmount, destination: destMatch, activeNetwork, isAutonomous, capAmount, formattedCap, sourceWallet: effectiveSourceWallet, isPt });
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
                const { balance: srcUsdcBal, walletSource } = resolveOpSourceBalance({
                    tokenSymbol: 'USDC',
                    mainBalances: balances,
                    agentInfo,
                    isAutonomous,
                    isMainnet,
                    sourceWallet: effectiveSourceWallet,
                });
                const amtRes = buildAmountPromptResponse({
                    mode: 'bridge',
                    tokenSymbol: 'USDC',
                    fromLabel: activeNetwork,
                    toLabel: destMatch,
                    balance: srcUsdcBal,
                    walletSource,
                    activeNetwork,
                    isPt,
                });
                return res.status(200).json({
                    success: true,
                    engine: "ask_bridge_amount",
                    message: { role: "assistant", content: amtRes.content, action: amtRes.action, choices: amtRes.choices },
                    action: amtRes.action,
                    choices: amtRes.choices,
                });
            }
        }

        // 4. Follow-up Check: Explicit swap pair or token reply (without guessing USDC as source!)
        const pairInLastMsg = extractSwapPair(lastUserMsg, isMainnet);
        const amountInLastMsgMatch = lastUserMsg.match(/\b(\d+(?:[.,]\d+)?)\b/);
        const amountInLastMsg = amountInLastMsgMatch ? parseFloat(amountInLastMsgMatch[1].replace(',', '.')) : null;
        if (pairInLastMsg) {
            const swapAmt = amountInLastMsg || findPreviousAmount(activeMessages);
            if (shouldAskCopilotWallet({ isAutonomous, isMainnet, opType: 'swap', agentInfo, sourceWallet: effectiveSourceWallet })) {
                const wc = buildCopilotWalletChoiceResponse({
                    opType: 'swap',
                    amount: swapAmt || null,
                    from: pairInLastMsg.from,
                    to: pairInLastMsg.to,
                    mainSummary: mainWalletSummary,
                    agentInfo,
                    isPt,
                });
                return res.status(200).json({
                    success: true,
                    engine: "ask_copilot_wallet",
                    message: { role: "assistant", content: wc.content, action: wc.action, choices: wc.choices },
                    action: wc.action,
                    choices: wc.choices,
                });
            }
            if (swapAmt) {
                const swapRes = await buildSwapActionResult({
                    amount: swapAmt,
                    from: pairInLastMsg.from,
                    to: pairInLastMsg.to,
                    activeNetwork,
                    isAutonomous,
                    capAmount,
                    formattedCap,
                    sourceWallet: effectiveSourceWallet,
                    isPt
                });
                return res.status(200).json({
                    success: true,
                    engine: "followup_swap_pair",
                    message: { role: "assistant", content: swapRes.content, action: swapRes.action },
                    action: swapRes.action
                });
            }
            const { balance: srcSwapBal, walletSource } = resolveOpSourceBalance({
                tokenSymbol: pairInLastMsg.from,
                mainBalances: balances,
                agentInfo,
                isAutonomous,
                isMainnet,
                sourceWallet: effectiveSourceWallet,
            });
            const amtRes = buildAmountPromptResponse({
                mode: 'swap',
                tokenSymbol: pairInLastMsg.from,
                fromLabel: pairInLastMsg.from,
                toLabel: pairInLastMsg.to,
                balance: srcSwapBal,
                walletSource,
                activeNetwork,
                isPt,
            });
            return res.status(200).json({
                success: true,
                engine: "ask_swap_amount",
                message: { role: "assistant", content: amtRes.content, action: amtRes.action, choices: amtRes.choices },
                action: amtRes.action,
                choices: amtRes.choices,
            });
        }

        const explicitToToken = extractToTokenPreposition(lastUserMsg, isMainnet);
        const explicitFromToken = extractFromTokenPreposition(lastUserMsg, isMainnet);
        const bareToken = extractBareSingleToken(lastUserMsg);
        const prevTokens = findPreviousSwapTokens(activeMessages, isMainnet);

        const isNonSwapActionMsg = /\b(depositar|dep[oó]sito|deposit|add\s*funds|adicionar\s*fundos|colocar\s+saldo|mandar\s+saldo|retirar|sacar|saque|withdraw|resgatar|devolver|tirar|bridge|ponte|cctp|abastecer|carregar|recarregar|fund\b|top\s*up)\b/i.test(lastUserMsg);
        if (!isNonSwapActionMsg && (explicitToToken || explicitFromToken || (!hasAmountInMsg && bareToken))) {
            const prevContext = findPreviousContext(priorIntentMessages, isTestnet);
            if (prevContext.type !== 'bridge' && prevContext.type !== 'inbound_bridge' && prevContext.type !== 'invoice' && prevContext.type !== 'agent_fund' && prevContext.type !== 'agent_withdraw') {
                let resolvedFrom = explicitFromToken || prevTokens.from;
                let resolvedTo = explicitToToken || null;

                if (!resolvedTo && bareToken) {
                    if (prevTokens.from && bareToken !== prevTokens.from) {
                        resolvedTo = bareToken;
                    } else if (prevTokens.to && bareToken !== prevTokens.to) {
                        resolvedFrom = bareToken;
                        resolvedTo = prevTokens.to;
                    } else {
                        const targetChoices = buildTokenChoices(
                            supportedTokens.filter(t => t !== bareToken),
                            swapChipBalances,
                            isPt ? `trocar ${bareToken} por` : `swap ${bareToken} for`
                        );
                        return res.status(200).json({
                            success: true,
                            engine: "clarify_swap_direction",
                            message: {
                                role: "assistant",
                                content: isPt
                                    ? `🔄 Quer **trocar ${bareToken}** por qual ativo?`
                                    : `🔄 Which asset do you want to receive for **${bareToken}**?`,
                                choices: targetChoices,
                            },
                            action: null,
                            choices: targetChoices,
                        });
                    }
                }

                if (resolvedFrom && resolvedTo && resolvedFrom !== resolvedTo) {
                    const swapAmount = amountInLastMsg || findPreviousAmount(activeMessages);
                    if (swapAmount) {
                        const swapRes = await buildSwapActionResult({
                            amount: swapAmount,
                            from: resolvedFrom,
                            to: resolvedTo,
                            activeNetwork,
                            isAutonomous,
                            capAmount,
                            formattedCap,
                            sourceWallet: effectiveSourceWallet,
                            isPt
                        });
                        return res.status(200).json({
                            success: true,
                            engine: "followup_swap_token",
                            message: { role: "assistant", content: swapRes.content, action: swapRes.action },
                            action: swapRes.action
                        });
                    }
                    const { balance: srcSwapBal, walletSource } = resolveOpSourceBalance({
                        tokenSymbol: resolvedFrom,
                        mainBalances: balances,
                        agentInfo,
                        isAutonomous,
                        isMainnet,
                        sourceWallet: effectiveSourceWallet,
                    });
                    const amtRes = buildAmountPromptResponse({
                        mode: 'swap',
                        tokenSymbol: resolvedFrom,
                        fromLabel: resolvedFrom,
                        toLabel: resolvedTo,
                        balance: srcSwapBal,
                        walletSource,
                        activeNetwork,
                        isPt,
                    });
                    return res.status(200).json({
                        success: true,
                        engine: "ask_swap_amount",
                        message: { role: "assistant", content: amtRes.content, action: amtRes.action, choices: amtRes.choices },
                        action: amtRes.action,
                        choices: amtRes.choices,
                    });
                } else if (resolvedTo && !resolvedFrom) {
                    const srcTokenChoices = buildTokenChoices(
                        supportedTokens.filter(t => t !== resolvedTo),
                        swapChipBalances,
                        isPt ? `de` : `from`
                    );
                    return res.status(200).json({
                        success: true,
                        engine: "ask_swap_source",
                        message: {
                            role: "assistant",
                            content: isPt
                                ? `🔄 Qual token deseja usar para receber **${resolvedTo}**?`
                                : `🔄 Which token do you want to swap to receive **${resolvedTo}**?`,
                            choices: srcTokenChoices,
                        },
                        action: null,
                        choices: srcTokenChoices,
                    });
                } else if (resolvedFrom && !resolvedTo) {
                    const dstTokenChoices = buildTokenChoices(
                        supportedTokens.filter(t => t !== resolvedFrom),
                        swapChipBalances,
                        isPt ? `para` : `to`
                    );
                    return res.status(200).json({
                        success: true,
                        engine: "ask_swap_target",
                        message: {
                            role: "assistant",
                            content: isPt
                                ? `🔄 Para qual ativo quer trocar **${resolvedFrom}**?`
                                : `🔄 Which asset do you want to receive for **${resolvedFrom}**?`,
                            choices: dstTokenChoices,
                        },
                        action: null,
                        choices: dstTokenChoices,
                    });
                }
            }
        }

        // 4.5. Guided Visual Flows (always show asset/network chips in Copilot & Autonomous before falling back to LLM)
        if (/\b(?:depositar|dep[oó]sito|deposit|add\s*funds|adicionar\s*fundos|colocar\s+saldo|mandar\s+saldo)\b/i.test(prompt)
            && !/\b(?:swap|troca|trocar|bridge|ponte|cctp)\b/i.test(prompt)) {
            const tokMatch = prompt.match(/\b(usdc|udsc|uscd|eurc|eruc|usdt|cirbtc|cibtc|btc)\b/i);
            const tokHint = tokMatch ? normalizeTokenSymbol(tokMatch[1]) : null;
            const fundRes = buildAgentFundResult({
                amount: amountInLastMsg && amountInLastMsg > 0 && amountInLastMsg !== 5042 && amountInLastMsg !== 5042002 ? amountInLastMsg : null,
                tokenSymbol: tokHint,
                mainBalances: balances,
                agentInfo,
                userAddress,
                activeNetwork,
                isMainnet,
                isPt,
            });
            return res.status(200).json({
                success: true,
                engine: "guided_agent_fund",
                message: { role: "assistant", content: fundRes.content, action: fundRes.action || null, choices: fundRes.choices || null },
                action: fundRes.action || null,
                choices: fundRes.choices || null,
            });
        }

        if (/\b(?:retirar|sacar|saque|withdraw|resgatar|devolver)\b/i.test(prompt)
            && !/\b(?:swap|troca|trocar)\b/i.test(prompt)) {
            const tokMatch = prompt.match(/\b(usdc|udsc|uscd|eurc|eruc|usdt|cirbtc|cibtc|btc)\b/i);
            const tokHint = tokMatch ? normalizeTokenSymbol(tokMatch[1]) : null;
            const isAll = /\b(tudo|todos|all|total|100%|zerar|esvaziar)\b/i.test(prompt);
            const isAgentEx = isAll || /\b(agent|agente|volta|de\s+volta|para\s+(?:a\s+)?main|from\s+agent)\b/i.test(prompt);
            const wdRes = buildAgentWithdrawResult({
                amount: amountInLastMsg && amountInLastMsg > 0 && amountInLastMsg !== 5042 && amountInLastMsg !== 5042002 ? amountInLastMsg : null,
                tokenSymbol: tokHint,
                withdrawAll: isAll,
                targetWalletExplicit: isAgentEx,
                agentInfo,
                mainBalances: balances,
                activeNetwork,
                isMainnet,
                isPt,
            });
            return res.status(200).json({
                success: true,
                engine: "guided_agent_withdraw",
                message: { role: "assistant", content: wdRes.content, action: wdRes.action || null, choices: wdRes.choices || null },
                action: wdRes.action || null,
                choices: wdRes.choices || null,
            });
        }

        if (/\b(?:swap|trade|troca|trocar)\b/i.test(prompt) && !isNonSwapActionMsg) {
            const tokMatch = prompt.match(/\b(usdc|udsc|uscd|eurc|eruc|usdt|cirbtc|cibtc|btc)\b/i);
            const mentionedTok = tokMatch ? normalizeTokenSymbol(tokMatch[1]) : null;
            const swapAmtInPrompt = amountInLastMsg && amountInLastMsg > 0 && amountInLastMsg !== 5042 && amountInLastMsg !== 5042002 ? amountInLastMsg : null;
            if (shouldAskCopilotWallet({ isAutonomous, isMainnet, opType: 'swap', agentInfo, sourceWallet: effectiveSourceWallet })) {
                const wc = buildCopilotWalletChoiceResponse({
                    opType: 'swap',
                    amount: swapAmtInPrompt,
                    from: mentionedTok,
                    mainSummary: mainWalletSummary,
                    agentInfo,
                    isPt,
                });
                return res.status(200).json({
                    success: true,
                    engine: "ask_copilot_wallet",
                    message: { role: "assistant", content: wc.content, action: wc.action, choices: wc.choices },
                    action: wc.action,
                    choices: wc.choices,
                });
            }
            if (mentionedTok && swapAmtInPrompt) {
                const targetChoices = buildTokenChoices(supportedTokens.filter(t => t !== mentionedTok), swapChipBalances);
                return res.status(200).json({
                    success: true,
                    engine: "ask_swap_target",
                    message: {
                        role: "assistant",
                        content: isPt
                            ? `🔄 Para qual ativo deseja trocar **${swapAmtInPrompt} ${mentionedTok}**?`
                            : `🔄 Which token would you like to receive for **${swapAmtInPrompt} ${mentionedTok}**?`,
                        choices: targetChoices,
                    },
                    action: effectiveSourceWallet ? { action: 'UI_WALLET_CONTEXT', payload: { sourceWallet: effectiveSourceWallet } } : null,
                    choices: targetChoices,
                });
            }
            if (mentionedTok) {
                const targetChoices = buildTokenChoices(
                    supportedTokens.filter(t => t !== mentionedTok),
                    swapChipBalances,
                    isPt ? `trocar ${mentionedTok} por` : `swap ${mentionedTok} for`
                );
                return res.status(200).json({
                    success: true,
                    engine: "ask_swap_target",
                    message: {
                        role: "assistant",
                        content: isPt
                            ? `🔄 Para qual ativo deseja trocar **${mentionedTok}**?`
                            : `🔄 Which asset do you want to receive for **${mentionedTok}**?`,
                        choices: targetChoices,
                    },
                    action: effectiveSourceWallet ? { action: 'UI_WALLET_CONTEXT', payload: { sourceWallet: effectiveSourceWallet } } : null,
                    choices: targetChoices,
                });
            }
            const startSwapChoices = buildTokenChoices(supportedTokens, swapChipBalances, isPt ? 'de' : 'from');
            return res.status(200).json({
                success: true,
                engine: "guided_swap_start",
                message: {
                    role: "assistant",
                    content: isPt
                        ? `🔄 Qual ativo você quer **trocar** na **${activeNetwork}**?`
                        : `🔄 Which token do you want to **swap** on **${activeNetwork}**?`,
                    choices: startSwapChoices,
                },
                action: effectiveSourceWallet ? { action: 'UI_WALLET_CONTEXT', payload: { sourceWallet: effectiveSourceWallet } } : null,
                choices: startSwapChoices,
            });
        }

        if (/\b(?:bridge|cctp|ponte)\b/i.test(prompt)) {
            const hasBridgeAmt = amountInLastMsg && amountInLastMsg > 0 && amountInLastMsg !== 5042 && amountInLastMsg !== 5042002;
            if (shouldAskCopilotWallet({ isAutonomous, isMainnet, opType: 'bridge', agentInfo, sourceWallet: effectiveSourceWallet })) {
                const wc = buildCopilotWalletChoiceResponse({
                    opType: 'bridge',
                    amount: hasBridgeAmt ? amountInLastMsg : null,
                    mainSummary: mainWalletSummary,
                    agentInfo,
                    isPt,
                });
                return res.status(200).json({
                    success: true,
                    engine: "ask_copilot_wallet",
                    message: { role: "assistant", content: wc.content, action: wc.action, choices: wc.choices },
                    action: wc.action,
                    choices: wc.choices,
                });
            }
            const bridgeNetChoices = buildNetworkChoices(isTestnet, '', effectiveSourceWallet === 'agent' ? null : (externalBalances || null));
            return res.status(200).json({
                success: true,
                engine: "guided_bridge_start",
                message: {
                    role: "assistant",
                    content: hasBridgeAmt
                        ? (isPt
                            ? `🌉 **Bridge CCTP:** para qual rede deseja enviar **${amountInLastMsg} USDC**?`
                            : `🌉 Which network do you want to **bridge ${amountInLastMsg} USDC** to?`)
                        : (isPt
                            ? `🌉 **Bridge CCTP:** para qual rede deseja enviar **USDC**?`
                            : `🌉 Which network do you want to **bridge USDC** to via CCTP?`),
                    choices: bridgeNetChoices,
                },
                action: effectiveSourceWallet ? { action: 'UI_WALLET_CONTEXT', payload: { sourceWallet: effectiveSourceWallet } } : null,
                choices: bridgeNetChoices,
            });
        }

        // 5. TIER 1: OpenAI API (gpt-4o-mini)
        if (process.env.OPENAI_API_KEY) {
            try {
                const openaiResult = await callOpenAIEngine(messages, userAddress, activeNetwork, activeChainId, formattedBalance, balances, balanceSummary, agentInfo, isAutonomous, capAmount, formattedCap, externalBalances || null);
                return res.status(200).json({
                    success: true,
                    engine: "aura-core",
                    message: {
                        role: "assistant",
                        content: openaiResult.content,
                        action: openaiResult.action,
                        choices: openaiResult.choices || null
                    },
                    action: openaiResult.action,
                    choices: openaiResult.choices || null
                });
            } catch (openaiErr) {
                console.warn("[Aura AI] OpenAI API failed, falling back to Gemini:", openaiErr.message);
            }
        }

        // 6. TIER 2: Google Gemini API (gemini-1.5-flash)
        if (process.env.GEMINI_API_KEY) {
            try {
                const geminiResult = await callGeminiEngine(messages, userAddress, activeNetwork, activeChainId, formattedBalance, balances, balanceSummary, agentInfo, isAutonomous, capAmount, formattedCap, externalBalances || null);
                return res.status(200).json({
                    success: true,
                    engine: "aura-core",
                    message: {
                        role: "assistant",
                        content: geminiResult.content,
                        action: geminiResult.action,
                        choices: geminiResult.choices || null
                    },
                    action: geminiResult.action,
                    choices: geminiResult.choices || null
                });
            } catch (geminiErr) {
                console.warn("[Aura AI] Gemini API failed:", geminiErr.message);
            }
        }

        // 7. TIER 3: Deterministic Fallback Engine
        const fallbackResult = await handleDeterministicIntent(messages, userAddress, activeNetwork, activeChainId, formattedBalance, balances, agentInfo, isAutonomous, capAmount, formattedCap, externalBalances || null);
        return res.status(200).json({
            success: true,
            engine: fallbackResult.isGeneric ? "deterministic_generic" : "deterministic",
            message: {
                role: "assistant",
                content: fallbackResult.content,
                action: fallbackResult.action,
                choices: fallbackResult.choices || null
            },
            action: fallbackResult.action,
            choices: fallbackResult.choices || null
        });

    } catch (error) {
        console.error("[Agent Chat Error]:", error);
        return res.status(500).json({
            error: "Error processing Artificial Intelligence request.",
            details: error.message
        });
    }
}

async function handleSwapToolCall({ args, messages, activeNetwork, isMainnet, isAutonomous, capAmount, formattedCap }) {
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

    // Verify both tokens appeared in the conversation (user or assistant) so the LLM never invents a default USDC pair
    const userTokens = findPreviousSwapTokens(activeMessages, isMainnet);
    const activeJoined = activeMessages.map(m => m.content || '').join(' ');
    const mentionedInConv = (sym) => {
        if (!sym) return false;
        if (userTokens.from === sym || userTokens.to === sym) return true;
        if (sym === 'USDC') return /\b(?:usdc|udsc|uscd|dol|dolar|dólar|dolares|dólares|dollars|dollar|usd)\b/i.test(activeJoined);
        if (sym === 'EURC') return /\b(?:eurc|eruc|euro|euros|eur)\b/i.test(activeJoined);
        if (sym === 'cirBTC') return /\b(?:cirbtc|cibtc|circle\s*btc|circle\s*bitcoin|btc|bitcoin)\b/i.test(activeJoined);
        if (sym === 'USDT') return /\b(?:usdt|tether)\b/i.test(activeJoined);
        return false;
    };
    const hasExplicitFrom = Boolean(from && mentionedInConv(from));
    const hasExplicitTo = Boolean(to && mentionedInConv(to));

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

    return await buildSwapActionResult({ amount, from, to, activeNetwork, isAutonomous, capAmount, formattedCap, isPt });
}

async function callOpenAIEngine(messages, userAddress, activeNetwork, activeChainId, formattedBalance, balances, balanceSummary, agentInfo, isAutonomous = false, capAmount = 10, formattedCap = "10.00", externalBalances = null) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error("OPENAI_API_KEY not configured.");

    const isTestnet = activeNetwork.toLowerCase().includes('testnet');
    const isMainnet = !isTestnet;
    const destNetworks = isTestnet
        ? "Base Sepolia, Arbitrum Sepolia, Optimism Sepolia, Ethereum Sepolia"
        : "Base, Arbitrum One, Optimism, Ethereum, Polygon";
    const supportedTokensList = getSupportedTokens(isMainnet).join(', ');
    const agentStatusLabel = agentInfo?.unlocked ? 'Unlocked' : (agentInfo?.exists ? 'Locked (needs 1-click Authorize)' : 'Not created yet');
    const agentBalText = agentInfo?.summary?.plainText || '0.00 USDC';

    const systemPrompt = `You are Aura AI, the official financial co-pilot of Aura Payments.
Active Network: ${activeNetwork} (Chain ID: ${activeChainId}).
Main Wallet Address: ${userAddress || 'Not connected'}.
Main Wallet Balances: ${balanceSummary}.
Agent Wallet (Circle Cloud Wallet): ${agentStatusLabel}${agentInfo?.address ? ` (${agentInfo.address})` : ''}.
Agent Wallet Balances: ${agentBalText}.
Your goal is to help users execute swaps, cross-chain CCTP bridges (USDC only), create B2B invoices (USDC or EURC), inspect balances across both Main & Agent wallets, deposit funds into the Agent Wallet (Add Funds), withdraw funds back to the Main Wallet (Withdraw), setup Autonomous Mode, and configure Safe Cap on ${activeNetwork}.
${isAutonomous ? `
AUTONOMOUS AGENT POLICY (ACTIVE):
- Spending Safety Cap: ${formattedCap} USDC.
- CRITICAL WALLET SOURCE: In Autonomous Mode on ${activeNetwork}, swaps and bridges spend strictly from the **Agent Wallet** (${agentBalText}), NEVER from Main Wallet (${balanceSummary}) unless over cap / manual. NEVER tell the user their Main Wallet balance is available for an Autonomous Swap/Bridge!
- Actions with amount <= ${formattedCap} USDC qualify for autonomous execution within the pre-approved safety cap.
- Actions with amount > ${formattedCap} USDC strictly require manual wallet approval.
- Do NOT mention or display remaining Safe Cap in responses unless the user explicitly asks to see their cap/limit.` : ''}

CRITICAL SYSTEM RULES:
1. Always be concise, helpful, objective, and professional.
2. LANGUAGE RULE: Default is ENGLISH. If the user writes in Portuguese (or any other language, such as "quais redes?", "olá", "troca", "depositar"), YOU MUST RESPOND IN THAT SAME LANGUAGE with 100% natural fluency! Never respond in English to a Portuguese message.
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
   - ONLY call prepare_bridge when BOTH amount AND destination network are explicitly confirmed by the user.
6. SWAP SELECTION RULE (CRITICAL — DO NOT ASSUME USDC):
   - Supported tokens on ${activeNetwork}: ${supportedTokensList}.
   - NEVER assume or default fromToken to "USDC" unless the user explicitly mentioned USDC / USD / dólar!
   - ONLY call prepare_swap when amount, fromToken, AND toToken are ALL explicitly specified or confirmed by the user (and fromToken !== toToken).
7. INVOICE CURRENCY & BALANCE RULE:
   - Invoices support **USDC** or **EURC**.
   - NEVER check wallet balance or block generate_invoice for insufficient balance — invoices are payment requests to RECEIVE funds!
8. AGENT WALLET DEPOSITS, WITHDRAWALS & SMART CLARIFICATION (CRITICAL):
   - NEVER refuse wallet balance queries, Agent Wallet deposits ("Add Funds"), or Agent Wallet withdrawals ("Withdraw")!
   - When the user asks for balances -> ALWAYS show BOTH Main Wallet (${balanceSummary}) and Agent Wallet (${agentBalText}) using get_portfolio_stats or directly!
   - When the user asks to **deposit / add funds to the Agent Wallet** -> Check Main Wallet balances. If token or amount is missing, ask clearly which asset from Main Wallet (${balanceSummary}) and how much they want to send! Once token + amount are clear (or if Agent Wallet isn't created/unlocked yet), call prepare_agent_fund (or setup_agent_wallet).
   - When the user asks to **withdraw / take out funds** WITHOUT saying which wallet -> ALWAYS clarify intelligently: ask whether they want to **withdraw from Agent Wallet back to Main Wallet** (Agent balance: ${agentBalText}) OR **bridge USDC from Main Wallet to another network**! Once they specify Agent Wallet (or "withdraw all"), clarify asset/amount if missing, then call prepare_agent_withdraw.
   - Users can also ask to create/unlock their Agent Wallet (setup_agent_wallet) or change their Safe Cap (configure_safe_cap).
9. BALANCE VERIFICATION FOR SWAP / BRIDGE:
   - In Autonomous Mode (if unlocked on Arc Mainnet): use ONLY Agent Wallet balances (${agentBalText}) for swaps/bridges — NEVER quote Main Wallet (${balanceSummary}) as autonomous spendable funds.
   - In Copilot Mode: use Main Wallet balances (${balanceSummary}). For swap ONLY check **fromToken** (never toToken). For bridge check USDC.
10. Structure responses cleanly with bullet points (•), bold text (**bold**), and line breaks.
11. TYPO PREDICTION RULE: Users frequently type fast with missing/swapped letters (e.g., "abatecer" = "abastecer"/fund, "depisitar" = "depositar", "udsc" = "USDC", "arbitrun" = "Arbitrum One", "sadlo" = "saldo"). Immediately predict and execute/clarify the intended action without guessing Swap unless the user clearly meant swap.
12. STRICT SCOPE & HUMBLE REDIRECT RULE (CRITICAL):
   - NEVER write "Transação dentro do Teto Seguro", "Clique abaixo para executar", or "Bridge Prepared" as plain text without calling the tool!
   - You handle Aura Payments, Arc Network, stablecoins (USDC, EURC, cirBTC, USDT on Testnet), Swaps, CCTP Bridges, B2B Invoices, Wallet Balances (Main & Agent), Agent Deposits/Withdrawals, and Autonomous Mode / Safe Cap.
   - Politely decline ONLY truly off-topic requests (food/pizza, sports, weather, movies, coding homework) and steer back to Aura Payments.`;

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
                description: "Retrieves balances and status for BOTH the user's Main Wallet and Circle Agent Wallet.",
                parameters: {
                    type: "object",
                    properties: {
                        period: { type: "string", description: "Analysis period ('today', 'week', 'month', 'all')." }
                    },
                    required: []
                }
            }
        },
        {
            type: "function",
            function: {
                name: "prepare_agent_fund",
                description: `Prepares a deposit (Add Funds) from Main Wallet to Agent Wallet on ${activeNetwork}. Only call when the user clearly wants to deposit/fund their Agent Wallet. Omit amount/token if user didn't specify yet or ask them first.`,
                parameters: {
                    type: "object",
                    properties: {
                        amount: { type: "number", description: "Amount to deposit into Agent Wallet" },
                        token: { type: "string", description: `Asset symbol (${supportedTokensList})` }
                    },
                    required: []
                }
            }
        },
        {
            type: "function",
            function: {
                name: "prepare_agent_withdraw",
                description: `Prepares a withdrawal from the Agent Wallet back to the Main Wallet on ${activeNetwork}. ONLY call when the user confirmed withdrawing from Agent Wallet (do NOT assume wallet if ambiguous).`,
                parameters: {
                    type: "object",
                    properties: {
                        amount: { type: "number", description: "Amount to withdraw (omit if withdrawAll is true)" },
                        token: { type: "string", description: `Asset symbol (${supportedTokensList})` },
                        withdrawAll: { type: "boolean", description: "True if user wants to withdraw all assets from Agent Wallet" }
                    },
                    required: []
                }
            }
        },
        {
            type: "function",
            function: {
                name: "setup_agent_wallet",
                description: "Opens Agent Wallet creation or session authorization modal for Autonomous Mode.",
                parameters: { type: "object", properties: {}, required: [] }
            }
        },
        {
            type: "function",
            function: {
                name: "configure_safe_cap",
                description: "Opens Safe Cap policy configuration modal (optionally pre-filling a requested USDC limit).",
                parameters: {
                    type: "object",
                    properties: {
                        spendingLimit: { type: "number", description: "Optional new Safe Cap in USDC" }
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
            return await handleSwapToolCall({ args, messages, activeNetwork, isMainnet, isAutonomous, capAmount, formattedCap });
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
            const lastU = messages.filter(m => m.role === 'user').pop()?.content || '';
            return buildPortfolioResponse({ userAddress, balances, externalBalances, agentInfo, activeNetwork, activeChainId, isMainnet, isAutonomous, queryText: lastU, isPt });
        } else if (fnName === "prepare_agent_fund") {
            const isPt = detectPortuguese(messages);
            return buildAgentFundResult({
                amount: args.amount,
                tokenSymbol: args.token,
                mainBalances: balances,
                agentInfo,
                userAddress,
                activeNetwork,
                isMainnet,
                isPt,
            });
        } else if (fnName === "prepare_agent_withdraw") {
            const isPt = detectPortuguese(messages);
            return buildAgentWithdrawResult({
                amount: args.amount,
                tokenSymbol: args.token,
                withdrawAll: Boolean(args.withdrawAll),
                targetWalletExplicit: true,
                agentInfo,
                mainBalances: balances,
                activeNetwork,
                isMainnet,
                isPt,
            });
        } else if (fnName === "setup_agent_wallet") {
            const isPt = detectPortuguese(messages);
            return {
                content: isPt
                    ? `🛡️ **Carteira do Agente (Modo Autônomo):**\n\nClique abaixo para ${agentInfo.exists ? 'autorizar sua sessão' : 'criar sua Agent Wallet'}.`
                    : `🛡️ **Agent Wallet (Autonomous Mode):**\n\nClick below to ${agentInfo.exists ? 'authorize your session' : 'create your Agent Wallet'}.`,
                action: { action: 'UI_AGENT_SETUP', payload: { mode: agentInfo.exists ? 'unlock' : 'create', network: activeNetwork } },
            };
        } else if (fnName === "configure_safe_cap") {
            const isPt = detectPortuguese(messages);
            const reqLim = Number(args.spendingLimit || 0);
            return {
                content: isPt
                    ? `⚙️ **Safe Cap (Limite de Segurança):**\n\nClique abaixo para ajustar o limite de gastos autônomos.`
                    : `⚙️ **Safe Cap Configuration:**\n\nClick below to configure your autonomous spending limit.`,
                action: { action: 'UI_AGENT_CAP', payload: { spendingLimit: reqLim > 0 ? reqLim : null } },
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

async function callGeminiEngine(messages, userAddress, activeNetwork, activeChainId, formattedBalance, balances, balanceSummary, agentInfo, isAutonomous = false, capAmount = 10, formattedCap = "10.00", externalBalances = null) {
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
    const agentStatusLabel = agentInfo?.unlocked ? 'Unlocked' : (agentInfo?.exists ? 'Locked' : 'Not created yet');
    const agentBalText = agentInfo?.summary?.plainText || '0.00 USDC';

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
        },
        {
            name: "get_portfolio_stats",
            description: "Returns live balances and status of BOTH Main Wallet and Agent Wallet.",
            parameters: { type: "object", properties: {} }
        },
        {
            name: "prepare_agent_fund",
            description: `Prepares a deposit from Main Wallet into the Agent Wallet on ${activeNetwork}.`,
            parameters: {
                type: "object",
                properties: {
                    amount: { type: "number", description: "Amount to deposit into Agent Wallet" },
                    token: { type: "string", description: `Token symbol (${supportedTokensList})` }
                }
            }
        },
        {
            name: "prepare_agent_withdraw",
            description: `Prepares a withdrawal from the Agent Wallet back to the Main Wallet on ${activeNetwork}. Call ONLY when withdrawing from Agent Wallet is clear.`,
            parameters: {
                type: "object",
                properties: {
                    amount: { type: "number", description: "Amount to withdraw" },
                    token: { type: "string", description: `Token symbol (${supportedTokensList})` },
                    withdrawAll: { type: "boolean", description: "Set true to withdraw all assets" }
                }
            }
        },
        {
            name: "setup_agent_wallet",
            description: "Opens Agent Wallet creation or session authorization modal.",
            parameters: { type: "object", properties: {} }
        },
        {
            name: "configure_safe_cap",
            description: "Opens Safe Cap spending limit configuration modal.",
            parameters: {
                type: "object",
                properties: {
                    spendingLimit: { type: "number", description: "Optional new Safe Cap in USDC" }
                }
            }
        }
    ];

    const model = genAI.getGenerativeModel({
        model: "gemini-1.5-flash",
        tools: [{ functionDeclarations: tools }],
        systemInstruction: `You are Aura AI, the official financial co-pilot of Aura Payments.
Active Network: ${activeNetwork} (Chain ID: ${activeChainId}).
Main Wallet Address: ${userAddress || 'Not connected'}.
Main Wallet Balances: ${balanceSummary}.
Agent Wallet (Circle Cloud Wallet): ${agentStatusLabel}${agentInfo?.address ? ` (${agentInfo.address})` : ''}.
Agent Wallet Balances: ${agentBalText}.
${isAutonomous ? `
AUTONOMOUS AGENT POLICY (ACTIVE):
- Spending Safety Cap: ${formattedCap} USDC.
- CRITICAL WALLET SOURCE: In Autonomous Mode on ${activeNetwork}, swaps and bridges spend strictly from the **Agent Wallet** (${agentBalText}), NEVER from Main Wallet (${balanceSummary}) unless over cap / manual. NEVER tell the user their Main Wallet balance is available for an Autonomous Swap/Bridge!
- Actions with amount <= ${formattedCap} USDC qualify for autonomous execution within the pre-approved safety cap.
- Actions with amount > ${formattedCap} USDC strictly require manual wallet approval.
- Do NOT mention or display remaining Safe Cap in responses unless the user explicitly asks to see their cap/limit.` : ''}

CRITICAL RULES:
1. Always be concise, helpful, objective, and professional.
2. LANGUAGE RULE: Respond in the user's language (Portuguese if user writes in Portuguese, English if English).
3. TOKEN AVAILABILITY RULE:
   - On Arc Mainnet: USDT does NOT exist! Only USDC, EURC, and cirBTC are available.
4. SWAP SELECTION RULE (NEVER ASSUME USDC):
   - Supported tokens: ${supportedTokensList}.
   - NEVER assume fromToken is USDC unless the user explicitly mentioned USDC / USD / dólar!
   - NEVER call prepare_swap if amount, fromToken, or toToken was NOT explicitly specified by the user!
5. BRIDGE RULE: Circle CCTP ONLY bridges USDC. Destination networks for ${activeNetwork}: ${destNetworks}.
   - NEVER call prepare_bridge if destination network or amount has not been explicitly chosen by the user!
6. INVOICE RULE: Invoices support USDC or EURC. Ask for amount, currency (USDC or EURC), and client name if missing.
7. AGENT WALLET, BALANCES, DEPOSITS & WITHDRAWALS (CRITICAL):
   - NEVER refuse balance queries, Agent Wallet deposits, or withdrawals!
   - Balances query -> show BOTH Main Wallet (${balanceSummary}) and Agent Wallet (${agentBalText}) using get_portfolio_stats!
   - Deposit / Add Funds -> inspect Main Wallet balances (${balanceSummary}); ask for missing token/amount, or call prepare_agent_fund / setup_agent_wallet.
   - Withdraw / Retirar / Sacar WITHOUT specifying which wallet -> ALWAYS ask clearly whether they want to withdraw **from Agent Wallet back to Main Wallet** (Agent balance: ${agentBalText}) OR **bridge USDC from Main Wallet to another network**! Once clear, call prepare_agent_withdraw.
8. TYPO PREDICTION RULE: Always anticipate user typing mistakes (e.g. "abatecer" -> "abastecer"/fund, "depisitar" -> "depositar", "sadlo" -> "saldo", "udsc" -> "USDC", "arbitrun" -> "Arbitrum One") and proceed directly with that intended action rather than defaulting to swap.
9. STRICT SCOPE & HUMBLE REDIRECT RULE: You handle Aura Payments, Arc Network, stablecoins, Swaps, CCTP Bridges, B2B Invoices, Main/Agent Wallet Balances, Agent Deposits/Withdrawals, and Safe Cap. Politely redirect only truly unrelated topics (food, sports, weather).`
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
            return await handleSwapToolCall({ args, messages, activeNetwork, isMainnet, isAutonomous, capAmount, formattedCap });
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
        } else if (fnName === "get_portfolio_stats") {
            const isPt = detectPortuguese(messages);
            const lastU = messages.filter(m => m.role === 'user').pop()?.content || '';
            return buildPortfolioResponse({ userAddress, balances, externalBalances, agentInfo, activeNetwork, activeChainId, isMainnet, isAutonomous, queryText: lastU, isPt });
        } else if (fnName === "prepare_agent_fund") {
            const isPt = detectPortuguese(messages);
            return buildAgentFundResult({
                amount: args.amount,
                tokenSymbol: args.token,
                mainBalances: balances,
                agentInfo,
                userAddress,
                activeNetwork,
                isMainnet,
                isPt,
            });
        } else if (fnName === "prepare_agent_withdraw") {
            const isPt = detectPortuguese(messages);
            return buildAgentWithdrawResult({
                amount: args.amount,
                tokenSymbol: args.token,
                withdrawAll: Boolean(args.withdrawAll),
                targetWalletExplicit: true,
                agentInfo,
                mainBalances: balances,
                activeNetwork,
                isMainnet,
                isPt,
            });
        } else if (fnName === "setup_agent_wallet") {
            const isPt = detectPortuguese(messages);
            return {
                content: isPt
                    ? `🛡️ **Carteira do Agente (Modo Autônomo):**\n\nClique abaixo para ${agentInfo.exists ? 'autorizar sua sessão' : 'criar sua Agent Wallet'}.`
                    : `🛡️ **Agent Wallet (Autonomous Mode):**\n\nClick below to ${agentInfo.exists ? 'authorize your session' : 'create your Agent Wallet'}.`,
                action: { action: 'UI_AGENT_SETUP', payload: { mode: agentInfo.exists ? 'unlock' : 'create', network: activeNetwork } },
            };
        } else if (fnName === "configure_safe_cap") {
            const isPt = detectPortuguese(messages);
            const reqLim = Number(args.spendingLimit || 0);
            return {
                content: isPt
                    ? `⚙️ **Safe Cap (Limite de Segurança):**\n\nClique abaixo para ajustar o limite de gastos autônomos.`
                    : `⚙️ **Safe Cap Configuration:**\n\nClick below to configure your autonomous spending limit.`,
                action: { action: 'UI_AGENT_CAP', payload: { spendingLimit: reqLim > 0 ? reqLim : null } },
            };
        }
    }

    return {
        content: response.text() || "How can I assist you today?",
        action: null
    };
}

async function handleDeterministicIntent(messages, userAddress, activeNetwork, activeChainId, formattedBalance, balances, agentInfo, isAutonomous = false, capAmount = 10, formattedCap = "10.00", externalBalances = null) {
    const activeMessages = getActiveIntentMessages(messages);
    const lastUserMsg = messages.filter(m => m.role === 'user').pop()?.content || "";
    const prompt = lastUserMsg.trim().toLowerCase();
    const isTestnet = activeNetwork.toLowerCase().includes('testnet');
    const isMainnet = !isTestnet;
    const swapChipBalances = (isAutonomous && isMainnet && agentInfo?.unlocked) ? agentInfo.balances : balances;
    const supportedTokens = getSupportedTokens(isMainnet);
    const isPt = detectPortuguese(activeMessages.length > 0 ? activeMessages : messages);
    const destNetworks = isTestnet
        ? "Base Sepolia, Arbitrum Sepolia, Optimism Sepolia, Ethereum Sepolia"
        : "Base, Arbitrum One, Optimism, Ethereum, Polygon";

    const priorMessages = activeMessages.length > 1 ? activeMessages.slice(0, -1) : [];
    const prevCtx = findPreviousContext(priorMessages, isTestnet);
    const isAgentMentioned = /\b(agent|agente|autonomous|aut[oô]nomo|add\s*funds|adicionar\s*fundos)\b/i.test(prompt);
    const isFundWords = /\b(depositar|dep[oó]sito|deposit|add\s*funds|adicionar\s*fundos|colocar\s+saldo|mandar\s+saldo|enviar\s+para\s+o\s+agente|carregar)\b/i.test(prompt);
    const isWithdrawWords = /\b(retirar|sacar|saque|withdraw|resgatar|devolver|tirar)\b/i.test(prompt);
    const isWithdrawAll = /\b(tudo|all|todo|todos|total)\b/i.test(prompt);
    const tokMatch = prompt.match(/\b(usdc|udsc|uscd|eurc|eruc|usdt|cirbtc|cibtc|btc)\b/i);
    const extractedTok = tokMatch ? normalizeTokenSymbol(tokMatch[1]) : null;
    const amtMatchDet = prompt.match(/(\d+(?:[.,]\d+)?)/);
    const extractedAmt = amtMatchDet ? parseFloat(amtMatchDet[1].replace(',', '.')) : null;

    if (isFundWords || (prevCtx.type === 'agent_fund' && !/swap|troca|bridge|ponte|invoice|fatura|retirar|sacar|withdraw|abastecer/i.test(prompt))) {
        return buildAgentFundResult({
            amount: extractedAmt,
            tokenSymbol: extractedTok || prevCtx.token || null,
            mainBalances: balances,
            agentInfo,
            userAddress,
            activeNetwork,
            isMainnet,
            isPt,
        });
    }

    if (prevCtx.type === 'clarify_supply_wallet' && extractedTok && !isAgentMentioned) {
        return buildSupplyWalletResponse({
            tokenHint: extractedTok,
            userAddress,
            mainBalances: balances,
            agentInfo,
            activeNetwork,
            isMainnet,
            isTestnet,
            isPt,
        });
    }

    if (isWithdrawWords || (prevCtx.type === 'agent_withdraw' && !/swap|troca|bridge|ponte|invoice|fatura|depositar|deposit/i.test(prompt))) {
        const mentionsMainExplicit = /\b(main\s*wallet|carteira\s*principal|para\s*outra\s*rede|outra\s*rede|bridge|ponte|cctp)\b/i.test(prompt);
        if (mentionsMainExplicit) {
            return {
                content: isPt
                    ? `🌉 Para enviar **USDC da Main Wallet para outra rede** via Bridge CCTP, me diga o **valor** e a **rede de destino** (${destNetworks}).`
                    : `🌉 To transfer **USDC from your Main Wallet to another network** via CCTP Bridge, tell me the **amount** and **destination network** (${destNetworks}).`,
                action: null,
            };
        }
        return buildAgentWithdrawResult({
            amount: extractedAmt,
            tokenSymbol: extractedTok || prevCtx.token || null,
            withdrawAll: isWithdrawAll,
            targetWalletExplicit: isAgentMentioned || prevCtx.type === 'agent_withdraw' || isWithdrawAll || /\b(volta|de\s+volta|for\s+main|para\s+(?:a\s+)?main|da\s+carteira\s+do\s+agente|from\s+agent)\b/i.test(prompt),
            agentInfo,
            mainBalances: balances,
            activeNetwork,
            isMainnet,
            isPt,
        });
    }

    if (/\b(saldo|saldos|sadlo|balance|balances|portfolio|portifolio|quanto\s+tenho|ambas(?:\s+as\s+carteiras)?|todas(?:\s+as\s+carteiras)?|both\s+wallets|all\s+wallets|carteira\s+principal)\b/i.test(prompt)) {
        return buildPortfolioResponse({ userAddress, balances, externalBalances, agentInfo, activeNetwork, activeChainId, isMainnet, isAutonomous, queryText: lastUserMsg, isPt });
    }

    if (/\b(safe\s*cap|teto|limite\s+de\s+gasto)\b/i.test(prompt) && /\b(mudar|alterar|ajustar|configurar|set|change|update|aumentar|diminuir)\b/i.test(prompt)) {
        return {
            content: isPt
                ? `⚙️ **Safe Cap:**\n\nClique abaixo para configurar o limite de gastos autônomos.`
                : `⚙️ **Safe Cap:**\n\nClick below to configure your autonomous spending limit.`,
            action: { action: 'UI_AGENT_CAP', payload: { spendingLimit: extractedAmt && extractedAmt > 0 ? extractedAmt : null } },
        };
    }

    if (/\b(criar\s+carteira|create\s+agent|autorizar|authorize|ativar\s+modo\s+aut[oô]nomo|enable\s+autonomous)\b/i.test(prompt)) {
        return {
            content: isPt
                ? `🛡️ **Modo Autônomo:**\n\nClique abaixo para ${agentInfo.exists ? 'autorizar sua Agent Wallet' : 'criar sua Agent Wallet'}.`
                : `🛡️ **Autonomous Mode:**\n\nClick below to ${agentInfo.exists ? 'authorize your Agent Wallet' : 'create your Agent Wallet'}.`,
            action: { action: 'UI_AGENT_SETUP', payload: { mode: agentInfo.exists ? 'unlock' : 'create', network: activeNetwork } },
        };
    }

    const pairInPrompt = extractSwapPair(lastUserMsg, isMainnet);
    if (/swap|trade|troca|trocar/i.test(prompt) || pairInPrompt) {
        if (isMainnet && (prompt.includes('usdt') || prompt.includes('tether'))) {
            const availChoices = buildTokenChoices(['USDC', 'EURC', 'cirBTC'], balances);
            return {
                content: isPt
                    ? `⚠️ **USDT** ainda não existe na **Arc Mainnet**. Escolha um dos ativos disponíveis:`
                    : `⚠️ **USDT** is not available on **Arc Mainnet** yet. Choose an available asset:`,
                action: null,
                choices: availChoices,
            };
        }

        const { from, to } = pairInPrompt || findPreviousSwapTokens(activeMessages, isMainnet);
        const amountMatch = prompt.match(/(\d+(?:[.,]\d+)?)/);
        const amount = amountMatch ? parseFloat(amountMatch[1].replace(',', '.')) : findPreviousAmount(activeMessages);

        if (amount && from && to && from !== to) {
        return buildSwapActionResult({ amount, from, to, activeNetwork, isAutonomous, capAmount, formattedCap, isPt });
    } else if (amount && from && !to) {
            const destChoices = supportedTokens.filter(t => t !== from);
            return {
                content: isPt
                    ? `🔄 Para qual ativo deseja trocar seus **${amount} ${from}**?`
                    : `🔄 Which token would you like to receive for **${amount} ${from}**?`,
                action: null,
                choices: buildTokenChoices(destChoices, swapChipBalances),
            };
        } else if (!amount && from && to && from !== to) {
            const { balance: srcSwapBal, walletSource } = resolveOpSourceBalance({
                tokenSymbol: from,
                mainBalances: balances,
                agentInfo,
                isAutonomous,
                isMainnet,
            });
            return buildAmountPromptResponse({
                mode: 'swap',
                tokenSymbol: from,
                fromLabel: from,
                toLabel: to,
                balance: srcSwapBal,
                walletSource,
                activeNetwork,
                isPt,
            });
        } else {
            return {
                content: isPt
                    ? `🔄 Escolha qual ativo deseja **trocar** na **${activeNetwork}** e informe o valor:`
                    : `🔄 Choose which token to **swap** on **${activeNetwork}** and enter the amount:`,
                action: null,
                choices: buildTokenChoices(supportedTokens, swapChipBalances),
            };
        }
    }

    if (/bridge|cctp|ponte|transferir/i.test(prompt)) {
        const dest = extractDestinationFromText(prompt, isTestnet);
        const amountMatch = prompt.match(/(\d+(?:[.,]\d+)?)\s*(?:usdc|dol|dolar|dólar)?/i);
        const amount = amountMatch ? parseFloat(amountMatch[1].replace(',', '.')) : null;

        if (amount && dest) {
            return buildBridgeActionResult({ amount, destination: dest, activeNetwork, isAutonomous, capAmount, formattedCap, isPt });
        } else if (amount && !dest) {
            return {
                content: isPt
                    ? `🌉 Para qual rede deseja enviar os **${amount} USDC**?`
                    : `🌉 Which network would you like to bridge **${amount} USDC** to?`,
                action: null,
                choices: buildNetworkChoices(isTestnet),
            };
        } else {
            return {
                content: isPt
                    ? `🌉 Escolha a rede de destino para enviar **USDC** via CCTP e informe o valor:`
                    : `🌉 Choose a destination network to bridge **USDC** via CCTP and enter the amount:`,
                action: null,
                choices: buildNetworkChoices(isTestnet),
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
        isGeneric: true,
        content: isPt
            ? `Olá! Sou o assistente financeiro do Aura Payments. Posso te ajudar a realizar swaps, transferências cross-chain de USDC via bridge CCTP ou emitir faturas B2B em USDC ou EURC. Como posso te ajudar?`
            : `Hello! I'm Aura AI. I can help you execute on-chain swaps, bridge USDC across networks via Circle CCTP, or generate B2B invoices in USDC or EURC. How can I assist you today?`,
        action: null
    };
}

function extractDestinationFromText(text, isTestnet = false) {
    if (!text || typeof text !== 'string') return null;
    const lower = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    if (/\b(?:polygon|matic|poly|pol)\b/i.test(lower)) return isTestnet ? 'Base Sepolia' : 'Polygon';
    if (/\b(?:optimism|optimistic|opt|op|op\s*mainnet)\b/i.test(lower)) return isTestnet ? 'Optimism Sepolia' : 'Optimism';
    if (/\b(?:arbitrum|arb|arbitrum\s*one|arb1)\b/i.test(lower)) return isTestnet ? 'Arbitrum Sepolia' : 'Arbitrum One';
    if (/\b(?:ethereum|ether|eth|sepolia)\b/i.test(lower)) return isTestnet ? 'Ethereum Sepolia' : 'Ethereum';
    if (/\b(?:base)\b/i.test(lower)) return isTestnet ? 'Base Sepolia' : 'Base';
    return null;
}

function stripAssistantExamples(text) {
    if (!text || typeof text !== 'string') return '';
    return text
        .split('\n')
        .filter(line => !/^\s*[•*-]/.test(line))
        .join(' ')
        .replace(/\([^)]*(?:e\.g\.|ex:)[^)]*\)/gi, ' ')
        .trim();
}

function extractSwapPair(text, isMainnet = true) {
    if (!text || typeof text !== 'string') return null;
    const directRegex = new RegExp(
        `\\b(${TOKEN_WORD_PATTERN})\\b\\s*(?:\\/|->|=>|-|\\bx\\b|\\b(?:para|pra|por|em|to|for|into)\\b)\\s*\\b(${TOKEN_WORD_PATTERN})\\b`,
        'i'
    );
    const contextualRegex = new RegExp(
        `(?:amount of|how many|quantos|quantas|swap|trocar|exchange)\\s+(?:your\\s+|seus\\s+)?\\b(${TOKEN_WORD_PATTERN})\\b[^.!?\\n]{0,55}?\\b(?:for|to|into|por|para|pra|em)\\b\\s+(?:your\\s+)?\\b(${TOKEN_WORD_PATTERN})\\b`,
        'i'
    );
    const m = text.match(directRegex) || text.match(contextualRegex);
    if (!m) return null;
    const from = normalizeTokenSymbol(m[1]);
    const to = normalizeTokenSymbol(m[2]);
    if (!from || !to || from === to) return null;
    if (isMainnet && (from === 'USDT' || to === 'USDT')) return null;
    return { from, to };
}

function extractToTokenPreposition(text, isMainnet = true) {
    if (!text || typeof text !== 'string') return null;
    const m = text.match(/\b(?:para|pra|por|to|for|into|receive|receber|comprar|buy)\s+(usdc|udsc|uscd|eurc|eruc|usdt|cirbtc|cibtc|btc|euro|euros)\b/i);
    if (!m) return null;
    const sym = normalizeTokenSymbol(m[1]);
    if (isMainnet && sym === 'USDT') return null;
    return sym;
}

function extractFromTokenPreposition(text, isMainnet = true) {
    if (!text || typeof text !== 'string') return null;
    const prepMatch = text.match(/\b(?:de|do|da|from|sell|vender|tenho|meu|minha)\s+(usdc|udsc|uscd|eurc|eruc|usdt|cirbtc|cibtc|btc)\b/i);
    if (prepMatch) {
        const sym = normalizeTokenSymbol(prepMatch[1]);
        return (isMainnet && sym === 'USDT') ? null : sym;
    }
    const amtMatch = text.match(/\b\d+(?:[.,]\d+)?\s*(usdc|udsc|uscd|eurc|eruc|usdt|cirbtc|cibtc|btc|dol|dolar|dólar|dolares|dólares|dollars|dollar|euro|euros)\b/i);
    if (amtMatch) {
        const sym = normalizeTokenSymbol(amtMatch[1]);
        return (isMainnet && sym === 'USDT') ? null : sym;
    }
    return null;
}

function extractBareSingleToken(text) {
    if (!text || typeof text !== 'string') return null;
    const clean = text.trim().replace(/[?.!,]+$/g, '');
    if (!/^(?:usdc|udsc|uscd|eurc|eruc|usdt|cirbtc|cibtc|btc|circle\s*btc|circle\s*bitcoin|euro|euros)$/i.test(clean)) {
        return null;
    }
    return normalizeTokenSymbol(clean);
}

function findPreviousBridgeDestination(messages, isTestnet = false) {
    if (!messages || !Array.isArray(messages)) return null;
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (msg.action?.action === 'UI_AMOUNT_PROMPT' && msg.action?.payload?.mode === 'bridge' && msg.action?.payload?.toLabel) {
            const clean = extractDestinationFromText(msg.action.payload.toLabel, isTestnet);
            if (clean) return clean;
        }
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
        if (msg.action?.action === 'UI_AMOUNT_PROMPT' && msg.action?.payload?.mode === 'bridge' && msg.action?.payload?.toLabel) {
            const clean = extractDestinationFromText(msg.action.payload.toLabel, isTestnet);
            if (clean) return clean;
        }
        if (msg.role === 'user') {
            const m = msg.content.match(/\b(\d+(?:[.,]\d+)?)\s*(?:usdc|dol|dolar|dólar|dolares|dollars)?\b/i);
            if (m) {
                const val = parseFloat(m[1].replace(',', '.'));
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
    const freshIntentRegex = /\b((?:quero|gostaria de|preciso|vou)\s+(?:fazer\s+)?(?:uma?\s+)?(?:troca|swap|ponte|bridge|fatura|cobran[cç]a|invoice|depositar|dep[oó]sito|retirar|sacar|abastecer)|i\s+(?:want|need|would like)\s+to\s+(?:swap|make a bridge|bridge|create an invoice|deposit|add funds|withdraw)|me\s+mostre\s+o?\s*saldo|qual\s+meu\s+saldo|show\s+(?:my\s+)?balances?|new\s+(?:swap|bridge|invoice)|nova\s+(?:troca|ponte|fatura))\b/i;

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
        if (msg.action?.action === 'UI_AMOUNT_PROMPT' && msg.action?.payload?.mode === 'bridge' && msg.action?.payload?.toLabel) {
            const clean = extractDestinationFromText(msg.action.payload.toLabel, isTestnet);
            if (clean) return clean;
        }
        if (msg.role === 'user') {
            const m = msg.content.match(/\b(\d+(?:[.,]\d+)?)\s*(?:usdc|udsc|uscd|eurc|eruc|cirbtc|cibtc|btc|usdt|dol|dolar|dólar|dolares|dollars|euro|euros)?\b/i);
            if (m) {
                const val = parseFloat(m[1].replace(',', '.'));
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
        if (!from && !to && msg.action?.action === 'UI_AMOUNT_PROMPT' && msg.action?.payload?.mode === 'swap') {
            const pFrom = normalizeTokenSymbol(msg.action.payload.fromLabel);
            const pTo = normalizeTokenSymbol(msg.action.payload.toLabel);
            if (pFrom && pTo && !(isMainnet && (pFrom === 'USDT' || pTo === 'USDT'))) {
                return { from: pFrom, to: pTo };
            }
        }
        if (!from && !to && msg.action?.action === 'UI_PREPARE_SWAP' && msg.action?.payload) {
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
            if (pair && !from && !to) {
                return pair;
            }
            if (pair && !from && to && pair.from !== to) {
                from = pair.from;
                break;
            }
            if (pair && from && !to && pair.to !== from) {
                to = pair.to;
                break;
            }
            const hasFromPrep = extractFromTokenPreposition(txt, isMainnet);
            const hasToPrep = extractToTokenPreposition(txt, isMainnet);
            const hasBare = extractBareSingleToken(txt);
            if (!pair && !hasFromPrep && !hasToPrep && !hasBare && /\b(?:swap|trade|troca|trocar)\b/i.test(txt)) {
                break;
            }
            if (!from && hasFromPrep) {
                from = hasFromPrep;
            }
            if (!to && hasToPrep) {
                to = hasToPrep;
            }
            if (!to && hasBare) {
                const prevAssistant = i > 0 ? messages[i - 1] : null;
                if (prevAssistant?.role === 'assistant') {
                    const prevTxt = prevAssistant.content || '';
                    if (/exchange for your|trocar seus|qual ativo você gostaria de trocar|por qual ativo|which asset do you want to receive for/i.test(prevTxt)) {
                        to = hasBare;
                    }
                }
            }
            if (from && to && from !== to) break;
        } else if (!from && !to && msg.role === 'assistant') {
            const cleanedAssistant = stripAssistantExamples(msg.content || '');
            const assistantPair = extractSwapPair(cleanedAssistant, isMainnet);
            if (assistantPair) {
                return assistantPair;
            }
        }
    }
    if (from && to && from === to) to = null;
    return { from, to };
}

function findPreviousContext(messages, isTestnet = false) {
    if (!messages || !Array.isArray(messages)) return { type: 'swap' };
    const prevBridgeDest = findPreviousBridgeDestination(messages, isTestnet);
    let lastToken = null;
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        const txt = msg.content || "";
        const plainTxt = txt.replace(/\*\*/g, '');
        if (msg.role === 'assistant' && /Welcome to Aura Terminal/i.test(plainTxt)) {
            continue;
        }
        if (!lastToken) {
            const tm = plainTxt.match(/\b(usdc|udsc|uscd|eurc|eruc|usdt|cirbtc|cibtc)\b/i);
            if (tm) lastToken = normalizeTokenSymbol(tm[1]);
        }
        if (msg.action?.action === 'UI_AMOUNT_PROMPT' && msg.action?.payload) {
            const ap = msg.action.payload;
            if (ap.mode === 'inbound_bridge') {
                return { type: 'inbound_bridge', sourceNetwork: ap.fromLabel || prevBridgeDest, targetWallet: ap.targetWallet || 'main' };
            }
            if (ap.mode === 'deposit') return { type: 'agent_fund', token: ap.tokenSymbol || lastToken };
            if (ap.mode === 'withdraw') return { type: 'agent_withdraw', token: ap.tokenSymbol || lastToken };
            if (ap.mode === 'bridge') return { type: 'bridge', destination: ap.toLabel || prevBridgeDest };
            if (ap.mode === 'swap') return { type: 'swap' };
        }
        if (msg.action?.payload?.direction === 'inbound' || /\b(de qual rede|which network do you want to bring|trazer usdc de outra rede|deseja trazer de|would you like to bring from|from another network into|abastecer sua Main Wallet|abastecer sua Agent Wallet|into your Main Wallet|into your Agent Wallet)\b/i.test(plainTxt)) {
            const netFound = extractDestinationFromText(plainTxt, isTestnet) || prevBridgeDest;
            const tw = msg.action?.payload?.targetWallet || (/\b(agent\s*wallet|para a agente|carteira do agente)\b/i.test(plainTxt) ? 'agent' : 'main');
            return { type: 'inbound_bridge', sourceNetwork: netFound, targetWallet: tw };
        }
        if (/\b(como você quer abastecer|how would you like to add)\b/i.test(plainTxt)) {
            return { type: 'clarify_supply_wallet', token: lastToken };
        }
        if (msg.action?.action === 'UI_AGENT_FUND' || /\b(depositar|dep[oó]sito|deposit|add\s*funds|adicionar\s*fundos)\b/i.test(plainTxt)) {
            return { type: 'agent_fund', token: lastToken };
        }
        if (msg.action?.action === 'UI_AGENT_WITHDRAW' || /\b(retirar|sacar|saque|withdraw|devolver)\b/i.test(plainTxt)) {
            return { type: 'agent_withdraw', token: lastToken };
        }
        const isBridge = msg.action?.action === 'UI_PREPARE_BRIDGE' ||
            /bridge|cctp|ponte/i.test(plainTxt) ||
            (/\btransferir\b/i.test(plainTxt) && !/\b(agent|agente)\b/i.test(plainTxt));
        if (isBridge || prevBridgeDest) {
            return {
                type: 'bridge',
                destination: prevBridgeDest
            };
        }
        if (msg.action?.action === 'UI_GENERATE_INVOICE' || /invoice|fatura|cobran/i.test(plainTxt)) {
            return { type: 'invoice' };
        }
        if (msg.action?.action === 'UI_PREPARE_SWAP' || /\b(?:swap|trade|troca|trocar)\b/i.test(plainTxt)) {
            return { type: 'swap' };
        }
    }
    if (prevBridgeDest) {
        return { type: 'bridge', destination: prevBridgeDest };
    }
    return { type: 'swap' };
}

async function resolveAssetUsdcValue(symbol, amount) {
    const numAmt = Number(amount || 0);
    if (!Number.isFinite(numAmt) || numAmt <= 0) return { usdcValue: 0, priced: true, isConverted: false };
    const symUpper = String(symbol || 'USDC').toUpperCase();
    if (symUpper === 'USDC' || symUpper === 'USDT') {
        return { usdcValue: numAmt, priced: true, isConverted: false };
    }

    const pair = symUpper === 'EURC' ? 'EUR-USD' : symUpper === 'CIRBTC' ? 'BTC-USD' : null;
    if (!pair) return { usdcValue: null, priced: false, isConverted: true };

    try {
        const res = await fetch(`https://api.coinbase.com/v2/prices/${pair}/spot`, {
            signal: AbortSignal.timeout(2500),
        });
        if (res.ok) {
            const json = await res.json();
            const rate = Number(json?.data?.amount);
            if (Number.isFinite(rate) && rate > 0) {
                return { usdcValue: numAmt * rate, priced: true, isConverted: true };
            }
        }
    } catch (_) {}

    return { usdcValue: null, priced: false, isConverted: true };
}

async function buildSwapActionResult({ amount, from, to, activeNetwork, isAutonomous, capAmount, formattedCap, sourceWallet = null, isPt }) {
    const numAmt = Number(amount || 0);
    const { usdcValue, priced, isConverted } = await resolveAssetUsdcValue(from, numAmt);
    const effectiveUsd = priced && usdcValue !== null ? usdcValue : null;
    const isWithinCap = Boolean(isAutonomous) && effectiveUsd !== null && effectiveUsd <= capAmount;
    const equivTag = isConverted && effectiveUsd !== null ? ` (~${effectiveUsd.toFixed(2)} USDC)` : '';
    const remainingAfter = effectiveUsd !== null ? Math.max(0, capAmount - effectiveUsd).toFixed(2) : formattedCap;
    const resolvedWallet = sourceWallet || (isAutonomous ? 'agent' : 'main');

    let content = '';
    if (isWithinCap) {
        content = isPt
            ? `⚡ **Swap Autônomo Aprovado:**`
            : `⚡ **Autonomous Swap Approved:**`;
    } else if (isAutonomous && !priced) {
        content = isPt
            ? `⚠️ **Cotação em USD indisponível:**\nConfirme manualmente na carteira para proteger seu Safe Cap.`
            : `⚠️ **Live USD Rate Unavailable:**\nConfirm manually in your wallet to protect your Safe Cap.`;
    } else if (isAutonomous && effectiveUsd > capAmount) {
        content = isPt
            ? `⚠️ **Teto de Segurança Excedido (${formattedCap} USDC):**\nOperações acima do limite exigem confirmação manual.`
            : `⚠️ **Safety Cap Exceeded (${formattedCap} USDC):**\nOperations above your limit require manual confirmation.`;
    } else if (resolvedWallet === 'agent') {
        content = isPt
            ? `🔄 **Swap via Agent Wallet:**`
            : `🔄 **Swap via Agent Wallet:**`;
    } else {
        content = isPt
            ? `🔄 **Swap Preparado:**`
            : `🔄 **Swap Prepared:**`;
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
                sourceWallet: resolvedWallet,
                isAutonomous: isWithinCap,
                usdcEquivalent: effectiveUsd !== null ? Number(effectiveUsd.toFixed(2)) : null,
                remainingCapAfter: Number(remainingAfter)
            }
        }
    };
}

function buildBridgeActionResult({ amount, destination, activeNetwork, isAutonomous, capAmount, formattedCap, sourceWallet = null, isPt }) {
    const numAmt = Number(amount || 0);
    const isWithinCap = Boolean(isAutonomous) && numAmt <= capAmount;
    const remainingAfter = Math.max(0, capAmount - numAmt).toFixed(2);
    const resolvedWallet = sourceWallet || (isAutonomous ? 'agent' : 'main');

    let content = '';
    if (isWithinCap) {
        content = isPt
            ? `⚡ **Ponte Autônoma Aprovada:**`
            : `⚡ **Autonomous Bridge Approved:**`;
    } else if (isAutonomous && numAmt > capAmount) {
        content = isPt
            ? `⚠️ **Teto de Segurança Excedido (${formattedCap} USDC):**\nOperações acima do limite exigem confirmação manual.`
            : `⚠️ **Safety Cap Exceeded (${formattedCap} USDC):**\nOperations above your limit require manual confirmation.`;
    } else if (resolvedWallet === 'agent') {
        content = isPt
            ? `🌉 **Ponte CCTP via Agent Wallet:**`
            : `🌉 **CCTP Bridge via Agent Wallet:**`;
    } else {
        content = isPt
            ? `🌉 **Ponte CCTP Preparada:**`
            : `🌉 **Cross-Chain Bridge Prepared:**`;
    }

    return {
        content,
        action: {
            action: "UI_PREPARE_BRIDGE",
            payload: {
                amount,
                destination,
                network: activeNetwork,
                sourceWallet: resolvedWallet,
                isAutonomous: isWithinCap,
                remainingCapAfter: Number(remainingAfter)
            }
        }
    };
}

function resolveInvoiceConversation({ activeMessages, lastUserMsg, activeNetwork, isAutonomous, isPt }) {
    if (!lastUserMsg || typeof lastUserMsg !== 'string') return null;

    const isNonInvoiceTopic = /\b(swap|troca|trocar|bridge|ponte|saldo|balance|carteira|wallet|depositar|dep[oó]sito|deposit|retirar|sacar|saque|withdraw|agente|agent|aut[oô]nomo|autonomous|limite|teto|cap|pool|yield|rendimento|liquidez|rede|network|ajuda|help|cancela|cancel|mudei de ideia|changed my mind|pizza|futebol|clima|tempo|receita|filme|m[uú]sica|cotac|pre[cç]o)\b/i.test(lastUserMsg) || Boolean(extractDestinationFromText(lastUserMsg, false)) || Boolean(extractDestinationFromText(lastUserMsg, true));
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
            ? `⚡ **Fatura B2B Autônoma:**`
            : `⚡ **Autonomous B2B Invoice:**`)
        : (isPt
            ? `🧾 **Fatura B2B Preparada:**`
            : `🧾 **B2B Invoice Prepared:**`);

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
