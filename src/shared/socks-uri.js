import { decodeBase64Utf8, formatUriHost, parseBoolean, parseHostPort, parsePort, splitProxyUri } from './uri-codec.js';

export function socksProxyToUri(proxy) {
    if (!proxy.server) return null;
    const auth = proxy.username !== undefined || proxy.password !== undefined
        ? `${encodeURIComponent(proxy.username ?? '')}:${encodeURIComponent(proxy.password ?? '')}@` : '';
    const params = new URLSearchParams();
    for (const key of ['tls', 'udp']) {
        const value = parseBoolean(proxy[key]);
        if (value !== undefined) params.set(key, value ? '1' : '0');
    }
    const insecure = parseBoolean(proxy['skip-cert-verify'] ?? proxy.skipCertVerify);
    if (insecure !== undefined) params.set('allowInsecure', insecure ? '1' : '0');
    const sni = proxy.sni ?? proxy.servername;
    if (sni !== undefined) params.set('sni', sni);
    if (proxy['client-fingerprint'] !== undefined) params.set('fp', proxy['client-fingerprint']);
    if (proxy.fingerprint !== undefined) params.set('pinSHA256', proxy.fingerprint);
    if (proxy['name-cert-verify'] !== undefined) params.set('name-cert-verify', proxy['name-cert-verify']);
    return `socks5://${auth}${formatUriHost(proxy.server)}:${parsePort(proxy.port)}${params.size ? `?${params}` : ''}#${encodeURIComponent(proxy.name || 'SOCKS5')}`;
}

export function socksUriToProxy(url) {
    const uri = splitProxyUri(url);
    if (uri.scheme !== 'socks5' && uri.scheme !== 'socks') throw new Error('Not a SOCKS URI');
    const { server, port } = parseHostPort(uri.endpoint, { defaultPort: 1080 });
    let name;
    try { name = decodeURIComponent(uri.fragment); } catch { name = uri.fragment; }
    const proxy = { name: name || `SOCKS5-${server}`, type: 'socks5', server, port, udp: false };
    if (uri.userInfo !== null && uri.userInfo !== '') {
        const plain = uri.userInfo.includes(':');
        const credentials = plain ? uri.userInfo : decodeBase64Utf8(decodeURIComponent(uri.userInfo));
        const colon = credentials.indexOf(':');
        if (colon < 0) throw new Error('Invalid SOCKS credentials');
        proxy.username = plain ? decodeURIComponent(credentials.slice(0, colon)) : credentials.slice(0, colon);
        proxy.password = plain ? decodeURIComponent(credentials.slice(colon + 1)) : credentials.slice(colon + 1);
    }
    for (const key of ['tls', 'udp']) {
        const value = parseBoolean(uri.params.get(key) ?? (key === 'tls' ? uri.params.get('secure') : undefined));
        if (value !== undefined) proxy[key] = value;
    }
    const insecure = parseBoolean(uri.params.get('allowInsecure') ?? uri.params.get('insecure'));
    if (insecure !== undefined) proxy['skip-cert-verify'] = insecure;
    const sni = uri.params.get('sni') ?? uri.params.get('peer');
    if (sni !== null) proxy.sni = proxy.servername = sni;
    if (uri.params.has('fp')) proxy['client-fingerprint'] = uri.params.get('fp');
    if (uri.params.has('pinSHA256')) proxy.fingerprint = uri.params.get('pinSHA256');
    if (uri.params.has('name-cert-verify')) proxy['name-cert-verify'] = uri.params.get('name-cert-verify');
    return proxy;
}
