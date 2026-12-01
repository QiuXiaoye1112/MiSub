// Shared by browser converters and Worker subscription parsers. A URI contains
// encoded components; decode only after separating them, never the whole URL.
export function parseBoolean(value) {
    if (value === true || value === 1) return true;
    if (value === false || value === 0) return false;
    if (typeof value !== 'string') return undefined;
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0') return false;
    return undefined;
}

export function encodeBase64UrlUtf8(value) {
    return btoa(unescape(encodeURIComponent(String(value))))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function decodeBase64Utf8(value) {
    let normalized = String(value).replace(/-/g, '+').replace(/_/g, '/');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized) || normalized.length % 4 === 1) {
        throw new Error('Invalid Base64 credentials');
    }
    while (normalized.length % 4) normalized += '=';
    const bytes = Uint8Array.from(atob(normalized), character => character.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export function formatUriHost(value) {
    const server = String(value ?? '').trim();
    if (!server) return '';
    const bare = server.startsWith('[') && server.endsWith(']') ? server.slice(1, -1) : server;
    if (!bare || /[\s/?#@\\[\]]/.test(bare)) throw new Error('Invalid proxy server');
    if (bare.includes(':')) {
        // Validate the address without passing a potentially non-standard port
        // range through the platform URL parser.
        new URL(`http://[${bare}]/`);
        return `[${bare}]`;
    }
    return bare;
}

export function parsePort(value) {
    const text = String(value ?? '');
    if (!/^\d+$/.test(text)) throw new Error('Invalid proxy port');
    const port = Number(text);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid proxy port');
    return port;
}

export function normalizePortRange(value) {
    const text = Array.isArray(value) ? value.join(',') : String(value ?? '').trim();
    if (!text) throw new Error('Empty port range');
    return text.split(',').map(item => {
        const match = item.trim().match(/^(\d+)(?:-(\d+))?$/);
        if (!match) throw new Error('Invalid port range');
        const start = parsePort(match[1]);
        if (match[2] === undefined) return String(start);
        const end = parsePort(match[2]);
        if (end < start) throw new Error('Reversed port range');
        return `${start}-${end}`;
    }).join(',');
}

export function firstPort(ports) {
    return parsePort(normalizePortRange(ports).split(/[,-]/)[0]);
}

export function parseHostPort(value, { defaultPort = 443, allowPortRanges = false } = {}) {
    let endpoint = String(value ?? '');
    if (endpoint.endsWith('/')) endpoint = endpoint.slice(0, -1);
    if (!endpoint || /[\s/?#@\\]/.test(endpoint)) throw new Error('Invalid proxy authority');

    let server;
    let rawPort;
    if (endpoint.startsWith('[')) {
        const match = endpoint.match(/^\[([^\]]+)\](?::([^:]+))?$/);
        if (!match) throw new Error('Invalid IPv6 authority');
        server = match[1];
        if (!server.includes(':')) throw new Error('Brackets require an IPv6 address');
        formatUriHost(server);
        rawPort = match[2];
    } else {
        const match = endpoint.match(/^([^:\[\]]+)(?::([^:]+))?$/);
        if (!match) throw new Error('IPv6 addresses must be enclosed in brackets');
        server = match[1];
        formatUriHost(server);
        rawPort = match[2];
    }

    if (rawPort === undefined) return { server, port: parsePort(defaultPort) };
    if (allowPortRanges && /[,-]/.test(rawPort)) {
        const ports = normalizePortRange(rawPort);
        return { server, port: firstPort(ports), ports };
    }
    return { server, port: parsePort(rawPort) };
}

export function splitProxyUri(value) {
    const match = String(value).match(/^([a-z][a-z0-9+.-]*):\/\/([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/i);
    if (!match) throw new Error('Invalid proxy URI');
    const at = match[2].lastIndexOf('@');
    return {
        scheme: match[1].toLowerCase(),
        userInfo: at === -1 ? null : match[2].slice(0, at),
        endpoint: at === -1 ? match[2] : match[2].slice(at + 1),
        params: new URLSearchParams(match[3] || ''),
        fragment: match[4] === undefined ? '' : match[4],
        hasFragment: match[4] !== undefined
    };
}

export function parseHysteria2Endpoint(url) {
    const uri = splitProxyUri(url);
    if (uri.scheme !== 'hysteria2' && uri.scheme !== 'hy2') throw new Error('Not a Hysteria2 URI');
    const endpoint = parseHostPort(uri.endpoint, { allowPortRanges: true });
    const queryPorts = uri.params.get('mport') ?? uri.params.get('ports');
    const ports = endpoint.ports || (queryPorts ? normalizePortRange(queryPorts) : undefined);
    return { ...uri, ...endpoint, ports };
}

export function normalizeHysteria2Uri(url, { target = '' } = {}) {
    if (!/^(?:hysteria2|hy2):\/\//i.test(url)) return url;
    if (!['v2ray', 'v2rayn', 'v2rayng'].includes(String(target).toLowerCase())) return url;
    try {
        const uri = parseHysteria2Endpoint(url);
        if (!uri.ports) return url;
        const params = uri.params;
        params.delete('ports');
        params.set('mport', uri.ports);
        // N/NG accept an integer authority port and read mport separately.
        // Their URI importers do not read a hop interval; retain any supplied
        // interval in the query so MiSub itself can still round-trip it.
        const auth = uri.userInfo === null ? '' : `${uri.userInfo}@`;
        const fragment = uri.hasFragment ? `#${uri.fragment}` : '';
        return `${uri.scheme}://${auth}${formatUriHost(uri.server)}:${uri.port}?${params}${fragment}`;
    } catch {
        // Leave invalid links invalid instead of silently truncating a range.
        return url;
    }
}
