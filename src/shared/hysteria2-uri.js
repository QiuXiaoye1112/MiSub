import { formatUriHost, normalizePortRange, parseBoolean, parseHysteria2Endpoint, parsePort } from './uri-codec.js';

function parseHopInterval(value) {
    const text = String(value).trim();
    // Mihomo treats zero (or an empty value) as its default interval.
    if (text === '' || (/^\d+$/.test(text) && Number.isSafeInteger(Number(text)))) return Number(text);
    const range = text.match(/^(\d+)-(\d+)$/);
    if (range && Number.isSafeInteger(Number(range[1])) && Number.isSafeInteger(Number(range[2])) && Number(range[2]) >= Number(range[1])) return `${range[1]}-${range[2]}`;
    throw new Error('Invalid Hysteria2 hop interval');
}

export function hysteria2ProxyToUri(proxy) {
    if (!proxy.server) return null;
    const password = proxy.password ?? proxy.auth ?? proxy['auth-str'];
    if (password === undefined || password === null) return null;
    const ports = proxy.ports !== undefined && proxy.ports !== '' ? normalizePortRange(proxy.ports) : undefined;
    const port = ports || parsePort(proxy.port ?? 443);
    const params = new URLSearchParams();
    for (const [key, value] of [
        ['sni', proxy.sni ?? proxy.servername], ['obfs', proxy.obfs], ['obfs-password', proxy['obfs-password']],
        ['pinSHA256', proxy.fingerprint], ['fp', proxy['client-fingerprint']],
        ['up', proxy.up ?? proxy['up-mbps']], ['down', proxy.down ?? proxy['down-mbps']],
        ['dp', proxy['dialer-proxy']]
    ]) if (value !== undefined && value !== null) params.set(key, String(value));
    if (proxy.alpn !== undefined) params.set('alpn', Array.isArray(proxy.alpn) ? proxy.alpn.join(',') : proxy.alpn);
    const hop = proxy['hop-interval'] ?? proxy.hopInterval;
    if (hop !== undefined) params.set('hop-interval', String(parseHopInterval(hop)));
    for (const [key, value] of [
        ['insecure', proxy['skip-cert-verify'] ?? proxy.skipCertVerify], ['lazy', proxy.lazy], ['fastopen', proxy['fast-open']]
    ]) {
        const bool = parseBoolean(value);
        if (bool !== undefined) params.set(key, bool ? '1' : '0');
    }
    return `hysteria2://${encodeURIComponent(String(password))}@${formatUriHost(proxy.server)}:${port}${params.size ? `?${params}` : ''}#${encodeURIComponent(proxy.name || 'Hysteria2')}`;
}

export function hysteria2UriToProxy(url) {
    const uri = parseHysteria2Endpoint(url);
    if (uri.userInfo === null) throw new Error('Missing Hysteria2 authentication');
    let name;
    try { name = decodeURIComponent(uri.fragment); } catch { name = uri.fragment; }
    const proxy = { name: name || `Hysteria2-${uri.server}`, type: 'hysteria2', server: uri.server, port: uri.port, password: decodeURIComponent(uri.userInfo) };
    if (uri.ports) proxy.ports = uri.ports;
    const sni = uri.params.get('sni') ?? uri.params.get('peer');
    if (sni !== null) proxy.sni = proxy.servername = sni;
    for (const [queryKey, key] of [
        ['obfs', 'obfs'], ['obfs-password', 'obfs-password'], ['pinSHA256', 'fingerprint'],
        ['fp', 'client-fingerprint'], ['up', 'up'], ['down', 'down'], ['dp', 'dialer-proxy']
    ]) if (uri.params.has(queryKey)) proxy[key] = uri.params.get(queryKey);
    if (uri.params.has('alpn')) proxy.alpn = uri.params.get('alpn').split(',').filter(Boolean);
    const hop = uri.params.get('hop-interval') ?? uri.params.get('hopInterval') ?? uri.params.get('hop_interval');
    if (hop !== null) proxy['hop-interval'] = parseHopInterval(hop);
    for (const [key, value] of [
        ['skip-cert-verify', uri.params.get('insecure') ?? uri.params.get('allowInsecure')],
        ['lazy', uri.params.get('lazy')], ['fast-open', uri.params.get('fastopen')]
    ]) {
        const bool = parseBoolean(value);
        if (bool !== undefined) proxy[key] = bool;
    }
    return proxy;
}
