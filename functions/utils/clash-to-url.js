import { convertV2rayProxyToUrl } from '../../src/shared/v2ray-transport.js';
import { wireguardProxyToUri } from './wireguard-compat.js';
import { tuicProxyToUri } from './tuic-compat.js';
import { anytlsProxyToUri } from './anytls-compat.js';
import { formatUriHost } from '../../src/shared/uri-codec.js';
import { shadowsocksProxyToUri } from '../../src/shared/shadowsocks-uri.js';
import { socksProxyToUri } from '../../src/shared/socks-uri.js';
import { hysteria2ProxyToUri } from '../../src/shared/hysteria2-uri.js';

function base64Encode(str) {
    return btoa(unescape(encodeURIComponent(str)));
}

function base64UrlSafeEncode(str) {
    return base64Encode(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function convertClashProxyToUrl(proxy) {
    try {
        const type = (proxy.type || '').toLowerCase();
        // WireGuard peers need no top-level endpoint. These protocol adapters
        // own their schema and must run before the common host/port guard.
        if (type === 'wireguard') return wireguardProxyToUri(proxy);
        if (type === 'tuic') return tuicProxyToUri(proxy);
        if (type === 'anytls') return anytlsProxyToUri(proxy);
        if (type === 'ss' || type === 'shadowsocks') return shadowsocksProxyToUri(proxy);
        if (type === 'socks5' || type === 'socks') return socksProxyToUri(proxy);
        if (type === 'hysteria2' || type === 'hy2' || type === 'hy') return hysteria2ProxyToUri(proxy);
        const name = proxy.name || 'Untitled';
        const server = type === 'vmess'
            ? String(proxy.server || '').replace(/^\[|\]$/g, '')
            : formatUriHost(proxy.server);
        const port = proxy.port;

        if (!server || !port) return null;

        if (type === 'ssr' || type === 'shadowsocksr') {
            const password = base64UrlSafeEncode(proxy.password);
            const params = `obfs=${proxy.obfs || 'plain'}&obfsparam=${base64UrlSafeEncode(proxy['obfs-param'] || '')}&protocol=${proxy.protocol || 'origin'}&protoparam=${base64UrlSafeEncode(proxy['protocol-param'] || '')}&remarks=${base64UrlSafeEncode(name)}`;
            const ssrBody = `${server}:${port}:${proxy.protocol || 'origin'}:${proxy.cipher || 'none'}:${proxy.obfs || 'plain'}:${password}/?${params}`;
            return `ssr://${base64UrlSafeEncode(ssrBody)}`;
        }

        if (type === 'vmess' || type === 'trojan' || type === 'vless') {
            return convertV2rayProxyToUrl(proxy);
        }

        if (type === 'hysteria') {
            const params = [];
            const password = proxy['auth-str'] || proxy.password || proxy.auth || '';
            if (proxy.protocol) params.push(`protocol=${encodeURIComponent(proxy.protocol)}`);
            if (proxy.obfs) params.push(`obfsParam=${encodeURIComponent(proxy.obfs)}`);
            if (Array.isArray(proxy.alpn)) params.push(`alpn=${encodeURIComponent(proxy.alpn.join(','))}`);
            if (proxy.sni !== undefined) params.push(`sni=${encodeURIComponent(proxy.sni)}`);
            if (proxy.skipCertVerify || proxy['skip-cert-verify']) params.push('insecure=1');
            if (proxy.up || proxy['up-mbps']) params.push(`up=${encodeURIComponent(proxy.up || proxy['up-mbps'])}`);
            if (proxy.down || proxy['down-mbps']) params.push(`down=${encodeURIComponent(proxy.down || proxy['down-mbps'])}`);
            const query = params.length > 0 ? `?${params.join('&')}` : '';
            return `hysteria://${encodeURIComponent(password)}@${server}:${port}${query}#${encodeURIComponent(name)}`;
        }

        if (type === 'http' || type === 'https') {
            const auth = proxy.username || proxy.password
                ? `${encodeURIComponent(proxy.username || '')}:${encodeURIComponent(proxy.password || '')}@`
                : '';
            const scheme = type === 'https' || proxy.tls === true ? 'https' : 'http';
            const params = new URLSearchParams();
            const sni = proxy.sni || proxy.servername;
            if (sni) params.set('sni', sni);
            if (proxy.skipCertVerify || proxy['skip-cert-verify']) params.set('insecure', '1');
            const query = params.size ? `?${params}` : '';
            return `${scheme}://${auth}${server}:${port}${query}#${encodeURIComponent(name)}`;
        }

        if (type === 'snell') {
            const params = [];
            if (proxy.version) params.push(`version=${proxy.version}`);
            if (proxy.reuse !== undefined) params.push(`reuse=${proxy.reuse}`);
            if (proxy.tfo !== undefined) params.push(`tfo=${proxy.tfo}`);
            const obfsOpts = proxy['obfs-opts'] || proxy.pluginOpts;
            if (obfsOpts) {
                if (obfsOpts.mode) params.push(`obfs=${obfsOpts.mode}`);
                if (obfsOpts.host) params.push(`obfs-host=${encodeURIComponent(obfsOpts.host)}`);
            }
            if (proxy.ecn) params.push('ecn=true');
            const psk = proxy.psk || proxy.password || '';
            const query = params.length > 0 ? `?${params.join('&')}` : '';
            return `snell://${encodeURIComponent(psk)}@${server}:${port}${query}#${encodeURIComponent(name)}`;
        }

        if (type === 'naive' || proxy.protocol === 'naive') {
            const username = proxy.username || '';
            const password = proxy.password || '';
            const auth = username && password ? `${encodeURIComponent(username)}:${encodeURIComponent(password)}@` : '';
            const params = [];
            if (proxy.padding !== undefined) params.push(`padding=${proxy.padding}`);
            if (proxy['extra-headers']) params.push(`extra-headers=${encodeURIComponent(proxy['extra-headers'])}`);
            const query = params.length > 0 ? `?${params.join('&')}` : '';
            const scheme = proxy.quic ? 'naive+quic' : 'naive+https';
            return `${scheme}://${auth}${server}:${port}${query}#${encodeURIComponent(name)}`;
        }

        return null;
    } catch (e) {
        console.error('Error converting proxy:', e);
        return null;
    }
}
