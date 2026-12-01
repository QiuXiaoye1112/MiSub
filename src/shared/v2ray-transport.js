import { formatUriHost } from './uri-codec.js';

// Share-link names follow v2rayN/v2rayNG; Clash names follow Mihomo's
// outbound options and common/convert/v.go. Keep both conversion directions
// here so browser imports and subscription imports use the same mapping.
const EXTRA_FIELDS = {
    headers: 'headers',
    noGRPCHeader: 'no-grpc-header',
    xPaddingBytes: 'x-padding-bytes',
    xPaddingObfsMode: 'x-padding-obfs-mode',
    xPaddingKey: 'x-padding-key',
    xPaddingHeader: 'x-padding-header',
    xPaddingPlacement: 'x-padding-placement',
    xPaddingMethod: 'x-padding-method',
    uplinkHTTPMethod: 'uplink-http-method',
    sessionIDPlacement: 'session-placement',
    sessionIDKey: 'session-key',
    sessionIDTable: 'session-table',
    sessionIDLength: 'session-length',
    seqPlacement: 'seq-placement',
    seqKey: 'seq-key',
    uplinkDataPlacement: 'uplink-data-placement',
    uplinkDataKey: 'uplink-data-key',
    uplinkChunkSize: 'uplink-chunk-size',
    scMaxEachPostBytes: 'sc-max-each-post-bytes',
    scMinPostsIntervalMs: 'sc-min-posts-interval-ms',
    maxReceiveBufferPerStream: 'max-receive-buffer-per-stream'
};

const REUSE_FIELDS = {
    maxConnections: 'max-connections',
    maxConcurrency: 'max-concurrency',
    cMaxReuseTimes: 'c-max-reuse-times',
    hMaxRequestTimes: 'h-max-request-times',
    hMaxReusableSecs: 'h-max-reusable-secs',
    hKeepAlivePeriod: 'h-keep-alive-period'
};

const TLS_FIELDS = {
    serverName: 'servername', fingerprint: 'client-fingerprint',
    alpn: 'alpn', allowInsecure: 'skip-cert-verify'
};
const REALITY_FIELDS = {
    publicKey: 'public-key', shortId: 'short-id', spiderX: 'spider-x'
};

const present = value => value !== undefined && value !== null;
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const list = value => Array.isArray(value) ? value.map(String) : String(value ?? '').split(',').map(v => v.trim()).filter(Boolean);
const csv = value => Array.isArray(value) ? value.join(',') : value;
const bool = value => value === true || value === 1 || value === '1' || value === 'true';
const first = (...values) => values.find(present);
const set = (params, key, value) => { if (present(value)) params.set(key, String(csv(value))); };

function websocketPath(path, params) {
    // VMess JSON represents early data inside path; keep other query arguments.
    const index = path?.indexOf('?') ?? -1;
    if (index < 0) return path;
    const query = new URLSearchParams(path.slice(index + 1));
    if (!/^\d+$/.test(query.get('ed') || '')) return path;
    if (!params.has('ed')) params.set('ed', query.get('ed'));
    query.delete('ed');
    return path.slice(0, index) + (query.size ? `?${query}` : '');
}

function remap(source, fields, reverse = false) {
    const result = {};
    for (const [uriKey, clashKey] of Object.entries(fields)) {
        const from = reverse ? clashKey : uriKey;
        const to = reverse ? uriKey : clashKey;
        if (present(source[from])) result[to] = source[from];
    }
    return result;
}

function reuseFromExtra(value) {
    const result = remap(object(value), REUSE_FIELDS);
    // Mihomo uses string ranges for all XMUX limits except the keepalive period.
    for (const key of Object.keys(result)) {
        if (key !== 'h-keep-alive-period') result[key] = String(result[key]);
    }
    return result;
}

function downloadFromExtra(value) {
    const source = object(value);
    const result = remap(source, { address: 'server', port: 'port' });
    if (present(source.security)) result.tls = source.security === 'tls' || source.security === 'reality';
    const tls = source.security === 'reality'
        ? { ...object(source.tlsSettings), ...object(source.realitySettings) }
        : object(source.tlsSettings);
    Object.assign(result, remap(tls, TLS_FIELDS));
    if (source.security === 'reality') {
        const reality = remap(object(source.realitySettings), REALITY_FIELDS);
        if (Object.keys(reality).length) result['reality-opts'] = reality;
    }
    const transport = object(source.xhttpSettings);
    Object.assign(result, remap(transport, { path: 'path', host: 'host', headers: 'headers' }));
    const extra = object(transport.extra);
    if (present(extra.xmux)) result['reuse-settings'] = reuseFromExtra(extra.xmux);
    if (present(extra.maxReceiveBufferPerStream)) result['max-receive-buffer-per-stream'] = extra.maxReceiveBufferPerStream;
    return result;
}

function downloadToExtra(value) {
    const source = object(value);
    const result = { ...remap(source, { address: 'server', port: 'port' }, true), network: 'xhttp' };
    const reality = source['reality-opts'];
    if (reality) result.security = 'reality';
    else if (present(source.tls)) result.security = bool(source.tls) ? 'tls' : 'none';
    const tls = remap(source, TLS_FIELDS, true);
    if (reality) result.realitySettings = { ...tls, ...remap(object(reality), REALITY_FIELDS, true) };
    else if (Object.keys(tls).length) result.tlsSettings = tls;
    const transport = remap(source, { path: 'path', host: 'host', headers: 'headers' }, true);
    const extra = {};
    if (source['reuse-settings']) extra.xmux = remap(source['reuse-settings'], REUSE_FIELDS, true);
    if (present(source['max-receive-buffer-per-stream'])) extra.maxReceiveBufferPerStream = source['max-receive-buffer-per-stream'];
    if (Object.keys(extra).length) transport.extra = extra;
    if (Object.keys(transport).length) result.xhttpSettings = transport;
    return result;
}

export function xhttpFromExtra(value) {
    let source = value;
    if (typeof source === 'string') {
        try { source = JSON.parse(source); } catch { return {}; }
    }
    source = object(source);
    const result = remap(source, EXTRA_FIELDS);
    // Older Xray links used the names without ID.
    if (!present(result['session-placement']) && present(source.sessionPlacement)) result['session-placement'] = source.sessionPlacement;
    if (!present(result['session-key']) && present(source.sessionKey)) result['session-key'] = source.sessionKey;
    if (present(result['session-length'])) result['session-length'] = String(result['session-length']);
    if (source.xmux) result['reuse-settings'] = reuseFromExtra(source.xmux);
    if (source.downloadSettings) result['download-settings'] = downloadFromExtra(source.downloadSettings);
    return result;
}

export function xhttpToExtra(options) {
    const result = remap(options, EXTRA_FIELDS, true);
    if (options['reuse-settings']) result.xmux = remap(options['reuse-settings'], REUSE_FIELDS, true);
    if (options['download-settings']) result.downloadSettings = downloadToExtra(options['download-settings']);
    return result;
}

function transportToParams(proxy, params) {
    let network = proxy.network || 'tcp';
    if (network === 'raw') network = 'tcp';
    if (network === 'splithttp') network = 'xhttp';
    const ws = proxy['ws-opts'] || proxy.wsOpts || {};
    const http = proxy['http-opts'] || proxy.httpOpts;
    if (network === 'http' || (network === 'tcp' && http)) {
        set(params, 'type', 'tcp');
        set(params, 'headerType', 'http');
        set(params, 'path', http?.path);
        set(params, 'host', first(http?.headers?.Host, http?.headers?.host, http?.host));
        return;
    }
    if (network === 'ws' && bool(ws['v2ray-http-upgrade'])) network = 'httpupgrade';
    set(params, 'type', network === 'h2' ? 'http' : network);
    if (network === 'ws' || network === 'httpupgrade') {
        const options = network === 'httpupgrade' ? (proxy['httpupgrade-opts'] || proxy.httpupgradeOpts || ws) : ws;
        set(params, 'path', options.path);
        set(params, 'host', first(options.headers?.Host, options.headers?.host, options.host));
        if (network === 'ws') {
            set(params, 'ed', options['max-early-data']);
            set(params, 'eh', options['early-data-header-name']);
        } else if (bool(options['v2ray-http-upgrade-fast-open'])) {
            set(params, 'ed', options['max-early-data'] || 2048);
        }
    } else if (network === 'grpc') {
        const options = proxy['grpc-opts'] || proxy.grpcOpts || {};
        set(params, 'serviceName', first(options['grpc-service-name'], options.serviceName));
        set(params, 'mode', options['grpc-mode']);
        // These aliases are accepted for imported client configs; Mihomo itself
        // has no independent gRPC authority option, and uses the TLS server name.
        set(params, 'authority', first(options.authority, options['grpc-authority']));
    } else if (network === 'h2') {
        const options = proxy['h2-opts'] || proxy.h2Opts || {};
        set(params, 'path', options.path);
        set(params, 'host', options.host);
    } else if (network === 'xhttp') {
        const options = proxy['xhttp-opts'] || proxy.xhttpOpts || proxy['splithttp-opts'] || {};
        set(params, 'path', options.path);
        set(params, 'host', options.host);
        set(params, 'mode', options.mode);
        const extra = xhttpToExtra(options);
        if (Object.keys(extra).length) set(params, 'extra', JSON.stringify(extra));
    } else if (network === 'quic') {
        const options = proxy['quic-opts'] || proxy.quicOpts || {};
        set(params, 'headerType', options.header?.type);
        set(params, 'host', options.security);
        set(params, 'path', options.key);
    }
}

export function clashV2rayToParams(proxy) {
    const params = new URLSearchParams();
    transportToParams(proxy, params);
    const reality = proxy['reality-opts'];
    set(params, 'security', reality || bool(proxy.reality) ? 'reality' : (bool(proxy.tls) || proxy.type === 'trojan' ? 'tls' : 'none'));
    if (reality) {
        set(params, 'pbk', reality['public-key']);
        set(params, 'sid', reality['short-id']);
        set(params, 'spx', reality['spider-x']);
        set(params, 'support-x25519mlkem768', reality['support-x25519mlkem768']);
    }
    const sni = proxy.type === 'trojan' ? first(proxy.sni, proxy.servername) : first(proxy.servername, proxy.sni);
    set(params, 'sni', sni);
    set(params, 'fp', proxy['client-fingerprint']);
    set(params, 'pcs', proxy.fingerprint);
    set(params, 'alpn', proxy.alpn);
    const insecure = first(proxy['skip-cert-verify'], proxy.skipCertVerify);
    if (present(insecure)) set(params, 'allowInsecure', bool(insecure) ? '1' : '0');
    set(params, 'flow', proxy.flow);
    set(params, 'dp', proxy['dialer-proxy']);
    if (proxy.type === 'vless') {
        set(params, 'encryption', proxy.encryption || 'none');
        const packet = proxy['packet-encoding'];
        if (packet) set(params, 'packetEncoding', packet === 'packetaddr' ? 'packet' : packet);
    }
    return params;
}

export function applyV2rayParams(proxy, params) {
    let network = params.get('type') || 'tcp';
    if (network === 'raw') network = 'tcp';
    if (network === 'splithttp') network = 'xhttp';
    if (network === 'tcp' && params.get('headerType') === 'http') {
        network = 'http';
        proxy['http-opts'] = {
            path: list(params.get('path') || '/'),
            headers: { Host: list(params.get('host') || proxy.server) }
        };
    } else if (network === 'http' || network === 'h2') {
        network = 'h2';
        const options = {};
        if (params.has('path')) options.path = params.get('path');
        if (params.has('host')) options.host = list(params.get('host'));
        proxy['h2-opts'] = options;
    } else if (network === 'ws' || network === 'httpupgrade') {
        const options = {};
        if (params.has('path')) options.path = websocketPath(params.get('path'), params);
        if (params.has('host')) options.headers = { Host: params.get('host') };
        if (network === 'httpupgrade') {
            options['v2ray-http-upgrade'] = true;
            if (Number(params.get('ed')) > 0) options['v2ray-http-upgrade-fast-open'] = true;
        } else {
            const earlyData = Number(params.get('ed'));
            if (earlyData > 0 && Number.isFinite(earlyData)) {
                options['max-early-data'] = earlyData;
                options['early-data-header-name'] = params.get('eh') || 'Sec-WebSocket-Protocol';
            } else if (params.has('eh')) options['early-data-header-name'] = params.get('eh');
        }
        proxy['ws-opts'] = options;
        network = 'ws';
    } else if (network === 'grpc') {
        const service = params.get('serviceName') ?? params.get('service_name') ?? params.get('grpc-service-name');
        if (service !== null) proxy['grpc-opts'] = { 'grpc-service-name': service };
        // authority is NOT a service name. Mihomo derives authority from SNI;
        // native URI exports retain the original independent authority value.
    } else if (network === 'xhttp') {
        const options = xhttpFromExtra(params.get('extra'));
        const path = params.get('xhttp-path') ?? params.get('path');
        const host = params.get('xhttp-host') ?? params.get('host');
        if (path !== null) options.path = path;
        if (host !== null) options.host = host;
        if (params.has('mode')) options.mode = params.get('mode');
        proxy['xhttp-opts'] = options;
    } else if (network === 'quic') {
        proxy['quic-opts'] = {};
        if (params.has('headerType')) proxy['quic-opts'].header = { type: params.get('headerType') };
        if (params.has('host')) proxy['quic-opts'].security = params.get('host');
        if (params.has('path')) proxy['quic-opts'].key = params.get('path');
    }
    if (network !== 'tcp') proxy.network = network;
    const security = params.get('security') || (proxy.type === 'trojan' ? 'tls' : 'none');
    if (security === 'tls' || security === 'reality') proxy.tls = true;
    if (security === 'reality') {
        const reality = {};
        if (params.has('pbk')) reality['public-key'] = params.get('pbk');
        if (params.has('sid')) reality['short-id'] = params.get('sid');
        if (params.has('spx')) reality['spider-x'] = params.get('spx');
        if (params.has('support-x25519mlkem768')) reality['support-x25519mlkem768'] = bool(params.get('support-x25519mlkem768'));
        if (Object.keys(reality).length) proxy['reality-opts'] = reality;
    }
    const sni = params.get('sni') ?? params.get('peer');
    if (sni !== null) {
        proxy.servername = sni;
        if (proxy.type !== 'vmess') proxy.sni = sni;
    }
    if (params.has('fp')) proxy['client-fingerprint'] = params.get('fp');
    if (params.has('pcs')) proxy.fingerprint = params.get('pcs');
    if (params.has('alpn')) proxy.alpn = list(params.get('alpn'));
    for (const key of ['allowInsecure', 'insecure', 'allow_insecure']) {
        if (params.has(key)) { proxy['skip-cert-verify'] = bool(params.get(key)); break; }
    }
    if (params.has('flow')) proxy.flow = params.get('flow');
    if (params.has('dp')) proxy['dialer-proxy'] = params.get('dp');
    if (proxy.type === 'vless') {
        if (params.has('encryption')) proxy.encryption = params.get('encryption');
        const packet = params.get('packetEncoding');
        if (packet) proxy['packet-encoding'] = packet === 'packet' ? 'packetaddr' : packet;
    }
    return proxy;
}

export function vmessConfigToParams(config) {
    const params = new URLSearchParams();
    const network = config.net || 'tcp';
    set(params, 'type', network);
    if (network === 'grpc') {
        set(params, 'serviceName', config.path);
        set(params, 'authority', config.host);
        set(params, 'mode', config.type);
    } else {
        set(params, 'path', config.path);
        set(params, 'host', config.host);
        set(params, network === 'xhttp' ? 'mode' : 'headerType', config.type);
    }
    set(params, 'security', config.tls || 'none');
    for (const key of ['sni', 'alpn', 'fp', 'pcs', 'pbk', 'sid', 'spx', 'dp']) set(params, key, config[key]);
    const insecure = first(config.insecure, config.allowInsecure, config.allow_insecure);
    if (present(insecure)) set(params, 'insecure', bool(insecure) ? '1' : '0');
    if (config.extra) set(params, 'extra', typeof config.extra === 'string' ? config.extra : JSON.stringify(config.extra));
    return params;
}

export function convertV2rayProxyToUrl(proxy) {
    if (!proxy?.server || !proxy.port) return null;
    const type = String(proxy.type || '').toLowerCase();
    const uuid = proxy.uuid || proxy.UUID;
    if ((type === 'vless' || type === 'vmess') && !uuid) return null;
    if (type === 'trojan' && !present(proxy.password)) return null;
    let server;
    try { server = formatUriHost(proxy.server); } catch { return null; }
    const params = clashV2rayToParams({ ...proxy, type });
    const name = proxy.name || proxy['server-name'] || 'Untitled';
    if (type === 'vmess') {
        const network = params.get('type');
        const config = {
            v: '2', ps: name, add: server.startsWith('[') ? server.slice(1, -1) : server, port: String(proxy.port), id: uuid,
            aid: String(first(proxy.alterId, proxy['alter-id'], 0)), scy: proxy.cipher || 'auto',
            net: network === 'http' ? 'h2' : network,
            type: params.get(network === 'grpc' || network === 'xhttp' ? 'mode' : 'headerType') || (network === 'grpc' ? 'gun' : 'none'),
            host: params.get(network === 'grpc' ? 'authority' : 'host') || '',
            path: params.get(network === 'grpc' ? 'serviceName' : 'path') || '',
            tls: params.get('security') === 'none' ? '' : params.get('security')
        };
        for (const key of ['sni', 'alpn', 'fp', 'pcs', 'pbk', 'sid', 'spx', 'dp', 'extra']) {
            if (params.has(key)) config[key] = params.get(key);
        }
        if (params.has('allowInsecure')) config.insecure = params.get('allowInsecure');
        if ((network === 'ws' || network === 'httpupgrade') && params.has('ed')) {
            config.path += `${config.path.includes('?') ? '&' : '?'}ed=${params.get('ed')}`;
        }
        return `vmess://${btoa(unescape(encodeURIComponent(JSON.stringify(config))))}`;
    }
    if (type !== 'vless' && type !== 'trojan') return null;
    const auth = type === 'trojan' ? encodeURIComponent(proxy.password) : encodeURIComponent(uuid);
    return `${type}://${auth}@${server}:${proxy.port}?${params}#${encodeURIComponent(name)}`;
}
