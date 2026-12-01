import { base64Encode } from '../common/base64.js';
import { shadowsocksProxyToUri } from '../../../shared/shadowsocks-uri.js';

/**
 * Shadowsocks配置转换为URL
 * 支持完整参数：SS2022、插件(obfs/v2ray-plugin)、UDP
 */
export function convertShadowsocksToUrl(proxy) {
    try {
        return shadowsocksProxyToUri(proxy);
    } catch {
        return null;
    }
}

/**
 * ShadowsocksR配置转换为URL
 */
export function convertShadowsocksRToUrl(proxy) {
    try {
        if (!proxy.server || !proxy.port || !proxy.password) {
            return null;
        }

        // SSR URL 格式: ssr://base64(server:port:protocol:method:obfs:base64(password)/?params)
        const password64 = base64Encode(proxy.password);
        const remarks64 = base64Encode(proxy.name || 'SSR');

        const baseStr = [
            proxy.server,
            proxy.port,
            proxy.protocol || 'origin',
            proxy.cipher || 'rc4-md5',
            proxy.obfs || 'plain',
            password64
        ].join(':');

        // 可选参数
        const params = [];
        params.push(`remarks=${remarks64}`);

        if (proxy['obfs-param']) {
            params.push(`obfsparam=${base64Encode(proxy['obfs-param'])}`);
        }
        if (proxy['protocol-param']) {
            params.push(`protoparam=${base64Encode(proxy['protocol-param'])}`);
        }
        if (proxy.group) {
            params.push(`group=${base64Encode(proxy.group)}`);
        }

        const fullStr = params.length > 0
            ? `${baseStr}/?${params.join('&')}`
            : baseStr;

        return `ssr://${base64Encode(fullStr)}`;
    } catch (e) {
        console.error('ShadowsocksR转换失败:', e);
        return null;
    }
}
