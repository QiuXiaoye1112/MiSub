import {
    decodeBase64Utf8,
    encodeBase64UrlUtf8,
    formatUriHost,
    parseBoolean,
    parseHostPort,
    parsePort,
    splitProxyUri
} from '../../src/shared/uri-codec.js';

// MiSub stores URI lists internally. A multi-peer WireGuard interface cannot be
// represented by a normal single-endpoint URI; this versioned envelope preserves
// it for Mihomo. URI-client exporters MUST check getWireguardUriExportIssue.
export const WIREGUARD_INTERNAL_PARAM = 'misub-wg';

function decode(value) {
    try { return decodeURIComponent(value); } catch { return value; }
}

function list(value) {
    if (value === undefined || value === null || value === '') return [];
    return (Array.isArray(value) ? value : String(value).split(','))
        .map(item => String(item).trim()).filter(Boolean);
}

function integer(value, field, minimum = 0) {
    const text = String(value).trim();
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text)) || Number(text) < minimum) {
        throw new Error(`Invalid WireGuard ${field}`);
    }
    return Number(text);
}

export function normalizeWireguardReserved(value) {
    if (value === undefined || value === null || value === '') return undefined;
    let bytes;
    if (Array.isArray(value) || String(value).includes(',')) {
        bytes = list(value).map(item => integer(item, 'reserved'));
    } else {
        let encoded = String(value).trim().replace(/-/g, '+').replace(/_/g, '/');
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 === 1) {
            throw new Error('Invalid WireGuard reserved bytes');
        }
        while (encoded.length % 4) encoded += '=';
        bytes = Array.from(atob(encoded), character => character.charCodeAt(0));
    }
    if (bytes.length !== 3 || bytes.some(value => value > 255)) {
        throw new Error('WireGuard reserved must contain exactly three bytes');
    }
    return bytes;
}

function addressFields(addresses) {
    const fields = {};
    for (const value of list(addresses)) {
        const field = value.includes(':') ? 'ipv6' : 'ip';
        if (fields[field] && fields[field] !== value) {
            throw new Error('Mihomo WireGuard supports one local address per IP family');
        }
        fields[field] = value;
    }
    return fields;
}

function normalizePeer(peer) {
    if (!peer || typeof peer !== 'object' || Array.isArray(peer)) throw new Error('Invalid WireGuard peer');
    const normalized = { ...peer };
    if (!normalized.server || !normalized.port) throw new Error('WireGuard peer requires an endpoint');
    formatUriHost(normalized.server);
    normalized.port = parsePort(normalized.port);
    const psk = normalized['pre-shared-key'] ?? normalized['preshared-key'] ?? normalized.presharedKey;
    if (psk !== undefined) normalized['pre-shared-key'] = psk;
    delete normalized['preshared-key'];
    delete normalized.presharedKey;
    if (normalized.reserved !== undefined) normalized.reserved = normalizeWireguardReserved(normalized.reserved);
    return normalized;
}

function normalizeNativeProxy(proxy) {
    const normalized = JSON.parse(JSON.stringify(proxy));
    normalized.type = 'wireguard';
    delete normalized.metadata;
    if (!normalized['private-key']) throw new Error('WireGuard private key is required');
    const addresses = [...list(normalized.ip ?? normalized['local-address']), ...list(normalized.ipv6)];
    delete normalized.ip;
    delete normalized.ipv6;
    delete normalized['local-address'];
    Object.assign(normalized, addressFields(addresses));
    if (normalized['remote-dns-resolve'] !== undefined) {
        normalized['remote-dns-resolve'] = parseBoolean(normalized['remote-dns-resolve']) ?? false;
    }
    if (Array.isArray(normalized.peers) && normalized.peers.length) {
        normalized.peers = normalized.peers.map(normalizePeer);
    } else {
        Object.assign(normalized, normalizePeer(normalized));
    }
    return normalized;
}

export function wireguardProxyToUri(proxy) {
    const normalized = normalizeNativeProxy(proxy);
    const peers = normalized.peers;
    const endpoint = peers?.[0] || normalized;
    const auth = encodeURIComponent(normalized['private-key']);
    const authority = `${formatUriHost(endpoint.server)}:${parsePort(endpoint.port)}`;
    const name = normalized.name || 'Untitled';
    const params = new URLSearchParams();

    if (peers?.length > 1) {
        params.set(WIREGUARD_INTERNAL_PARAM, encodeBase64UrlUtf8(JSON.stringify({ version: 1, proxy: normalized })));
        return `wireguard://${auth}@${authority}?${params}#${encodeURIComponent(name)}`;
    }

    // Top-level peer fields are ignored by Mihomo when peers is present. Only
    // copy the selected peer's fields, preserving interface-level settings.
    const peer = peers?.[0] || normalized;
    if (peer['public-key'] || peer.publicKey) params.set('publickey', peer['public-key'] || peer.publicKey);
    const addresses = [normalized.ip, normalized.ipv6].filter(Boolean)
        .map(address => address.includes('/') ? address : `${address}/${address.includes(':') ? 128 : 32}`);
    if (addresses.length) params.set('address', addresses.join(','));
    const allowed = peer['allowed-ips'] ?? peer.allowedIPs;
    if (allowed !== undefined) params.set('allowedips', list(allowed).join(','));
    if (peer['pre-shared-key'] !== undefined) params.set('presharedkey', peer['pre-shared-key']);
    if (peer.reserved !== undefined) params.set('reserved', normalizeWireguardReserved(peer.reserved).join(','));
    if (normalized.mtu !== undefined) params.set('mtu', String(integer(normalized.mtu, 'MTU', 1)));
    if (normalized.dns !== undefined) params.set('dns', list(normalized.dns).join(','));
    if (normalized['persistent-keepalive'] !== undefined) {
        params.set('keepalive', String(integer(normalized['persistent-keepalive'], 'keepalive')));
    }
    if (normalized['remote-dns-resolve'] !== undefined) {
        params.set('remote-dns-resolve', normalized['remote-dns-resolve'] ? '1' : '0');
    }
    const udp = parseBoolean(normalized.udp);
    if (udp !== undefined) params.set('udp', udp ? '1' : '0');
    if (normalized['dialer-proxy']) params.set('dp', normalized['dialer-proxy']);
    return `wireguard://${auth}@${authority}${params.size ? `?${params}` : ''}#${encodeURIComponent(name)}`;
}

export function parseWireguardUri(value) {
    const uri = splitProxyUri(value);
    if (uri.scheme !== 'wireguard' || !uri.userInfo) throw new Error('Invalid WireGuard URI');
    const name = decode(uri.fragment);
    const envelope = uri.params.get(WIREGUARD_INTERNAL_PARAM);
    if (envelope !== null) {
        const decoded = JSON.parse(decodeBase64Utf8(envelope));
        if (decoded.version !== 1 || !decoded.proxy || !Array.isArray(decoded.proxy.peers) || decoded.proxy.peers.length < 2) {
            throw new Error('Invalid MiSub multi-peer WireGuard envelope');
        }
        const proxy = normalizeNativeProxy(decoded.proxy);
        if (name) proxy.name = name;
        return proxy;
    }

    // WireGuard share URIs specify their endpoint port. Do not invent a
    // different server port when the source omitted it.
    const { server, port } = parseHostPort(uri.endpoint, { defaultPort: 0 });
    const params = uri.params;
    const proxy = {
        name: name || `WireGuard-${server}`,
        type: 'wireguard', server, port,
        'private-key': decode(uri.userInfo),
        'remote-dns-resolve': parseBoolean(params.get('remote-dns-resolve') ?? params.get('remote_dns_resolve')) ?? false,
        udp: parseBoolean(params.get('udp')) ?? true
    };
    const publicKey = params.get('publickey') ?? params.get('public-key');
    if (publicKey) proxy['public-key'] = publicKey;
    Object.assign(proxy, addressFields(params.get('address')));
    const allowed = params.get('allowedips') ?? params.get('allowed-ips');
    if (allowed !== null) proxy['allowed-ips'] = list(allowed);
    const psk = params.get('presharedkey') ?? params.get('pre-shared-key') ?? params.get('preshared-key');
    if (psk !== null) proxy['pre-shared-key'] = psk;
    if (params.has('reserved')) proxy.reserved = normalizeWireguardReserved(params.get('reserved'));
    if (params.has('mtu')) proxy.mtu = integer(params.get('mtu'), 'MTU', 1);
    if (params.has('dns')) proxy.dns = list(params.get('dns'));
    const keepalive = params.get('keepalive') ?? params.get('persistent-keepalive');
    if (keepalive !== null) proxy['persistent-keepalive'] = integer(keepalive, 'keepalive');
    if (params.get('dp')) proxy['dialer-proxy'] = params.get('dp');
    return proxy;
}

export function getWireguardUriExportIssue(value) {
    if (!/^wireguard:\/\//i.test(String(value))) return null;
    try {
        const uri = splitProxyUri(value);
        if (!uri.params.has(WIREGUARD_INTERNAL_PARAM)) return null;
        return {
            code: 'wireguard-multiple-peers',
            severity: 'unsupported',
            name: decode(uri.fragment) || 'WireGuard',
            message: 'A WireGuard interface with multiple peers requires Mihomo YAML; a single-node URI cannot preserve it.'
        };
    } catch {
        return null;
    }
}
