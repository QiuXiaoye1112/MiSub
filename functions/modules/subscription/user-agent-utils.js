/**
 * User-Agent Utility Functions
 * Handles browser detection and target format determination based on User-Agent strings.
 */

/**
 * 判断是否为浏览器请求（用于伪装/公开页逻辑）
 * 排除常见的代理客户端 User-Agent
 * @param {string} userAgent
 * @returns {boolean}
 */
export function isBrowserAgent(userAgent) {
    if (!userAgent) return false;
    // Common browser keywords - must contain Mozilla and not be a common bot
    const isBrowser = /Mozilla/i.test(userAgent) && /Chrome|Safari|Edge|Opera|Firefox|Via|UCBrowser|Quark|MQQBrowser|Konqueror/i.test(userAgent);
    
    // Common proxy client and bot keywords to exclude
    const isProxyOrBot = /clash|flclash|v2ray|surge|loon|shadowrocket|quantumult|stash|shadowsocks|mihomo|mihomo\.party|meta|nekobox|nekoray|sfi|sfa|sfra|sing-box|surfboard|hiddify|egern|yuetu|月兔|dio|dart|flutter|http-client|okhttp|axios|postman|curl|wget|go-http-client|python|java/i.test(userAgent);

    return isBrowser && !isProxyOrBot;
}

const TARGET_ALIASES = new Map([
    ['clash', 'clash'], ['mihomo', 'clash'],
    ['base64', 'base64'], ['v2ray', 'base64'], ['v2rayn', 'base64'],
    ['v2rayng', 'base64'], ['shadowrocket', 'base64'], ['trojan', 'base64'],
    ['nodes', 'nodes']
]);
const RETIRED_QUERY_KEYS = new Set([
    'singbox', 'sing-box', 'surge', 'loon', 'quanx', 'quantumultx', 'egern',
    'hiddify', 'stash', 'surfboard', 'nekobox', 'nekoray', 'yuetu'
]);
const RETIRED_UA = /sing[- ]?box|surge|loon|quantumult|egern|hiddify|stash|surfboard|neko(?:box|ray)|yuetu|月兔|(?:^|[ /])(?:sfa|sfi|sfm|sfra)\//i;

export function determineTargetFormat(userAgent, searchParams = new URLSearchParams()) {
    const requested = searchParams.get('target')?.trim().toLowerCase();
    if (requested) return TARGET_ALIASES.get(requested) || 'unsupported';

    // Explicit short-form selectors take precedence over UA detection.
    const keys = new Set([...searchParams.keys()].map(key => key.toLowerCase()));
    for (const [key, format] of TARGET_ALIASES) {
        if (keys.has(key)) return format;
    }
    for (const key of keys) {
        if (RETIRED_QUERY_KEYS.has(key)) return 'unsupported';
    }

    const ua = userAgent || '';
    if (RETIRED_UA.test(ua)) return 'unsupported';
    if (/clash|mihomo|(?:^|[ /])cfw(?:[ /]|$)/i.test(ua)) return 'clash';
    return 'base64'; // v2ray, Shadowrocket, and generic/manual access
}

// A URI subscription still needs the destination client: HY2 port hopping is
// represented differently by v2rayN/NG and the native Hysteria URI scheme.
export function determineUriClient(userAgent = '', searchParams = new URLSearchParams()) {
    const clients = new Set(['v2rayn', 'v2rayng', 'v2ray', 'shadowrocket']);
    const requested = searchParams.get('target')?.trim().toLowerCase();
    if (clients.has(requested)) return requested;
    for (const key of searchParams.keys()) {
        if (clients.has(key.toLowerCase())) return key.toLowerCase();
    }
    if (/v2rayng/i.test(userAgent)) return 'v2rayng';
    if (/v2rayn/i.test(userAgent)) return 'v2rayn';
    if (/shadowrocket/i.test(userAgent)) return 'shadowrocket';
    if (/v2ray/i.test(userAgent)) return 'v2ray';
    return 'generic';
}

/**
 * 判断是否为 Mihomo (Clash Meta) 核心或兼容核心
 * 用于启用 Meta 专用语法（如 dialer-proxy）
 * @param {string} userAgent 
 * @param {URLSearchParams} [searchParams]
 * @returns {boolean}
 */
export function isMetaCore(userAgent, searchParams) {
    // 支持通过 URL 参数强制开启 meta 模式 (e.g., &meta=true)
    if (searchParams && (searchParams.get('meta') === '1' || searchParams.get('meta') === 'true')) {
        return true;
    }
    
    if (!userAgent) return false;
    const ua = userAgent.toLowerCase();
    
    // 识别当前 Clash / Mihomo 客户端的内核特征
    // [注意] 我们将 'clash' 放在稍后的位置，并与 core 关键字结合
    const isMetaKeyword = /mihomo|meta|verge|flclash|party/i.test(ua);
    
    // 如果 UA 包含 clash 但不属于已知的传统核心，通常现代客户端都支持/使用 Meta 核心特性
    const isModernClash = ua.includes('clash') && !ua.includes('clash-for-windows') && !ua.includes('clash.for.windows');

    return isMetaKeyword || isModernClash;
}
