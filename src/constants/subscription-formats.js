/**
 * 订阅格式常量
 * @author MiSub Team
 */

export const SUBSCRIPTION_FORMATS = {
    BASE64: 'base64',
    CLASH: 'clash'
};

export const SUBSCRIPTION_CLIENT_CHOICES = [
    { id: 'clash', name: 'Clash / Mihomo', target: SUBSCRIPTION_FORMATS.CLASH },
    { id: 'v2ray', name: 'V2Ray', target: SUBSCRIPTION_FORMATS.BASE64 },
    { id: 'shadowrocket', name: '小火箭 / Shadowrocket', target: SUBSCRIPTION_FORMATS.BASE64 }
];

export const NODE_PROTOCOLS = {
    SS: 'ss',
    SSR: 'ssr',
    VMESS: 'vmess',
    VLESS: 'vless',
    TROJAN: 'trojan',
    HYSTERIA2: 'hysteria2',
    HY2: 'hy2',
    HY: 'hy',
    TUIC: 'tuic',
    ANYTLS: 'anytls',
    SOCKS5: 'socks5'
};

export const USER_AGENT_MAPPING = [
    ['flclash', SUBSCRIPTION_FORMATS.CLASH],
    ['flyclash', SUBSCRIPTION_FORMATS.CLASH],
    ['mihomo', SUBSCRIPTION_FORMATS.CLASH],
    ['clash.meta', SUBSCRIPTION_FORMATS.CLASH],
    ['clash-verge', SUBSCRIPTION_FORMATS.CLASH],
    ['shadowrocket', SUBSCRIPTION_FORMATS.BASE64],
    ['v2rayng', SUBSCRIPTION_FORMATS.BASE64],
    ['v2rayn', SUBSCRIPTION_FORMATS.BASE64],
    ['clash', SUBSCRIPTION_FORMATS.CLASH]
];
