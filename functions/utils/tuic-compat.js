import { formatUriHost, parseBoolean, parseHostPort, parsePort, splitProxyUri } from '../../src/shared/uri-codec.js';

const STRING_FIELDS = {
    'congestion-controller': ['congestion_control', 'congestion-control', 'congestion-controller'],
    'udp-relay-mode': ['udp_relay_mode', 'udp-relay-mode'],
    'bbr-profile': ['bbr_profile', 'bbr-profile'],
    ip: ['ip'],
    fingerprint: ['fingerprint', 'pcs'],
    'name-cert-verify': ['vcn', 'name-cert-verify'],
    'dialer-proxy': ['dp']
};
const BOOLEAN_FIELDS = {
    'skip-cert-verify': ['allow_insecure', 'allowInsecure', 'insecure'],
    'udp-over-stream': ['udp_over_stream', 'udp-over-stream'],
    'reduce-rtt': ['zero_rtt_handshake', 'zero-rtt-handshake', 'reduce_rtt', 'reduce-rtt'],
    'disable-sni': ['disable_sni', 'disable-sni'],
    'fast-open': ['fast_open', 'fast-open']
};
const NUMBER_FIELDS = {
    'request-timeout': ['request_timeout', 'request-timeout'],
    'heartbeat-interval': ['heartbeat_interval', 'heartbeat-interval', 'heartbeat'],
    cwnd: ['cwnd'],
    'max-udp-relay-packet-size': ['max_udp_relay_packet_size', 'max-udp-relay-packet-size'],
    'max-open-streams': ['max_open_streams', 'max-open-streams'],
    'udp-over-stream-version': ['udp_over_stream_version', 'udp-over-stream-version']
};

function decode(value) {
    try { return decodeURIComponent(value); } catch { return value; }
}

function first(params, names) {
    for (const name of names) if (params.has(name)) return params.get(name);
    return undefined;
}

function numeric(value, field) {
    const match = String(value).trim().match(/^(\d+(?:\.\d+)?)(ms|s|m|h)?$/i);
    const duration = ['request-timeout', 'heartbeat-interval'].includes(field);
    if (!match || (match[2] && !duration)) throw new Error(`Invalid TUIC ${field}`);
    const scale = match[2] ? { ms: 1, s: 1000, m: 60000, h: 3600000 }[match[2].toLowerCase()] : 1;
    const number = Number(match[1]) * scale;
    if (!Number.isSafeInteger(number)) throw new Error(`Invalid TUIC ${field}`);
    return number;
}

export function tuicProxyToUri(proxy) {
    if (!proxy.server || !proxy.port) throw new Error('TUIC endpoint is required');
    const params = new URLSearchParams();
    const hasToken = proxy.token !== undefined && proxy.token !== '';
    const hasUuid = proxy.uuid !== undefined && proxy.uuid !== '';
    if (hasToken && hasUuid) throw new Error('TUIC v4 token and v5 UUID cannot be combined');
    let auth;
    if (hasToken) {
        auth = encodeURIComponent(proxy.token);
        params.set('version', '4');
    } else {
        if (!hasUuid) throw new Error('TUIC v5 UUID is required');
        auth = `${encodeURIComponent(proxy.uuid)}:${encodeURIComponent(proxy.password ?? '')}`;
    }
    if (proxy.sni !== undefined || proxy.servername !== undefined) params.set('sni', proxy.sni ?? proxy.servername);
    if (proxy.alpn) params.set('alpn', Array.isArray(proxy.alpn) ? proxy.alpn.join(',') : proxy.alpn);
    for (const [field, keys] of Object.entries(STRING_FIELDS)) {
        const value = proxy[field] ?? (field === 'congestion-controller' ? proxy['congestion-control'] ?? proxy.congestion : undefined);
        if (value !== undefined) params.set(keys[0], String(value));
    }
    for (const [field, keys] of Object.entries(BOOLEAN_FIELDS)) {
        const value = field === 'reduce-rtt' ? proxy['zero-rtt-handshake'] ?? proxy[field] : proxy[field];
        const boolean = parseBoolean(value);
        if (boolean !== undefined) params.set(keys[0], boolean ? '1' : '0');
    }
    for (const [field, keys] of Object.entries(NUMBER_FIELDS)) {
        const value = proxy[field] ?? (field === 'heartbeat-interval' ? proxy.heartbeat : undefined);
        if (value !== undefined) params.set(keys[0], String(numeric(value, field)));
    }
    return `tuic://${auth}@${formatUriHost(proxy.server)}:${parsePort(proxy.port)}${params.size ? `?${params}` : ''}#${encodeURIComponent(proxy.name || 'Untitled')}`;
}

export function parseTuicUri(value) {
    const uri = splitProxyUri(value);
    if (uri.scheme !== 'tuic' || uri.userInfo === null) throw new Error('Invalid TUIC URI');
    const { server, port } = parseHostPort(uri.endpoint);
    const proxy = { name: decode(uri.fragment) || `TUIC-${server}`, type: 'tuic', server, port };
    const params = uri.params;
    const auth = decode(uri.userInfo);
    const separator = auth.indexOf(':');
    // N can encode the entire uuid:password userinfo. Decode once, then split
    // only the FIRST colon so all remaining password characters survive.
    if (params.get('version') === '4' || params.get('v') === '4' || separator === -1) {
        if (!auth) throw new Error('TUIC v4 token is required');
        proxy.token = auth;
    } else {
        proxy.uuid = auth.slice(0, separator);
        proxy.password = auth.slice(separator + 1);
        if (!proxy.uuid) throw new Error('TUIC v5 UUID is required');
    }
    const sni = params.get('sni');
    if (sni !== null) proxy.sni = sni;
    if (params.has('alpn')) proxy.alpn = params.get('alpn').split(',').filter(Boolean);
    for (const [field, keys] of Object.entries(STRING_FIELDS)) {
        const fieldValue = first(params, keys);
        if (fieldValue !== undefined) proxy[field] = fieldValue;
    }
    for (const [field, keys] of Object.entries(BOOLEAN_FIELDS)) {
        const boolean = parseBoolean(first(params, keys));
        if (boolean !== undefined) proxy[field] = boolean;
    }
    for (const [field, keys] of Object.entries(NUMBER_FIELDS)) {
        const fieldValue = first(params, keys);
        if (fieldValue !== undefined) proxy[field] = numeric(fieldValue, field);
    }
    proxy.udp = true;
    return proxy;
}

export function getTuicUriExportIssue(value, { target = '' } = {}) {
    if (!/^tuic:\/\//i.test(String(value))) return null;
    try {
        const proxy = parseTuicUri(value);
        if (!Object.hasOwn(proxy, 'token')) return null;
        const client = String(target).toLowerCase();
        if (client === 'clash' || client === 'mihomo') return null;
        const unsupported = ['v2ray', 'v2rayn', 'v2rayng'].includes(client);
        return {
            code: unsupported ? 'tuic-v4-uri-unsupported' : 'tuic-v4-uri-unverified',
            severity: unsupported ? 'unsupported' : 'warning',
            name: proxy.name,
            message: unsupported
                ? 'This v2ray client does not support TUIC v4 token configuration.'
                : 'TUIC v4 token URI support has not been verified for this client; the original node is retained.'
        };
    } catch {
        return null;
    }
}
