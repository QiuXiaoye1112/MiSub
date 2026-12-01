import { socksProxyToUri } from '../../../shared/socks-uri.js';

/** SOCKS5 认证、TLS 和 UDP 在前端与订阅转换中使用相同的 URI 编码。 */
export function convertSocks5ToUrl(proxy) {
    try {
        return socksProxyToUri(proxy);
    } catch {
        return null;
    }
}
