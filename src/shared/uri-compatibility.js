import { hasSip003Flag, shadowsocksUriToProxy } from './shadowsocks-uri.js';
import { socksUriToProxy } from './socks-uri.js';
import { parseBoolean, parseHysteria2Endpoint, splitProxyUri } from './uri-codec.js';

/**
 * URI importer capabilities, not the capabilities of a separately configured
 * core. Codes starting with unsupported- prevent a misleading usable export;
 * ignored- codes describe a setting for which the client applies its default.
 * Sources: 2dust/v2rayN ServiceLib/Handler/Fmt/{Shadowsocks,Socks,Hysteria2}Fmt.cs
 * and 2dust/v2rayNG app/src/main/java/com/v2ray/ang/fmt/*Fmt.kt.
 * Messages deliberately contain no node name, address, credentials or options.
 */
export function getUriCompatibilityWarnings(url, { target = '' } = {}) {
    const client = String(target).toLowerCase();
    if (!['v2rayn', 'v2rayng', 'v2ray'].includes(client)) return [];
    const issues = [];
    const add = (code, message) => issues.push({ code, message });
    try {
        if (/^ss:\/\//i.test(url)) {
            const proxy = shadowsocksUriToProxy(url);
            if (proxy['udp-over-tcp'] === true) add('unsupported-ss-uot', '目标客户端的 SS 分享链接导入器不读取 UDP-over-TCP 设置。');
            if (!proxy.plugin) return issues;
            const opts = proxy['plugin-opts'] || {};
            if (proxy.plugin === 'obfs') {
                if (opts.mode !== 'http') add('unsupported-ss-plugin-mode', '目标客户端的 SS URI 导入器仅映射 obfs=http，不支持此插件模式。');
                if (client === 'v2rayn' && !opts.host) add('unsupported-ss-plugin-options', 'v2rayN 的 obfs=http 分享链接必须明确提供 obfs-host。');
                if (Object.keys(opts).some(key => !['mode', 'host'].includes(key))) add('unsupported-ss-plugin-options', '目标客户端的 SS URI 导入器不能保留此 obfs 插件的额外选项。');
                if (typeof opts.host === 'string' && /[\\;=:]/.test(opts.host)) add('unsupported-ss-plugin-escaping', '目标客户端不能完整解析此插件选项的 SIP003 转义。');
            } else if (proxy.plugin === 'v2ray-plugin' && client === 'v2rayn') {
                if (opts.mode && opts.mode !== 'websocket') add('unsupported-ss-plugin-mode', 'v2rayN 的 SS URI 导入器只映射 v2ray-plugin WebSocket 模式。');
                if (opts.mux === undefined || (typeof opts.mux === 'number' ? opts.mux !== 0 : parseBoolean(opts.mux) !== false)) add('unsupported-ss-plugin-mux', 'v2rayN 不接受启用多路复用的 v2ray-plugin 分享链接；该插件默认启用多路复用。');
                const tlsEnabled = typeof opts.tls === 'number' ? opts.tls !== 0 : parseBoolean(opts.tls) === true;
                if (tlsEnabled && !hasSip003Flag(splitProxyUri(url).params.get('plugin'), 'tls')) add('unsupported-ss-plugin-tls-flag', 'v2rayN 的插件导入器只识别独立 tls 标志，不识别 tls=1 或 tls=true。');
                if (Object.keys(opts).some(key => !['mode', 'host', 'path', 'tls', 'certRaw', 'mux'].includes(key))) add('unsupported-ss-plugin-options', 'v2rayN 的 SS URI 导入器不能保留此插件的额外或结构化选项。');
                if ((typeof opts.path === 'string' && /[;:]/.test(opts.path)) || (typeof opts.host === 'string' && /[\\;=:]/.test(opts.host))) add('unsupported-ss-plugin-escaping', 'v2rayN 不能完整解析此插件选项的 SIP003 转义。');
            } else {
                add('unsupported-ss-plugin', '目标客户端的 SS 分享链接导入器不支持此插件；插件不能移除后作为普通 SS 导出。');
            }
        } else if (/^socks5?:\/\//i.test(url)) {
            const proxy = socksUriToProxy(url);
            if (proxy.tls === true) add('unsupported-socks-tls', '目标客户端的 SOCKS 分享链接导入器不读取 TLS 设置。');
            if (proxy.username?.includes(':')) add('unsupported-socks-username', '目标客户端不能通过分享链接保留包含冒号的 SOCKS 用户名。');
        } else if (/^(?:hy2|hysteria2):\/\//i.test(url)) {
            const { params } = parseHysteria2Endpoint(url);
            if (['hop-interval', 'hopInterval', 'hop_interval'].some(key => params.has(key))) add('ignored-hy2-hop-interval', '目标客户端的 HY2 分享链接导入器不读取跳跃间隔，将使用客户端的配置值。');
        }
    } catch {
        add('unsupported-invalid-uri', '节点分享链接格式无效。');
    }
    return issues;
}
