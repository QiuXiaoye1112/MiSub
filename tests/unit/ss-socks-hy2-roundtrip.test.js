import { describe, expect, it } from 'vitest';
import yaml from 'js-yaml';
import { convertClashProxyToUrl } from '../../functions/utils/clash-to-url.js';
import { urlToClashProxy } from '../../functions/utils/url-to-clash.js';
import { extractValidNodes, parseNodeList } from '../../functions/modules/utils/node-parser.js';
import { generateProxiesOnly } from '../../functions/modules/subscription/builtin-clash-generator.js';
import { getUriCompatibilityWarnings, serializeUriSubscription } from '../../functions/modules/subscription/ss2022-uri-export.js';
import { convertShadowsocksToUrl } from '../../src/utils/protocols/converters/shadowsocks.js';
import { convertSocks5ToUrl } from '../../src/utils/protocols/converters/socks5.js';
import { convertHysteriaToUrl } from '../../src/utils/protocols/converters/hysteria.js';
import { formatUriHost, parseHostPort } from '../../src/shared/uri-codec.js';

const address = { name: '🌍 roundtrip', server: '2001:db8::1', port: 443 };
const ss = { ...address, type: 'ss', cipher: 'aes-128-gcm', password: 'test' };
const hy2 = { ...address, type: 'hysteria2', password: 'test', sni: 'example.com' };
const toYamlProxy = uri => yaml.load(generateProxiesOnly(uri)).proxies[0];
const fromYaml = proxy => extractValidNodes(yaml.dump({ proxies: [proxy] }))[0];

describe('Shadowsocks source → URI → Mihomo', () => {
    it.each(['???', 'a:@/#?%3A%25', '中文密码🙂:%2F'])('uses UTF-8 Base64URL for legacy SS credentials %s', password => {
        const source = { ...ss, password };
        const uri = fromYaml(source);
        expect(uri).toMatch(/^ss:\/\/[A-Za-z0-9_-]+@\[2001:db8::1\]:443/);
        expect(new URL(uri).port).toBe('443');
        expect(toYamlProxy(uri)).toMatchObject(source);
        expect(convertShadowsocksToUrl(source)).toBe(uri);
        expect(toYamlProxy(parseNodeList(uri)[0].url)).toMatchObject(source);
    });

    it('decodes legacy whole-URI Base64 and plain escaped credentials exactly once', () => {
        const password = '中文:@%3A';
        const encoded = Buffer.from(`aes-128-gcm:${password}@[2001:db8::1]:8388`).toString('base64');
        expect(urlToClashProxy(`ss://${encoded}#legacy`)).toMatchObject({ server: address.server, port: 8388, password });
        expect(urlToClashProxy(`ss://aes-128-gcm:${encodeURIComponent(password)}@example.com:8388`)).toMatchObject({ password });
    });

    it('normalizes imported/cached standard Base64 userinfo as well as generated YAML', () => {
        const password = '???';
        const rawUser = Buffer.from(`aes-128-gcm:${password}`).toString('base64');
        const suffix = '/?plugin=v2ray-plugin%3Bmode%3Dwebsocket%3Bmux%3D0%3Bpath%3D%2F%2525#node%20one';
        const raw = `ss://${rawUser}@[2001:db8::1]:443${suffix}`;
        const normalized = serializeUriSubscription(raw, { target: 'v2rayn' });
        expect(normalized).toContain(`ss://${Buffer.from(`aes-128-gcm:${password}`).toString('base64url')}@`);
        expect(normalized.endsWith(suffix)).toBe(true);
        expect(toYamlProxy(normalized).password).toBe(password);
        expect(serializeUriSubscription(normalized, { target: 'v2rayn' })).toBe(normalized);
        const legacy = `ss://${Buffer.from(`aes-128-gcm:${password}@[2001:db8::1]:443`).toString('base64')}#legacy`;
        expect(new URL(serializeUriSubscription(legacy)).port).toBe('443');
        const key = Buffer.alloc(32, 255).toString('base64');
        const encoded2022 = Buffer.from(`2022-blake3-aes-256-gcm:${key}`).toString('base64url');
        expect(serializeUriSubscription(`ss://${encoded2022}@example.com:443`)).toBe(`ss://2022-blake3-aes-256-gcm:${encodeURIComponent(key)}@example.com:443`);
    });

    it('retains SS2022 multiple keys with +, /, = and the key separator', () => {
        const password = `${Buffer.alloc(32, 255).toString('base64')}:${Buffer.alloc(32, 250).toString('base64')}`;
        const source = { ...ss, cipher: '2022-blake3-aes-256-gcm', password, udp: false };
        const uri = fromYaml(source);
        expect(uri).toContain(`:${encodeURIComponent(password)}@`);
        expect(serializeUriSubscription(uri)).toBe(uri);
        expect(toYamlProxy(uri)).toMatchObject(source);
        expect(convertShadowsocksToUrl(source)).toBe(uri);
    });

    it.each([
        ['v2ray-plugin', { mode: 'websocket', host: 'example.com', path: '/%25%3B;key=value:part\\last', mux: false, tls: false, 'skip-cert-verify': false, headers: { 'X-Test': '/%253B;=:\\', Host: 'example.com' } }],
        ['shadow-tls', { host: 'example.com', password: 'test;%3A:=\\', version: 3 }],
        ['gost-plugin', { mode: 'websocket', host: 'example.com', path: '/t;%2F=\\', tls: true, 'skip-cert-verify': false }],
        ['restls', { host: 'example.com', password: 'test%3B;:=\\', 'version-hint': 'tls13', 'restls-script': '250?100<2,200~20,150,100~200' }],
    ])('preserves %s options and literal percent sequences', (plugin, opts) => {
        const source = { ...ss, plugin, 'plugin-opts': opts };
        const uri = fromYaml(source);
        expect(uri).toContain('plugin=');
        expect(toYamlProxy(uri)).toMatchObject(source);
        expect(toYamlProxy(uri)['plugin-opts']).toEqual(opts);
        expect(convertShadowsocksToUrl(source)).toBe(uri);
        expect(toYamlProxy(convertClashProxyToUrl(urlToClashProxy(uri)))['plugin-opts']).toEqual(opts);
    });

    it('normalizes obfs aliases and does not turn literal strings into booleans', () => {
        const source = { ...ss, plugin: 'simple-obfs', 'plugin-opts': { mode: 'http', host: 'example.com', uri: 'false' } };
        const uri = fromYaml(source);
        expect(toYamlProxy(uri)).toMatchObject({ plugin: 'obfs', 'plugin-opts': source['plugin-opts'] });
        expect(urlToClashProxy(`ss://YWVzLTEyOC1nY206dGVzdA@example.com:443/?plugin=${encodeURIComponent('v2ray-plugin;path=false;tls=false;mux=0')}`)['plugin-opts']).toEqual({ path: 'false', tls: false, mux: false });
    });

    it.each([true, false])('preserves UDP and UOT booleans %s', enabled => {
        const source = { ...ss, udp: enabled, 'udp-over-tcp': enabled, 'udp-over-tcp-version': 2 };
        expect(toYamlProxy(fromYaml(source))).toMatchObject(source);
        expect(urlToClashProxy(convertClashProxyToUrl(ss).replace('#', `?uot=${Number(enabled)}&uot-version=2#`))).toMatchObject({ 'udp-over-tcp': enabled, 'udp-over-tcp-version': 2 });
    });

    it('preserves the UOT default version and the effective simple-obfs default host', () => {
        expect(toYamlProxy(fromYaml({ ...ss, 'udp-over-tcp': true, 'udp-over-tcp-version': 0 }))).toMatchObject({ 'udp-over-tcp': true, 'udp-over-tcp-version': 0 });
        const uri = fromYaml({ ...ss, plugin: 'obfs', 'plugin-opts': { mode: 'http' } });
        expect(toYamlProxy(uri)['plugin-opts']).toEqual({ mode: 'http', host: 'bing.com' });
        expect(getUriCompatibilityWarnings(uri, { target: 'v2rayn' })).toEqual([]);
        expect(getUriCompatibilityWarnings(uri.replace('%3Bobfs-host%3Dbing.com', ''), { target: 'v2rayn' })).toContainEqual(expect.objectContaining({ code: 'unsupported-ss-plugin-options' }));
    });

    it('writes TLS as a SIP003 flag for valid weakly typed Mihomo booleans', () => {
        const source = { ...ss, plugin: 'v2ray-plugin', 'plugin-opts': { mode: 'websocket', tls: 1, mux: 0 }, 'client-fingerprint': 'chrome' };
        const uri = fromYaml(source);
        expect(new URL(uri).searchParams.get('plugin')).toContain(';tls;');
        expect(toYamlProxy(uri)).toMatchObject(source);
        expect(getUriCompatibilityWarnings(uri, { target: 'v2rayn' })).toEqual([]);
        const defaultMux = fromYaml({ ...ss, plugin: 'v2ray-plugin', 'plugin-opts': { mode: 'websocket' } });
        expect(getUriCompatibilityWarnings(defaultMux, { target: 'v2rayn' })).toContainEqual(expect.objectContaining({ code: 'unsupported-ss-plugin-mux' }));
        const raw = `ss://YWVzLTEyOC1nY206dGVzdA@example.com:443/?plugin=${encodeURIComponent('v2ray-plugin;mode=websocket;tls=1;mux=0')}`;
        const issues = [];
        serializeUriSubscription(raw, { target: 'v2rayn', onWarning: issue => issues.push(issue) });
        expect(issues).toContainEqual(expect.objectContaining({ code: 'unsupported-ss-plugin-tls-flag' }));
    });
});

describe('SOCKS URI authentication and options', () => {
    it.each(['socks', 'socks5', 'SOCKS5'])('accepts %s without authentication', scheme => {
        expect(toYamlProxy(`${scheme}://[2001:db8::1]:1080#noauth`)).toMatchObject({ type: 'socks5', server: address.server, port: 1080 });
        expect(toYamlProxy(`${scheme}://[2001:db8::1]:1080#noauth`)).not.toHaveProperty('username');
    });

    it('accepts UTF-8 Base64 credentials and preserves password colons', () => {
        const auth = Buffer.from('user:中文:pass%3A/@').toString('base64url');
        expect(toYamlProxy(`socks://${auth}@example.com:1080`)).toMatchObject({ username: 'user', password: '中文:pass%3A/@' });
    });

    it('keeps certificate pins separate from the client fingerprint', () => {
        const source = { ...address, type: 'socks5', tls: true, fingerprint: 'AB'.repeat(32), 'client-fingerprint': 'chrome', 'name-cert-verify': 'example.com' };
        expect(toYamlProxy(fromYaml(source))).toMatchObject(source);
    });

    it.each([
        { username: 'user:@%3A', password: 'pass:/#?@%3A%25' },
        { username: 'user', password: '' },
        { username: '', password: 'pass' },
        {},
    ])('round-trips credentials with explicit TLS and UDP flags %j', credentials => {
        const source = { ...address, type: 'socks5', ...credentials, tls: true, udp: true, 'skip-cert-verify': false, sni: 'example.com' };
        const uri = fromYaml(source);
        expect(convertSocks5ToUrl(source)).toBe(uri);
        expect(toYamlProxy(uri)).toMatchObject(source);
        expect(toYamlProxy(uri).type).toBe('socks5');
        expect(toYamlProxy(fromYaml({ ...source, tls: false, udp: false }))).toMatchObject({ tls: false, udp: false });
    });
});

describe('Hysteria2 native URI, N/NG URI and Mihomo YAML', () => {
    it.each(['198.51.100.1', 'example.com', '2001:db8::1'])('preserves hopping and interval for %s', server => {
        const source = { ...hy2, server, port: 20000, ports: '20000-30000,35000,40000-41000', 'hop-interval': 15, 'skip-cert-verify': false };
        const uri = fromYaml(source);
        expect(uri).toContain(`${formatUriHost(server)}:${source.ports}?`);
        expect(convertHysteriaToUrl(source)).toBe(uri);
        expect(toYamlProxy(uri)).toMatchObject(source);
        for (const target of ['v2rayn', 'v2rayng', 'V2Ray']) {
            const normalized = serializeUriSubscription(uri, { target });
            const parsed = new URL(normalized);
            expect(parsed.port).toBe('20000');
            expect(parsed.searchParams.get('mport')).toBe(source.ports);
            expect(toYamlProxy(normalized)).toMatchObject(source);
            expect(serializeUriSubscription(normalized, { target })).toBe(normalized);
        }
        expect(serializeUriSubscription(uri, { target: 'shadowrocket' })).toBe(uri);
        expect(serializeUriSubscription(uri)).toBe(uri);
    });

    it('accepts N/NG mport input without discarding the chosen integer port', () => {
        expect(toYamlProxy('hy2://test@[2001:db8::1]:443?mport=20000-30000%2C35000&hopInterval=15-30#node')).toMatchObject({
            type: 'hysteria2', server: address.server, port: 443, ports: '20000-30000,35000', 'hop-interval': '15-30'
        });
    });

    it('supports ports-only YAML, uppercase scheme and one-time password decoding', () => {
        const source = { ...hy2, port: undefined, ports: '20000-30000', password: 'p:@/#?%25%3A', 'hop-interval': '15-30' };
        const uri = fromYaml(source);
        expect(toYamlProxy(uri.replace('hysteria2://', 'HYSTERIA2://'))).toMatchObject({ ...source, port: 20000 });
    });

    it('preserves TLS, obfs, bandwidth and certificate fields with hopping', () => {
        const source = { ...hy2, password: 'p:@/#?%25%3A', ports: '443,8443', 'hop-interval': 30, obfs: 'salamander', 'obfs-password': 'o;%25/@#?', alpn: ['h3'], up: '10 Mbps', down: '50 Mbps', fingerprint: 'AA:BB', 'skip-cert-verify': false, 'dialer-proxy': 'upstream', lazy: false };
        expect(toYamlProxy(fromYaml(source))).toMatchObject(source);
    });

    it.each([0, '0-60'])('retains Mihomo default interval %s and CRLF subscriptions', interval => {
        const uri = fromYaml({ ...hy2, ports: '443,8443', 'hop-interval': interval });
        expect(toYamlProxy(uri)['hop-interval']).toBe(interval);
        const converted = serializeUriSubscription(`${uri}\r\n`, { target: 'v2rayn' });
        expect(converted).toContain('mport=443%2C8443');
        expect(converted.endsWith('\r\n')).toBe(true);
    });

    it.each(['10000-', '10000-1', '0-10000', '65536', '443/path', '443junk', '20000-30000,', '20000:30000'])('rejects invalid HY2 port input %s without truncating it', ports => {
        expect(urlToClashProxy(`hy2://test@example.com:${ports}`)).toBeNull();
        expect(urlToClashProxy(`hy2://test@example.com:443?mport=${encodeURIComponent(ports)}`)).toBeNull();
    });
});

describe('shared authority validation and importer limitations', () => {
    it.each(['[2001:db8::1]:443junk', '[2001:db8::1]:0', '[2001:db8::1]:65536', '2001:db8::1:443', 'example.com:443/path', 'example.com:443//', '[broken]:443', 'example.com:0', 'example.com:443-445'])('rejects malformed authority %s', value => {
        expect(() => parseHostPort(value)).toThrow();
    });

    it('allows an optional root slash and retains raw IPv6 in VMess JSON', () => {
        expect(parseHostPort('[2001:db8::1]:443/')).toEqual({ server: address.server, port: 443 });
        const uri = convertClashProxyToUrl({ ...address, type: 'vmess', uuid: '00000000-0000-4000-a000-000000000001' });
        expect(JSON.parse(Buffer.from(uri.slice(8), 'base64').toString()).add).toBe(address.server);
    });

    it('reports unsupported plugin imports without silently producing bare SS', () => {
        const uri = fromYaml({ ...ss, plugin: 'shadow-tls', 'plugin-opts': { version: 3, host: 'example.com', password: 'not-in-warning' } });
        for (const target of ['v2rayn', 'v2rayng']) {
            const issues = getUriCompatibilityWarnings(uri, { target });
            expect(issues.some(issue => issue.code === 'unsupported-ss-plugin')).toBe(true);
            expect(JSON.stringify(issues)).not.toContain('not-in-warning');
            expect(serializeUriSubscription(uri, { target })).toContain('plugin=shadow-tls');
        }
        const ws = fromYaml({ ...ss, plugin: 'v2ray-plugin', 'plugin-opts': { mode: 'websocket', path: '/ws', tls: true, mux: false } });
        expect(getUriCompatibilityWarnings(ws, { target: 'v2rayn' })).toEqual([]);
        expect(getUriCompatibilityWarnings(ws, { target: 'v2rayng' })).toContainEqual(expect.objectContaining({ code: 'unsupported-ss-plugin' }));
    });

    it('distinguishes an ignored hop interval from unusable SOCKS TLS', () => {
        const hopping = fromYaml({ ...hy2, ports: '443,8443', 'hop-interval': 20 });
        expect(getUriCompatibilityWarnings(hopping, { target: 'v2rayn' })).toContainEqual(expect.objectContaining({ code: 'ignored-hy2-hop-interval' }));
        expect(getUriCompatibilityWarnings(fromYaml({ ...address, type: 'socks5', tls: true }), { target: 'v2rayng' })).toContainEqual(expect.objectContaining({ code: 'unsupported-socks-tls' }));
    });
});
