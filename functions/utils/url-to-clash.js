import { parseWireguardUri } from './wireguard-compat.js';
import { parseTuicUri } from './tuic-compat.js';
import { parseAnytlsUri } from './anytls-compat.js';

/**
 * 支持特殊参数：dialer-proxy、reality-opts 等
 */

import { applyV2rayParams, vmessConfigToParams } from '../../src/shared/v2ray-transport.js';
import { extractNodeMetadata } from '../modules/utils/metadata-extractor.js';
import { parseHostPort } from '../../src/shared/uri-codec.js';
import { shadowsocksUriToProxy } from '../../src/shared/shadowsocks-uri.js';
import { socksUriToProxy } from '../../src/shared/socks-uri.js';
import { hysteria2UriToProxy } from '../../src/shared/hysteria2-uri.js';

/**
 * 解析 URL 查询参数
 * @param {string} url - 节点 URL
 * @returns {URLSearchParams} 查询参数对象
 */
function parseQueryParams(url) {
    const queryIndex = url.indexOf('?');
    if (queryIndex === -1) return new URLSearchParams();

    const hashIndex = url.indexOf('#');
    const queryString = hashIndex > queryIndex
        ? url.substring(queryIndex + 1, hashIndex)
        : url.substring(queryIndex + 1);

    return new URLSearchParams(queryString);
}

/**
 * 从 URL 提取节点名称
 * @param {string} url - 节点 URL
 * @returns {string} 节点名称
 */
function extractName(url) {
    const hashIndex = url.lastIndexOf('#');
    if (hashIndex === -1) return '';
    try {
        return decodeURIComponent(url.substring(hashIndex + 1));
    } catch {
        return url.substring(hashIndex + 1);
    }
}

/**
 * Base64 解码支持 (处理 URL Safe)
 */
function base64Decode(str) {
    try {
        let normalized = str.replace(/-/g, '+').replace(/_/g, '/');
        while (normalized.length % 4) normalized += '=';
        return decodeURIComponent(escape(atob(normalized)));
    } catch {
        // 回退到纯 atob
        try {
            return atob(str.replace(/-/g, '+').replace(/_/g, '/'));
        } catch {
            return str;
        }
    }
}

/**
 * 将 VLESS URL 转换为 Clash 代理对象
 * @param {string} url - VLESS URL
 * @returns {Object|null} Clash 代理对象
 */
function parseVlessUrl(url) {
    try {
        // vless://uuid@server:port?params#name
        const body = url.substring(8); // 去掉 vless://
        const atIndex = body.indexOf('@');
        if (atIndex === -1) return null;

        const uuid = body.substring(0, atIndex);

        // 解析 server:port
        let serverPart = body.substring(atIndex + 1);
        const queryIndex = serverPart.indexOf('?');
        const hashIndex = serverPart.indexOf('#');

        if (queryIndex !== -1) {
            serverPart = serverPart.substring(0, queryIndex);
        } else if (hashIndex !== -1) {
            serverPart = serverPart.substring(0, hashIndex);
        }

        const { server, port } = parseHostPort(serverPart);
        const params = parseQueryParams(url);
        const name = extractName(url);

        const proxy = {
            name: name || `VLESS-${server}`,
            type: 'vless',
            server,
            port,
            uuid
        };

        return applyV2rayParams(proxy, params);
    } catch (e) {
        console.error('解析 VLESS URL 失败:', e);
        return null;
    }
}

/**
 * 将 Trojan URL 转换为 Clash 代理对象
 * @param {string} url - Trojan URL
 * @returns {Object|null} Clash 代理对象
 */
function parseTrojanUrl(url) {
    try {
        // trojan://password@server:port?params#name
        const body = url.substring(9); // 去掉 trojan://
        const atIndex = body.indexOf('@');
        if (atIndex === -1) return null;

        let password = body.substring(0, atIndex);
        try {
            password = decodeURIComponent(password);
        } catch { }

        let serverPart = body.substring(atIndex + 1);
        const queryIndex = serverPart.indexOf('?');
        const hashIndex = serverPart.indexOf('#');

        if (queryIndex !== -1) {
            serverPart = serverPart.substring(0, queryIndex);
        } else if (hashIndex !== -1) {
            serverPart = serverPart.substring(0, hashIndex);
        }

        const { server, port } = parseHostPort(serverPart);
        const params = parseQueryParams(url);
        const name = extractName(url);

        const proxy = {
            name: name || `Trojan-${server}`,
            type: 'trojan',
            server,
            port,
            password
        };

        return applyV2rayParams(proxy, params);
    } catch (e) {
        console.error('解析 Trojan URL 失败:', e);
        return null;
    }
}

/**
 * 将 VMess URL 转换为 Clash 代理对象
 * @param {string} url - VMess URL
 * @returns {Object|null} Clash 代理对象
 */
function parseVmessUrl(url) {
    try {
        // vmess://base64(json)
        const base64Part = url.substring(8);

        // 标准化 Base64
        let normalized = base64Part.replace(/-/g, '+').replace(/_/g, '/');
        while (normalized.length % 4) normalized += '=';

        // 使用 TextDecoder 正确解码 UTF-8 内容
        const binaryString = atob(normalized);
        const bytes = new Uint8Array(binaryString.length);
        for (let i = 0; i < binaryString.length; i++) {
            bytes[i] = binaryString.charCodeAt(i);
        }
        const jsonStr = new TextDecoder('utf-8').decode(bytes);
        const config = JSON.parse(jsonStr);

        const proxy = {
            name: config.ps || `VMess-${config.add}`,
            type: 'vmess',
            server: config.add || config.host || config.sni || '',
            port: parseInt(config.port),
            uuid: config.id,
            alterId: parseInt(config.aid) || 0,
            cipher: config.scy || 'auto'
        };

        return applyV2rayParams(proxy, vmessConfigToParams(config));
    } catch (e) {
        console.error('解析 VMess URL 失败:', e);
        return null;
    }
}

/**
 * 将 Shadowsocks URL 转换为 Clash 代理对象
 * @param {string} url - Shadowsocks URL
 * @returns {Object|null} Clash 代理对象
 */
function parseSsUrl(url) {
    try {
        return shadowsocksUriToProxy(url);
    } catch {
        return null;
    }
}

/**
 * 将 Hysteria2 URL 转换为 Clash 代理对象
 * @param {string} url - Hysteria2 URL
 * @returns {Object|null} Clash 代理对象
 */
function parseHysteria2Url(url) {
    try {
        return hysteria2UriToProxy(url);
    } catch {
        return null;
    }
}

/**
 * 将 TUIC URL 转换为 Clash 代理对象
 * @param {string} url - TUIC URL
 * @returns {Object|null} Clash 代理对象
 */
function parseTuicUrl(url) {
    try {
        return parseTuicUri(url);
    } catch (error) {
        console.error('Invalid TUIC URI:', error.message);
        return null;
    }
}


/**
* 将 WireGuard URL 转换为 Clash 代理对象
* @param {string} url - WireGuard URL
* @returns {Object|null} Clash 代理对象
*/
function parseWireguardUrl(url) {
    try {
        return parseWireguardUri(url);
    } catch (error) {
        console.error('Invalid WireGuard URI:', error.message);
        return null;
    }
}


/**
* 将 Snell URL 转换为 Clash 代理对象
* @param {string} url - Snell URL
* @returns {Object|null} Clash 代理对象
*/
function parseSnellUrl(url) {
    try {
        const body = url.substring('snell://'.length);
        let psk = '';
        let serverPart = '';
        const atIndex = body.indexOf('@');
        if (atIndex !== -1) {
            psk = body.substring(0, atIndex);
            try { psk = decodeURIComponent(psk); } catch { }
            serverPart = body.substring(atIndex + 1);
        } else {
            serverPart = body;
        }

        const queryIndex = serverPart.indexOf('?');
        const hashIndex = serverPart.indexOf('#');
        let hostPortStr = serverPart;
        if (queryIndex !== -1) {
            hostPortStr = serverPart.substring(0, queryIndex);
        } else if (hashIndex !== -1) {
            hostPortStr = serverPart.substring(0, hashIndex);
        }

        const { server, port } = parseHostPort(hostPortStr);
        const params = parseQueryParams(url);
        const name = extractName(url);

        if (!psk) psk = params.get('psk') || params.get('password') || '';

        const proxy = { name: name || `Snell-${server}`, type: 'snell', server, port, psk };
        const version = params.get('version');
        if (version) proxy.version = parseInt(version);
        const reuse = params.get('reuse');
        if (reuse !== null) proxy.reuse = reuse === 'true';
        const tfo = params.get('tfo');
        if (tfo !== null) proxy.tfo = tfo === 'true';
        const obfs = params.get('obfs');
        const obfsHost = params.get('obfs-host');
        if (obfs || obfsHost) {
            proxy['obfs-opts'] = {};
            if (obfs) proxy['obfs-opts'].mode = obfs;
            if (obfsHost) proxy['obfs-opts'].host = obfsHost;
        }
        if (params.get('udp-relay') === 'true') proxy.udp = true;
        if (params.get('ecn') === 'true' || params.get('ecn') === '1') proxy.ecn = true;
        return proxy;
    } catch (e) {
        console.error('解析 Snell URL 失败:', e);
        return null;
    }
}

/**
 * 将 AnyTLS URL 转换为 Clash 代理对象
 * @param {string} url - AnyTLS URL
 * @returns {Object|null} Clash 代理对象
 */
function parseAnytlsUrl(url) {
    try {
        return parseAnytlsUri(url);
    } catch (error) {
        console.error('Invalid AnyTLS URI:', error.message);
        return null;
    }
}


/**
 * 将 HTTPS URL 转换为 Clash 代理对象
 * @param {string} url - HTTPS URL
 * @returns {Object|null} Clash 代理对象
 */
function parseHysteriaV1Url(url) {
    try {
        const parsed = new URL(url);
        const params = parsed.searchParams;
        const password = decodeURIComponent(parsed.username) || params.get('auth') || params.get('auth-str');
        const server = parsed.hostname.replace(/^\[|\]$/g, '');
        const port = Number(parsed.port || 443);
        if (!server || !password) return null;
        const proxy = { name: extractName(url) || 'Hysteria', type: 'hysteria', server, port, 'auth-str': password };
        for (const [field, aliases] of Object.entries({
            up: ['up', 'up-mbps', 'upmbps'], down: ['down', 'down-mbps', 'downmbps'],
            sni: ['sni', 'peer'], protocol: ['protocol'], obfs: ['obfsParam', 'obfs-password', 'obfs']
        })) {
            const value = aliases.map(key => params.get(key)).find(Boolean);
            if (value) proxy[field] = value;
        }
        if (params.get('alpn')) proxy.alpn = params.get('alpn').split(',');
        if (params.get('insecure') === '1' || params.get('allowInsecure') === '1') proxy['skip-cert-verify'] = true;
        return proxy;
    } catch {
        return null;
    }
}

function parseHttpsUrl(url) {
    try {
        const parsed = new URL(url);
        if ((parsed.pathname && parsed.pathname !== '/') || !parsed.hostname) return null;
        const secure = parsed.protocol === 'https:';
        const server = parsed.hostname.replace(/^\[|\]$/g, '');
        const port = Number(parsed.port || (secure ? 443 : 80));
        const params = parsed.searchParams;
        const name = extractName(url);

        const proxy = {
            name: name || `HTTP${secure ? 'S' : ''}-${server}`,
            type: secure ? 'https' : 'http',
            server,
            port,
            username: decodeURIComponent(parsed.username),
            password: decodeURIComponent(parsed.password)
        };

        if (params.get('sni')) {
            proxy.servername = params.get('sni');
            proxy.sni = params.get('sni');
        } else if (params.get('peer')) {
            proxy.servername = params.get('peer');
            proxy.sni = params.get('peer');
        }

        if (params.get('allowInsecure') === '1' || params.get('insecure') === '1') {
            proxy['skip-cert-verify'] = true;
        }

        proxy.udp = false;
        return proxy;
    } catch (e) {
        console.error('解析 HTTPS URL 失败:', e);
        return null;
    }
}

/**
 * 将 SOCKS5 URL 转换为 Clash 代理对象
 * @param {string} url - SOCKS5 URL
 * @returns {Object|null} Clash 代理对象
 */
function parseSocks5Url(url) {
    try {
        return socksUriToProxy(url);
    } catch {
        return null;
    }
}

/**
 * 将 SSR URL 转换为 Clash 代理对象
 * @param {string} url - SSR URL
 * @returns {Object|null} Clash 代理对象
 */
function parseSsrUrl(url) {
    try {
        const b64 = url.substring(6);
        const decoded = base64Decode(b64);
        
        // server:port:protocol:method:obfs:password_base64/?params
        const mainParts = decoded.split(':');
        if (mainParts.length < 6) return null;

        const server = mainParts[0];
        const port = parseInt(mainParts[1]);
        const protocol = mainParts[2];
        const cipher = mainParts[3];
        const obfs = mainParts[4];
        
        const passwordPart = mainParts[5];
        const passwordEndIndex = passwordPart.indexOf('/');
        const passwordBase64 = passwordEndIndex !== -1 ? passwordPart.substring(0, passwordEndIndex) : passwordPart;
        const password = base64Decode(passwordBase64);

        const proxy = {
            name: `SSR-${server}`,
            type: 'ssr',
            server,
            port,
            protocol,
            cipher,
            obfs,
            password,
            udp: true
        };

        if (passwordEndIndex !== -1) {
            const paramsStr = passwordPart.substring(passwordEndIndex + 2); // skip /?
            const params = new URLSearchParams(paramsStr);
            
            if (params.get('obfsparam')) proxy['obfs-param'] = base64Decode(params.get('obfsparam'));
            if (params.get('protoparam')) proxy['protocol-param'] = base64Decode(params.get('protoparam'));
            if (params.get('remarks')) proxy.name = base64Decode(params.get('remarks'));
            if (params.get('group')) proxy.group = base64Decode(params.get('group'));
            if (params.get('udpport')) proxy.udpport = params.get('udpport');
        }

        return proxy;
    } catch (e) {
        console.error('解析 SSR URL 失败:', e);
        return null;
    }
}

/**
 * 将 SSD URL 转换为 Clash 代理对象
 * @param {string} url - SSD URL
 * @returns {Object|null} Clash 代理对象
 */
function parseSsdUrl(url) {
    try {
        const b64 = url.substring(6);
        const decoded = base64Decode(b64);
        const config = JSON.parse(decoded);
        
        // SSD 通常包含一个数组。这里为了简化，返回第一个有效的。
        // 实际上 SSD 应该被展开，但 builtin 流程目前是 1-to-1 映射。
        // 我们取第一个作为示范。
        if (!config.servers || !config.servers.length) return null;
        
        const s = config.servers[0];
        const proxy = {
            name: s.remarks || `SSD-${s.server}`,
            type: 'ss',
            server: s.server,
            port: s.port,
            cipher: config.encryption || s.encryption || 'aes-256-gcm',
            password: config.password || s.password,
            plugin: s.plugin,
            'plugin-opts': s.plugin_options ? { host: s.plugin_options } : undefined
        };
        
        return proxy;
    } catch (e) {
        console.error('解析 SSD URL 失败:', e);
        return null;
    }
}

/**
 * 将节点 URL 转换为 Clash 代理对象
 * @param {string} url - 节点 URL
 * @returns {Object|null} Clash 代理对象
 */
export function urlToClashProxy(url) {
    if (!url || typeof url !== 'string') return null;

    const lowerUrl = url.toLowerCase();

    if (lowerUrl.startsWith('vless://')) {
        return parseVlessUrl(url);
    } else if (lowerUrl.startsWith('trojan://')) {
        return parseTrojanUrl(url);
    } else if (lowerUrl.startsWith('vmess://')) {
        return parseVmessUrl(url);
    } else if (lowerUrl.startsWith('ssr://')) {
        return parseSsrUrl(url);
    } else if (lowerUrl.startsWith('ssd://')) {
        return parseSsdUrl(url);
    } else if (lowerUrl.startsWith('ss://')) {
        return parseSsUrl(url);
    } else if (lowerUrl.startsWith('hysteria2://') || lowerUrl.startsWith('hy2://')) {
        return parseHysteria2Url(url);
    } else if (lowerUrl.startsWith('hysteria://')) {
        return parseHysteriaV1Url(url);
    } else if (lowerUrl.startsWith('tuic://')) {
        return parseTuicUrl(url);
    } else if (lowerUrl.startsWith('snell://')) {
        return parseSnellUrl(url);
    } else if (lowerUrl.startsWith('wireguard://')) {
        return parseWireguardUrl(url);
    } else if (lowerUrl.startsWith('anytls://')) {
        return parseAnytlsUrl(url);
    } else if (lowerUrl.startsWith('https://') || lowerUrl.startsWith('http://')) {
        return parseHttpsUrl(url);
    } else if (lowerUrl.startsWith('socks5://') || lowerUrl.startsWith('socks://')) {
        return parseSocks5Url(url);
    }

    // 不支持的协议
    return null;
}


/**
 * 批量将节点 URL 转换为 Clash 代理列表
 * @param {string[]} urls - 节点 URL 数组
 * @param {Object} options - 参数增强选项 (tfo, udp, scv 等)
 * @returns {Object[]} Clash 代理对象数组
 */
export function urlsToClashProxies(urls, options = {}) {
    if (!Array.isArray(urls)) return [];

    return urls
        .map(url => {
            const proxy = urlToClashProxy(url);
            if (!proxy) return null;
            
            // [URL 参数覆盖] 补全对 TFO/UDP/SCV 的映射
            if (options.enableTfo !== undefined) proxy.tfo = options.enableTfo;
            
            if (options.enableUdp !== undefined) {
                const type = (proxy.type || '').toLowerCase();
                const isNativeUdp = ['hysteria2', 'hy2', 'tuic', 'hysteria', 'wireguard'].includes(type);
                
                if (options.enableUdp) {
                    proxy.udp = true;
                } else if (!isNativeUdp) {
                    proxy.udp = false;
                } else {
                    proxy.udp = true; // 原生 UDP 协议即便开关关闭也保持开启
                }
            }
            
            if (typeof options.skipCertVerify === 'boolean') proxy['skip-cert-verify'] = options.skipCertVerify;

            // [智能增强] 注入元数据
            proxy.metadata = extractNodeMetadata(proxy.name);
            
            // [自动补全] 仅在名称中完全没有国旗/地球 Emoji 时才尝试补全，避免重复添加或干扰用户重命名
            const HAS_EMOJI_REGEX = /([\u{1F1E6}-\u{1F1FF}]{2}|[\u{1F30D}-\u{1F30F}])/u;
            if (options.addFlagEmoji !== false && proxy.metadata.flag && !HAS_EMOJI_REGEX.test(proxy.name)) {
                proxy.name = `${proxy.metadata.flag} ${proxy.name}`;
            }
            
            return proxy;
        })
        .filter(proxy => proxy !== null);
}

/**
 * 生成完整的 Clash 配置
 * @param {string[]} urls - 节点 URL 数组
 * @param {Object} options - 配置选项
 * @returns {string} Clash YAML 配置
 */
export function generateClashConfig(urls, options = {}) {
    const proxies = urlsToClashProxies(urls, options);

    if (proxies.length === 0) {
        return '';
    }

    // 构建 YAML（简化版，不使用 js-yaml 以减少依赖）
    let yaml = 'proxies:\n';

    for (const proxy of proxies) {
        // [元数据清理] 移除内部元数据字段，避免污染 YAML
        const { metadata, ...rest } = proxy;
        yaml += `  - ${JSON.stringify(rest)}\n`;
    }

    return yaml;
}
