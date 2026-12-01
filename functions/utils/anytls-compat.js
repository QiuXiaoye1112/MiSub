import { formatUriHost, parseBoolean, parseHostPort, parsePort, splitProxyUri } from '../../src/shared/uri-codec.js';

const STRING_FIELDS = {
    'client-fingerprint': ['fp', 'client-fingerprint'],
    'client-metadata': ['client-metadata', 'client_metadata'],
    fingerprint: ['pcs', 'fingerprint'],
    'name-cert-verify': ['vcn', 'name-cert-verify'],
    'dialer-proxy': ['dp']
};
const SESSION_FIELDS = ['idle-session-check-interval', 'idle-session-timeout', 'min-idle-session'];

function decode(value) {
    try { return decodeURIComponent(value); } catch { return value; }
}

function first(params, keys) {
    for (const key of keys) if (params.has(key)) return params.get(key);
    return undefined;
}

function sessionValue(value, key) {
    const match = String(value).trim().match(/^(\d+)(s)?$/);
    if (!match || (key === 'min-idle-session' && match[2]) || !Number.isSafeInteger(Number(match[1]))) {
        throw new Error(`Invalid AnyTLS ${key}`);
    }
    return Number(match[1]);
}

export function anytlsProxyToUri(proxy) {
    if (!proxy.server) throw new Error('AnyTLS server is required');
    const params = new URLSearchParams();
    if (proxy.sni !== undefined || proxy.servername !== undefined) params.set('sni', proxy.sni ?? proxy.servername);
    if (proxy.alpn) params.set('alpn', Array.isArray(proxy.alpn) ? proxy.alpn.join(',') : proxy.alpn);
    const insecure = parseBoolean(proxy['skip-cert-verify']);
    if (insecure !== undefined) params.set('insecure', insecure ? '1' : '0');
    for (const [field, keys] of Object.entries(STRING_FIELDS)) {
        if (proxy[field] !== undefined) params.set(keys[0], String(proxy[field]));
    }
    for (const field of SESSION_FIELDS) {
        if (proxy[field] !== undefined) params.set(field, String(sessionValue(proxy[field], field)));
    }
    for (const field of ['disable-reuse', 'udp']) {
        const boolean = parseBoolean(proxy[field]);
        if (boolean !== undefined) params.set(field, boolean ? '1' : '0');
    }
    return `anytls://${encodeURIComponent(proxy.password ?? '')}@${formatUriHost(proxy.server)}:${parsePort(proxy.port ?? 443)}${params.size ? `?${params}` : ''}#${encodeURIComponent(proxy.name || 'Untitled')}`;
}

export function parseAnytlsUri(value) {
    const uri = splitProxyUri(value);
    if (uri.scheme !== 'anytls') throw new Error('Invalid AnyTLS URI');
    const { server, port } = parseHostPort(uri.endpoint);
    const params = uri.params;
    const proxy = { name: decode(uri.fragment) || `AnyTLS-${server}`, type: 'anytls', server, port, password: decode(uri.userInfo ?? '') };
    const sni = params.get('sni') ?? params.get('peer');
    if (sni !== null) proxy.sni = sni;
    if (params.has('alpn')) proxy.alpn = params.get('alpn').split(',').filter(Boolean);
    const insecure = parseBoolean(first(params, ['insecure', 'allowInsecure']));
    if (insecure !== undefined) proxy['skip-cert-verify'] = insecure;
    for (const [field, keys] of Object.entries(STRING_FIELDS)) {
        const fieldValue = first(params, keys);
        if (fieldValue !== undefined) proxy[field] = fieldValue;
    }
    for (const field of SESSION_FIELDS) {
        const fieldValue = first(params, [field, field.replaceAll('-', '_')]);
        if (fieldValue !== undefined) proxy[field] = sessionValue(fieldValue, field);
    }
    const disableReuse = parseBoolean(first(params, ['disable-reuse', 'disable_reuse']));
    if (disableReuse !== undefined) proxy['disable-reuse'] = disableReuse;
    proxy.udp = parseBoolean(params.get('udp')) ?? true;
    return proxy;
}
