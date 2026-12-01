import { decodeBase64Utf8, encodeBase64UrlUtf8, formatUriHost, parseBoolean, parseHostPort, parsePort, splitProxyUri } from './uri-codec.js';

const obfsNames = new Set(['obfs', 'obfs-local', 'simple-obfs']);
const booleanOptions = new Set(['tls', 'mux', 'skip-cert-verify', 'skipCertVerify', 'enabled', 'strict', 'disable-sni']);
const escapeOption = value => String(value).replace(/[\\;=:]/g, character => `\\${character}`);
const unescapeOption = value => value.replace(/\\([\\;=?:,])/g, '$1');

function splitOptions(text) {
    const parts = [''];
    for (let i = 0; i < text.length; i++) {
        if (text[i] === '\\' && i + 1 < text.length) parts[parts.length - 1] += text[i] + text[++i];
        else if (text[i] === ';') parts.push('');
        else parts[parts.length - 1] += text[i];
    }
    return parts;
}

export function hasSip003Flag(text, key) {
    return splitOptions(text || '').slice(1).some(part => part === key);
}

export function parseSsPlugin(text) {
    if (!text) return null;
    const [name, ...parts] = splitOptions(text);
    if (!name) throw new Error('Missing Shadowsocks plugin name');
    const entries = parts.filter(Boolean).map(part => {
        let separator = -1;
        for (let i = 0; i < part.length; i++) {
            if (part[i] === '\\') i++;
            else if (part[i] === '=') { separator = i; break; }
        }
        const key = unescapeOption(separator < 0 ? part : part.slice(0, separator));
        let value = separator < 0 ? true : unescapeOption(part.slice(separator + 1));
        if (booleanOptions.has(key)) value = parseBoolean(value) ?? value;
        if (key === 'version' && /^\d+$/.test(value)) value = Number(value);
        return [key === 'skipCertVerify' ? 'skip-cert-verify' : key, value];
    });
    return { name: unescapeOption(name), opts: Object.fromEntries(entries) };
}

function normalizePlugin(name, opts) {
    if (!obfsNames.has(name.toLowerCase())) return { name, opts };
    const { obfs, 'obfs-host': obfsHost, 'obfs-uri': obfsUri, ...rest } = opts;
    return {
        name: 'obfs',
        opts: {
            ...rest,
            ...(opts.mode !== undefined || obfs !== undefined ? { mode: opts.mode ?? obfs } : {}),
            ...(opts.host !== undefined || obfsHost !== undefined ? { host: opts.host ?? obfsHost } : {}),
            ...(opts.uri !== undefined || obfsUri !== undefined ? { uri: opts.uri ?? obfsUri } : {})
        }
    };
}

export function shadowsocksProxyToUri(proxy) {
    if (!proxy.server || !proxy.cipher || proxy.password === undefined || proxy.password === null) return null;
    const method = String(proxy.cipher);
    const password = String(proxy.password);
    const userInfo = /^2022-/i.test(method)
        ? `${encodeURIComponent(method)}:${encodeURIComponent(password)}`
        : encodeBase64UrlUtf8(`${method}:${password}`);
    const params = new URLSearchParams();
    if (proxy.plugin) {
        const plugin = normalizePlugin(String(proxy.plugin), proxy['plugin-opts'] || proxy.pluginOpts || {});
        const isObfs = plugin.name === 'obfs';
        const opts = { ...plugin.opts };
        if (isObfs) {
            if (opts.mode === undefined && proxy.obfs !== undefined) opts.mode = proxy.obfs;
            if (opts.host === undefined && proxy['obfs-host'] !== undefined) opts.host = proxy['obfs-host'];
            if (opts.uri === undefined && proxy['obfs-uri'] !== undefined) opts.uri = proxy['obfs-uri'];
            // Mihomo defaults simple-obfs to this host. v2rayN requires an
            // explicit host before it enables its obfs=http mapping.
            if (opts.host === undefined) opts.host = 'bing.com';
        }
        const parts = [escapeOption(isObfs ? 'obfs-local' : plugin.name)];
        let needsTypedOptions = false;
        for (const [key, value] of Object.entries(opts)) {
            if (value === undefined) continue;
            if (value === null || typeof value === 'object') { needsTypedOptions = true; continue; }
            if (typeof value === 'number' || (typeof value === 'boolean' && !booleanOptions.has(key))) needsTypedOptions = true;
            const uriKey = isObfs ? ({ mode: 'obfs', host: 'obfs-host', uri: 'obfs-uri' }[key] || key) : key;
            const wireValue = booleanOptions.has(key)
                ? (typeof value === 'number' ? value !== 0 : parseBoolean(value) ?? value)
                : value;
            if (wireValue === true && booleanOptions.has(key) && key !== 'mux') parts.push(escapeOption(uriKey));
            else parts.push(`${escapeOption(uriKey)}=${escapeOption(key === 'mux' && typeof wireValue === 'boolean' ? Number(wireValue) : wireValue)}`);
        }
        params.set('plugin', parts.join(';'));
        // SIP003 options are strings. Keep structured Mihomo options separately
        // rather than discarding headers, nested settings or numeric types.
        if (needsTypedOptions) params.set('plugin-opts', JSON.stringify(opts));
    }
    for (const key of ['udp', 'udp-over-tcp']) {
        const value = parseBoolean(proxy[key]);
        if (value !== undefined) params.set(key, value ? '1' : '0');
    }
    if (proxy['udp-over-tcp-version'] !== undefined) params.set('udp-over-tcp-version', String(proxy['udp-over-tcp-version']));
    if (proxy['client-fingerprint'] !== undefined) params.set('fp', proxy['client-fingerprint']);
    const query = params.size ? `${proxy.plugin ? '/' : ''}?${params}` : '';
    return `ss://${userInfo}@${formatUriHost(proxy.server)}:${parsePort(proxy.port)}${query}#${encodeURIComponent(proxy.name || 'SS')}`;
}

export function shadowsocksUriToProxy(url) {
    const uri = splitProxyUri(url);
    if (uri.scheme !== 'ss') throw new Error('Not a Shadowsocks URI');
    let endpoint = uri.endpoint;
    let credentials;
    let isEncoded = false;
    if (uri.userInfo === null) {
        const legacy = decodeBase64Utf8(endpoint);
        const at = legacy.lastIndexOf('@');
        if (at < 0) throw new Error('Missing Shadowsocks endpoint');
        credentials = legacy.slice(0, at);
        endpoint = legacy.slice(at + 1);
    } else if (uri.userInfo.includes(':')) {
        credentials = uri.userInfo;
        isEncoded = true;
    } else {
        credentials = decodeBase64Utf8(decodeURIComponent(uri.userInfo));
    }
    const colon = credentials.indexOf(':');
    if (colon < 1) throw new Error('Missing Shadowsocks credentials');
    const cipher = isEncoded ? decodeURIComponent(credentials.slice(0, colon)) : credentials.slice(0, colon);
    const password = isEncoded ? decodeURIComponent(credentials.slice(colon + 1)) : credentials.slice(colon + 1);
    const { server, port } = parseHostPort(endpoint);
    let name;
    try { name = decodeURIComponent(uri.fragment); } catch { name = uri.fragment; }
    const proxy = { name: name || `SS-${server}`, type: 'ss', server, port, cipher, password };
    const plugin = parseSsPlugin(uri.params.get('plugin'));
    if (plugin) {
        if (uri.params.has('plugin-opts')) {
            const typed = JSON.parse(uri.params.get('plugin-opts'));
            if (!typed || Array.isArray(typed) || typeof typed !== 'object') throw new Error('Invalid plugin options');
            plugin.opts = { ...plugin.opts, ...typed };
        }
        const normalized = normalizePlugin(plugin.name, plugin.opts);
        proxy.plugin = normalized.name;
        proxy['plugin-opts'] = normalized.opts;
        if (normalized.name !== 'obfs') {
            const tls = parseBoolean(normalized.opts.tls);
            if (tls !== undefined) proxy.tls = tls;
            if (normalized.opts.host) proxy.sni = proxy.servername = normalized.opts.host;
        }
    }
    for (const key of ['udp', 'udp-over-tcp']) {
        const value = parseBoolean(uri.params.get(key) ?? (key === 'udp-over-tcp' ? uri.params.get('uot') : undefined));
        if (value !== undefined) proxy[key] = value;
    }
    const version = uri.params.get('udp-over-tcp-version') ?? uri.params.get('uot-version');
    if (version !== null) {
        if (!/^[012]$/.test(version)) throw new Error('Invalid UDP-over-TCP version');
        proxy['udp-over-tcp-version'] = Number(version);
    }
    if (uri.params.has('fp')) proxy['client-fingerprint'] = uri.params.get('fp');
    return proxy;
}

/** Normalize imported/cached SS credentials without rewriting query values. */
export function normalizeShadowsocksUri(url) {
    if (!/^ss:\/\//i.test(url)) return url;
    try {
        const uri = splitProxyUri(url);
        const proxy = shadowsocksUriToProxy(url);
        const is2022 = /^2022-/i.test(proxy.cipher);
        // Padding is legal; leave an already URI-safe legacy userinfo alone.
        if (!is2022 && uri.userInfo !== null && !/[:+/%]/.test(uri.userInfo)) return url;
        const userInfo = is2022
            ? `${encodeURIComponent(proxy.cipher)}:${encodeURIComponent(proxy.password)}`
            : encodeBase64UrlUtf8(`${proxy.cipher}:${proxy.password}`);
        const endpoint = uri.userInfo === null ? `${formatUriHost(proxy.server)}:${proxy.port}` : uri.endpoint;
        const queryOrFragment = url.search(/[?#]/);
        const suffix = queryOrFragment < 0 ? '' : url.slice(queryOrFragment);
        return `${url.slice(0, 5)}${userInfo}@${endpoint}${suffix}`;
    } catch {
        return url;
    }
}
