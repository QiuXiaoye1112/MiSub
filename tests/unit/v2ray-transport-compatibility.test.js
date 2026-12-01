import { describe, expect, it } from 'vitest';
import yaml from 'js-yaml';
import { parseNodeList } from '../../functions/modules/utils/node-parser.js';
import { serializeUriSubscription } from '../../functions/modules/subscription/ss2022-uri-export.js';
import { generateProxiesOnly } from '../../functions/modules/subscription/builtin-clash-generator.js';
import { urlToClashProxy } from '../../functions/utils/url-to-clash.js';
import { convertClashProxyToUrl as browserConvert } from '../../src/utils/protocols/clash.js';
import { base64EncodeUtf8 } from '../../functions/modules/utils.js';

const uuid = '00000000-0000-4000-8000-000000000001';
const publicKey = 'u6Y4EoroyForWlizLQzVuwUAWwvQf1An-Z7dpgu85jA';
const base = { name: '测试节点', server: 'node.example', port: 8443, uuid, password: 'test-password' };
const protocols = ['vless', 'vmess', 'trojan'];
const encodeVmess = fields => `vmess://${Buffer.from(JSON.stringify({
    v: '2', ps: 'VMess fixture', add: 'node.example', port: '8443',
    id: uuid, aid: '0', scy: 'auto', ...fields
}), 'utf8').toString('base64')}`;
const decodeVmess = uri => JSON.parse(Buffer.from(uri.slice(8), 'base64').toString('utf8'));

// Run the real intake (including URL normalization), Base64 subscription
// serializer and final YAML generator, rather than only round-tripping helpers.
function intake(source) {
    const nodes = parseNodeList(source);
    expect(nodes).toHaveLength(1);
    const base64 = base64EncodeUtf8(serializeUriSubscription(nodes.map(node => node.url).join('\n')));
    const uri = Buffer.from(base64, 'base64').toString('utf8');
    return { uri, proxy: yaml.load(generateProxiesOnly(uri)).proxies[0] };
}
const intakeYaml = proxy => intake(yaml.dump({ proxies: [proxy] }));
const query = uri => new URL(uri).searchParams;

describe('V2Ray gRPC service identity', () => {
    it.each(protocols)('%s keeps the service name through YAML intake and both exports', type => {
        const { uri, proxy } = intakeYaml({ ...base, type, network: 'grpc', tls: true,
            'grpc-opts': { 'grpc-service-name': 'my/service' } });
        expect(proxy['grpc-opts']).toEqual({ 'grpc-service-name': 'my/service' });
        if (type === 'vmess') expect(decodeVmess(uri)).toMatchObject({ net: 'grpc', path: 'my/service', type: 'gun' });
        else expect(query(uri).get('serviceName')).toBe('my/service');
    });

    it('does not use a VMess authority hostname as the service name', () => {
        const source = encodeVmess({ net: 'grpc', path: 'MyService', host: 'authority.example', tls: 'tls', sni: 'sni.example' });
        const { uri, proxy } = intake(source);
        expect(decodeVmess(uri)).toMatchObject({ path: 'MyService', host: 'authority.example' });
        expect(proxy).toMatchObject({ network: 'grpc', 'grpc-opts': { 'grpc-service-name': 'MyService' }, servername: 'sni.example' });
        expect(proxy['grpc-opts']).not.toHaveProperty('grpc-authority');
    });

    it('keeps an independent VLESS authority for native URI clients', () => {
        const source = `vless://${uuid}@node.example:8443?type=grpc&serviceName=MyService&authority=authority.example&security=tls&sni=sni.example#demo`;
        const { uri, proxy } = intake(source);
        expect(query(uri).get('authority')).toBe('authority.example');
        expect(proxy['grpc-opts']['grpc-service-name']).toBe('MyService');
    });
});

describe('VLESS XHTTP settings', () => {
    const options = {
        path: '/upload', host: 'up.example', mode: 'packet-up',
        headers: { Authorization: 'Bearer example', 'X-Client': 'test' },
        'no-grpc-header': false, 'x-padding-bytes': '100-200', 'x-padding-obfs-mode': true,
        'x-padding-key': 'pad', 'x-padding-header': 'X-Padding', 'x-padding-placement': 'header',
        'x-padding-method': 'tokenish', 'uplink-http-method': 'PUT',
        'session-placement': 'header', 'session-key': 'X-Session', 'session-table': 'uuid', 'session-length': '36',
        'seq-placement': 'header', 'seq-key': 'X-Sequence', 'uplink-data-placement': 'header',
        'uplink-data-key': 'X-Payload', 'uplink-chunk-size': 4096,
        'sc-max-each-post-bytes': 100000, 'sc-min-posts-interval-ms': 10,
        'max-receive-buffer-per-stream': 65536,
        'reuse-settings': { 'max-concurrency': '2-8', 'h-keep-alive-period': -1 },
        'download-settings': {
            server: 'down.example', port: 443, tls: true, servername: 'down-sni.example',
            'client-fingerprint': 'chrome', 'skip-cert-verify': false, alpn: ['h2'],
            path: '/download', host: 'down-host.example', headers: { 'X-Download': 'yes' },
            'reuse-settings': { 'max-connections': '4', 'h-max-request-times': '10-20' },
            'max-receive-buffer-per-stream': 32768
        }
    };

    it('keeps XHTTP path, host, mode, H3 ALPN and nested options through real YAML input', () => {
        const { uri, proxy } = intakeYaml({ ...base, type: 'vless', network: 'xhttp', tls: true, alpn: ['h3'], 'xhttp-opts': options });
        expect(proxy).toMatchObject({ network: 'xhttp', alpn: ['h3'], 'xhttp-opts': options });
        expect(query(uri).get('path')).toBe('/upload');
        expect(query(uri).get('host')).toBe('up.example');
        expect(query(uri).get('mode')).toBe('packet-up');
        const extra = JSON.parse(query(uri).get('extra'));
        expect(extra).toMatchObject({ headers: options.headers, noGRPCHeader: false,
            sessionIDPlacement: 'header', scMinPostsIntervalMs: 10,
            xmux: { maxConcurrency: '2-8', hKeepAlivePeriod: -1 },
            downloadSettings: { address: 'down.example', port: 443, security: 'tls',
                tlsSettings: { serverName: 'down-sni.example', allowInsecure: false, alpn: ['h2'] },
                xhttpSettings: { path: '/download', host: 'down-host.example', extra: { xmux: { maxConnections: '4' } } } }
        });
        expect(extra).not.toHaveProperty('download-settings');
    });

    it('converts a native Xray extra payload, including separate download TLS', () => {
        const extra = { headers: { Authorization: 'Bearer token' },
            xmux: { maxConnections: 4, hKeepAlivePeriod: -1 },
            downloadSettings: { address: 'down.example', port: 443, network: 'xhttp', security: 'tls',
                tlsSettings: { serverName: 'down.example', allowInsecure: true, alpn: ['h2'] },
                xhttpSettings: { path: '/down', host: 'cdn.example', headers: { 'X-Test': 'yes' } } } };
        const source = `vless://${uuid}@node.example:8443?type=xhttp&security=tls&path=%2Fup&mode=packet-up&extra=${encodeURIComponent(JSON.stringify(extra))}#demo`;
        const { uri, proxy } = intake(source);
        expect(JSON.parse(query(uri).get('extra'))).toEqual(extra);
        expect(proxy['xhttp-opts']).toMatchObject({ path: '/up', mode: 'packet-up', headers: extra.headers,
            'reuse-settings': { 'max-connections': '4', 'h-keep-alive-period': -1 },
            'download-settings': { server: 'down.example', port: 443, tls: true, servername: 'down.example',
                'skip-cert-verify': true, alpn: ['h2'], path: '/down', host: 'cdn.example', headers: { 'X-Test': 'yes' } } });
    });

    it('keeps download Reality settings in the Reality block used by Xray', () => {
        const download = { server: 'down.example', tls: true, servername: 'cover.example',
            'client-fingerprint': 'chrome', 'reality-opts': { 'public-key': publicKey, 'short-id': 'abcd' } };
        const { uri, proxy } = intakeYaml({ ...base, type: 'vless', network: 'xhttp', tls: true,
            'xhttp-opts': { path: '/up', mode: 'packet-up', 'download-settings': download } });
        expect(JSON.parse(query(uri).get('extra')).downloadSettings).toMatchObject({ security: 'reality',
            realitySettings: { serverName: 'cover.example', fingerprint: 'chrome', publicKey, shortId: 'abcd' } });
        expect(proxy['xhttp-opts']['download-settings']).toMatchObject(download);
    });

    it('preserves an explicit non-TLS download override, but leaves absent TLS inherited', () => {
        for (const download of [{ server: 'down.example', tls: false }, { path: '/other' }]) {
            const { proxy } = intakeYaml({ ...base, type: 'vless', network: 'xhttp', tls: true,
                'xhttp-opts': { mode: 'packet-up', 'download-settings': download } });
            expect(proxy['xhttp-opts']['download-settings']).toEqual(download);
        }
    });

    it('does not invent a Host header from SNI or throw on an invalid extra payload', () => {
        const proxy = urlToClashProxy(`vless://${uuid}@node.example:443?type=xhttp&security=tls&sni=sni.example&path=%2Fup&extra=not-json`);
        expect(proxy['xhttp-opts']).toEqual({ path: '/up' });
    });
});

describe('HTTPUpgrade is represented as Mihomo WebSocket options', () => {
    it.each(protocols)('%s exports the HTTPUpgrade transport from valid Mihomo YAML', type => {
        const { uri, proxy } = intakeYaml({ ...base, type, tls: true, network: 'ws',
            'ws-opts': { path: '/upgrade', headers: { Host: 'cdn.example' }, 'v2ray-http-upgrade': true } });
        if (type === 'vmess') expect(decodeVmess(uri)).toMatchObject({ net: 'httpupgrade', path: '/upgrade', host: 'cdn.example' });
        else expect(query(uri).get('type')).toBe('httpupgrade');
        expect(proxy).toMatchObject({ network: 'ws', 'ws-opts': {
            path: '/upgrade', headers: { Host: 'cdn.example' }, 'v2ray-http-upgrade': true } });
        expect(proxy).not.toHaveProperty('httpupgrade-opts');
    });

    it.each(protocols)('%s converts native HTTPUpgrade links to the core-recognized ws network', type => {
        const source = type === 'vmess' ? encodeVmess({ net: 'httpupgrade', path: '/up', host: 'cdn.example', tls: 'tls' })
            : `${type}://${type === 'vless' ? uuid : 'password'}@node.example:8443?type=httpupgrade&security=tls&path=%2Fup&host=cdn.example#demo`;
        expect(intake(source).proxy).toMatchObject({ network: 'ws', 'ws-opts': {
            path: '/up', headers: { Host: 'cdn.example' }, 'v2ray-http-upgrade': true } });
    });

    it.each(protocols)('%s keeps fast-open while retaining other request-path query arguments', type => {
        const { proxy } = intakeYaml({ ...base, type, tls: true, network: 'ws',
            'ws-opts': { path: '/up?token=demo', 'v2ray-http-upgrade': true, 'v2ray-http-upgrade-fast-open': true } });
        expect(proxy['ws-opts']).toMatchObject({ path: '/up?token=demo', 'v2ray-http-upgrade': true, 'v2ray-http-upgrade-fast-open': true });
    });
});

describe('TCP HTTP camouflage and ordinary WebSocket', () => {
    it.each(['vless', 'vmess'])('%s maps Mihomo HTTP camouflage to native TCP+HTTP, not HTTP/2', type => {
        const source = { ...base, type, network: 'http', tls: true,
            'http-opts': { path: ['/one', '/two'], headers: { Host: ['a.example', 'b.example'] } } };
        const { uri, proxy } = intakeYaml(source);
        expect(proxy).toMatchObject({ network: 'http', 'http-opts': source['http-opts'] });
        if (type === 'vmess') expect(decodeVmess(uri)).toMatchObject({ net: 'tcp', type: 'http', path: '/one,/two', host: 'a.example,b.example' });
        else expect(Object.fromEntries(query(uri))).toMatchObject({ type: 'tcp', headerType: 'http' });
    });

    it.each(['vless', 'vmess'])('%s converts native TCP+HTTP to Mihomo HTTP transport', type => {
        const source = type === 'vmess' ? encodeVmess({ net: 'tcp', type: 'http', path: '/camouflage', host: 'cdn.example' })
            : `vless://${uuid}@node.example:8443?type=tcp&headerType=http&path=%2Fcamouflage&host=cdn.example#demo`;
        expect(intake(source).proxy).toMatchObject({ network: 'http', 'http-opts': {
            path: ['/camouflage'], headers: { Host: ['cdn.example'] } } });
    });

    it.each(protocols)('%s keeps ordinary WebSocket with early data and does not enable HTTPUpgrade', type => {
        const { proxy } = intakeYaml({ ...base, type, network: 'ws', tls: true,
            'ws-opts': { path: '/ws?token=demo', headers: { Host: 'cdn.example' }, 'max-early-data': 2048, 'early-data-header-name': 'Sec-WebSocket-Protocol' } });
        expect(proxy).toMatchObject({ network: 'ws', 'ws-opts': { path: '/ws?token=demo',
            headers: { Host: 'cdn.example' }, 'max-early-data': 2048, 'early-data-header-name': 'Sec-WebSocket-Protocol' } });
        expect(proxy['ws-opts']).not.toHaveProperty('v2ray-http-upgrade');
    });

    it('keeps legacy HTTP/2 distinct from HTTP camouflage in both directions', () => {
        const { uri, proxy } = intakeYaml({ ...base, type: 'vless', network: 'h2', tls: true,
            'h2-opts': { path: '/h2', host: ['a.example', 'b.example'] } });
        expect(query(uri).get('type')).toBe('http');
        expect(query(uri).has('headerType')).toBe(false);
        expect(proxy).toMatchObject({ network: 'h2', 'h2-opts': { path: '/h2', host: ['a.example', 'b.example'] } });
    });
});

describe('TLS, Reality, VLESS encryption and VMess cipher', () => {
    it.each(protocols.flatMap(type => [true, false].map(insecure => ({ type, insecure }))))('$type preserves explicit skip-cert-verify=$insecure and ALPN', ({ type, insecure }) => {
        const { uri, proxy } = intakeYaml({ ...base, type, tls: true, servername: 'sni.example', sni: 'sni.example',
            alpn: ['h2', 'http/1.1'], 'client-fingerprint': 'chrome', 'skip-cert-verify': insecure });
        expect(proxy).toMatchObject({ tls: true, servername: 'sni.example', alpn: ['h2', 'http/1.1'],
            'client-fingerprint': 'chrome', 'skip-cert-verify': insecure });
        if (type === 'vmess') expect(decodeVmess(uri).insecure).toBe(insecure ? '1' : '0');
        else expect(query(uri).get('allowInsecure')).toBe(insecure ? '1' : '0');
    });

    it.each(['insecure', 'allowInsecure', 'allow_insecure'])('accepts native Trojan %s without discarding ALPN', key => {
        const { proxy } = intake(`trojan://password@node.example:8443?${key}=1&alpn=h2%2Chttp%2F1.1#demo`);
        expect(proxy).toMatchObject({ 'skip-cert-verify': true, alpn: ['h2', 'http/1.1'] });
    });

    it('accepts native VMess insecure=1', () => {
        expect(intake(encodeVmess({ net: 'tcp', tls: 'tls', insecure: '1' })).proxy['skip-cert-verify']).toBe(true);
    });

    it.each(['vless', 'trojan'])('%s preserves Reality credentials and TLS fingerprint', type => {
        const source = { ...base, type, network: 'tcp', tls: true, sni: 'cover.example', servername: 'cover.example',
            'client-fingerprint': 'chrome', 'reality-opts': { 'public-key': publicKey, 'short-id': 'abcd' } };
        const { uri, proxy } = intakeYaml(source);
        expect(Object.fromEntries(query(uri))).toMatchObject({ security: 'reality', sni: 'cover.example', fp: 'chrome', pbk: publicKey, sid: 'abcd' });
        expect(proxy).toMatchObject({ tls: true, 'client-fingerprint': 'chrome', 'reality-opts': source['reality-opts'] });
    });

    it('handles native Trojan Reality and the peer SNI alias', () => {
        const { proxy } = intake(`trojan://password@node.example:8443?security=reality&peer=cover.example&fp=chrome&pbk=${publicKey}&sid=abcd#demo`);
        expect(proxy).toMatchObject({ tls: true, sni: 'cover.example', 'reality-opts': { 'public-key': publicKey, 'short-id': 'abcd' } });
    });

    it('preserves enabled VLESS encryption through YAML intake and native URI intake', () => {
        const encryption = `mlkem768x25519plus.native.1rtt.${publicKey}`;
        const first = intakeYaml({ ...base, type: 'vless', encryption, tls: true });
        expect(query(first.uri).get('encryption')).toBe(encryption);
        expect(first.proxy.encryption).toBe(encryption);
        expect(intake(first.uri).proxy.encryption).toBe(encryption);
    });

    it.each(['auto', 'none', 'aes-128-gcm', 'chacha20-poly1305'])('keeps VMess cipher %s instead of resetting it to auto', cipher => {
        const { uri, proxy } = intakeYaml({ ...base, type: 'vmess', cipher });
        expect(decodeVmess(uri).scy).toBe(cipher);
        expect(proxy.cipher).toBe(cipher);
    });

    it('does not confuse a certificate SHA256 with a ClientHello fingerprint', () => {
        const fingerprint = 'a'.repeat(64);
        const { uri, proxy } = intakeYaml({ ...base, type: 'trojan', fingerprint, 'client-fingerprint': 'firefox' });
        expect(query(uri).get('fp')).toBe('firefox');
        expect(query(uri).get('pcs')).toBe(fingerprint);
        expect(proxy).toMatchObject({ fingerprint, 'client-fingerprint': 'firefox' });
    });
});

describe('browser conversion uses the same native share parameters', () => {
    it.each(protocols)('%s browser imports preserve HTTPUpgrade, ALPN and certificate verification', type => {
        const uri = browserConvert({ ...base, type, tls: true, alpn: ['http/1.1'], 'skip-cert-verify': true,
            network: 'ws', 'ws-opts': { path: '/up', 'v2ray-http-upgrade': true } });
        expect(urlToClashProxy(uri)).toMatchObject({ network: 'ws', alpn: ['http/1.1'],
            'skip-cert-verify': true, 'ws-opts': { path: '/up', 'v2ray-http-upgrade': true } });
    });

    it.each(protocols)('%s retains basic TCP parameters, name and IPv6 without throwing', type => {
        const uri = browserConvert({ ...base, type, server: '2001:db8::1' });
        expect(urlToClashProxy(uri)).toMatchObject({ name: base.name, server: '2001:db8::1', port: 8443 });
        expect(browserConvert({ ...base, type, server: 'bad/host' })).toBeNull();
    });
});
