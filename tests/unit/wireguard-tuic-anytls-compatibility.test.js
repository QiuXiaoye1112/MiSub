import yaml from 'js-yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { convertClashProxyToUrl } from '../../functions/utils/clash-to-url.js';
import { urlToClashProxy } from '../../functions/utils/url-to-clash.js';
import { extractValidNodes } from '../../functions/modules/utils/node-parser.js';
import { generateProxiesOnly } from '../../functions/modules/subscription/builtin-clash-generator.js';
import { renderClashFromTemplateModel } from '../../functions/modules/subscription/template-renderers/render-clash.js';
import { clashFix } from '../../functions/utils/format-utils.js';
import { getWireguardUriExportIssue, normalizeWireguardReserved } from '../../functions/utils/wireguard-compat.js';
import { getTuicUriExportIssue } from '../../functions/utils/tuic-compat.js';
import { convertClashProxyToUrl as browserConvert } from '../../src/utils/protocols/clash.js';

const key = Buffer.alloc(32, 42).toString('base64');
const peerKey = Buffer.alloc(32, 43).toString('base64');
const psk = Buffer.alloc(32, 44).toString('base64');
const uuid = '00000000-0000-4000-8000-000000000001';
const baseWg = { type: 'wireguard', name: 'WG demo', server: 'example.invalid', port: 51820, 'private-key': key, 'public-key': peerKey };

afterEach(() => vi.restoreAllMocks());

describe('WireGuard subscription compatibility', () => {
    it.each(['example.invalid', '192.0.2.1', '2001:db8::1'])('round-trips scalar dual-stack addresses and keys for %s', server => {
        const input = {
            ...baseWg, server, ip: '172.16.0.2', ipv6: '2001:db8::2', 'pre-shared-key': psk,
            'allowed-ips': ['0.0.0.0/0', '::/0'], reserved: 'AQID', mtu: 1420,
            'persistent-keepalive': 25, dns: ['1.1.1.1', '2606:4700:4700::1111'], 'remote-dns-resolve': false
        };
        const uri = convertClashProxyToUrl(input);
        const output = yaml.load(generateProxiesOnly(uri)).proxies[0];
        expect(output).toMatchObject({
            type: 'wireguard', server, port: 51820, 'private-key': key, 'public-key': peerKey,
            ip: '172.16.0.2/32', ipv6: '2001:db8::2/128', 'pre-shared-key': psk,
            'allowed-ips': ['0.0.0.0/0', '::/0'], reserved: [1, 2, 3], mtu: 1420,
            'persistent-keepalive': 25, dns: input.dns, 'remote-dns-resolve': false
        });
        expect(typeof output.ip).toBe('string');
        expect(typeof output.ipv6).toBe('string');
        expect(output).not.toHaveProperty('preshared-key');
        expect(browserConvert(input)).toBe(uri);
        expect(getWireguardUriExportIssue(uri)).toBeNull();
        if (server.includes(':')) expect(uri).toContain('@[2001:db8::1]:51820');
    });

    it.each([['AQID', [1, 2, 3]], ['0,128,255', [0, 128, 255]], [[0, 0, 0], [0, 0, 0]]])('accepts supported reserved representation %j', (input, expected) => {
        expect(normalizeWireguardReserved(input)).toEqual(expected);
        const uri = convertClashProxyToUrl({ ...baseWg, reserved: input });
        expect(urlToClashProxy(uri).reserved).toEqual(expected);
    });

    it.each(['1,2', '1,2,256', '-1,2,3', 'AQI=', 'not base64'])('rejects malformed reserved bytes %s', reserved => {
        expect(() => normalizeWireguardReserved(reserved)).toThrow();
    });

    it('accepts URI keys and an IPv6-only interface without inventing IPv4', () => {
        const uri = `wireguard://${encodeURIComponent(key)}@example.invalid:51820?publickey=${encodeURIComponent(peerKey)}&address=2001%3Adb8%3A%3A2%2F128&presharedkey=${encodeURIComponent(psk)}&reserved=AQID&keepalive=0&remote-dns-resolve=0`;
        expect(urlToClashProxy(uri)).toMatchObject({ ipv6: '2001:db8::2/128', 'pre-shared-key': psk, reserved: [1, 2, 3], 'persistent-keepalive': 0, 'remote-dns-resolve': false });
        expect(urlToClashProxy(uri)).not.toHaveProperty('ip');
    });

    it.each([undefined, false, true])('preserves remote DNS settings %s and uses the core default when missing', setting => {
        const input = { ...baseWg, ip: '172.16.0.2' };
        if (setting !== undefined) input['remote-dns-resolve'] = setting;
        const output = urlToClashProxy(convertClashProxyToUrl(input));
        expect(output['remote-dns-resolve']).toBe(setting ?? false);
    });

    it('flattens one peer using that peer endpoint and credentials', () => {
        const input = {
            type: 'wireguard', name: 'single peer', ip: '172.16.0.2', 'private-key': key,
            // Mihomo ignores these stale top-level peer fields.
            server: 'wrong.invalid', port: 1, 'public-key': 'wrong',
            peers: [{ server: '2001:db8::1', port: 51820, 'public-key': peerKey, 'pre-shared-key': psk, 'allowed-ips': ['0.0.0.0/0'], reserved: [1, 2, 3] }]
        };
        const uri = convertClashProxyToUrl(input);
        expect(uri).not.toContain('misub-wg');
        expect(urlToClashProxy(uri)).toMatchObject({ server: '2001:db8::1', port: 51820, 'public-key': peerKey, 'pre-shared-key': psk, 'allowed-ips': ['0.0.0.0/0'], reserved: [1, 2, 3] });
    });

    it('preserves every peer through YAML import, URI storage, rename and Mihomo output', () => {
        const input = {
            type: 'wireguard', name: '多 peer', ip: '172.16.0.2', ipv6: '2001:db8::2', 'private-key': key,
            'remote-dns-resolve': false, mtu: 1420, 'persistent-keepalive': 25,
            peers: [
                { server: '192.0.2.1', port: 51820, 'public-key': peerKey, 'pre-shared-key': psk, 'allowed-ips': ['10.0.0.0/8'], reserved: [1, 2, 3] },
                { server: '2001:db8::1', port: 51821, 'public-key': key, 'allowed-ips': ['2001:db8::/32'], reserved: [4, 5, 6] }
            ]
        };
        const [uri] = extractValidNodes(yaml.dump({ proxies: [input] }));
        expect(uri).toContain('misub-wg=');
        expect(getWireguardUriExportIssue(uri)).toMatchObject({ code: 'wireguard-multiple-peers', name: input.name });
        const renamed = uri.slice(0, uri.indexOf('#')) + '#renamed';
        const output = yaml.load(generateProxiesOnly(renamed)).proxies[0];
        expect(output).toMatchObject({ ...input, name: expect.stringContaining('renamed') });
        expect(output.peers).toEqual(input.peers);
        expect(browserConvert(input)).toBe(uri);
    });

    it('rejects a corrupt multi-peer envelope instead of falling back to its carrier endpoint', () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const uri = 'wireguard://fake@example.invalid:51820?misub-wg=invalid#broken';
        expect(urlToClashProxy(uri)).toBeNull();
        expect(getWireguardUriExportIssue(uri).code).toBe('wireguard-multiple-peers');
    });

    it('rejects an omitted endpoint port instead of inventing one', () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(urlToClashProxy('wireguard://fake@example.invalid?address=172.16.0.2/32')).toBeNull();
    });
});

describe('TUIC credential and option compatibility', () => {
    it.each(['abc:def:ghi', 'abc@def', 'abc#?/&+=%', '中文 密码', ''])('preserves the exact password %j through both input routes', password => {
        const input = { type: 'tuic', name: 'TUIC', server: '2001:db8::1', port: 443, uuid, password };
        const uri = convertClashProxyToUrl(input);
        expect(urlToClashProxy(uri)).toMatchObject(input);
        const nEncodedUri = `tuic://${encodeURIComponent(uuid + ':' + password)}@[2001:db8::1]:443#TUIC`;
        expect(urlToClashProxy(nEncodedUri)).toMatchObject(input);
        expect(browserConvert(input)).toBe(uri);
        expect(getTuicUriExportIssue(uri, { target: 'v2rayN' })).toBeNull();
    });

    it('keeps TUIC v4 tokens distinct from v5 UUIDs and reports URI-client limitations', () => {
        const input = { type: 'tuic', name: 'v4', server: 'example.invalid', port: 443, token: 'token:with@characters' };
        const uri = convertClashProxyToUrl(input);
        expect(uri).toContain('version=4');
        expect(urlToClashProxy(uri)).toMatchObject(input);
        expect(urlToClashProxy(uri)).not.toHaveProperty('uuid');
        for (const target of ['v2ray', 'v2rayN', 'v2rayNG']) {
            expect(getTuicUriExportIssue(uri, { target })).toMatchObject({ code: 'tuic-v4-uri-unsupported', severity: 'unsupported' });
        }
        for (const target of ['Shadowrocket', 'base64', '']) {
            expect(getTuicUriExportIssue(uri, { target })).toMatchObject({ code: 'tuic-v4-uri-unverified', severity: 'warning' });
        }
        expect(getTuicUriExportIssue(uri, { target: 'mihomo' })).toBeNull();
    });

    it('preserves explicit false and normalizes duration fields to Mihomo milliseconds', () => {
        const input = {
            type: 'tuic', server: 'example.invalid', port: 443, uuid, password: 'test',
            'heartbeat-interval': 15000, 'request-timeout': 8000,
            'reduce-rtt': false, 'disable-sni': false, 'fast-open': false, 'skip-cert-verify': false,
            'udp-over-stream': true, 'udp-over-stream-version': 2,
            'congestion-controller': 'bbr', 'udp-relay-mode': 'native', 'bbr-profile': 'conservative',
            'max-open-streams': 20, 'max-udp-relay-packet-size': 1500, cwnd: 32, ip: '192.0.2.2'
        };
        expect(urlToClashProxy(convertClashProxyToUrl(input))).toMatchObject(input);
        const output = urlToClashProxy(`tuic://${uuid}:test@example.invalid:443?heartbeat=15s&request_timeout=8s&zero_rtt_handshake=false&disable_sni=0`);
        expect(output).toMatchObject({ 'heartbeat-interval': 15000, 'request-timeout': 8000, 'reduce-rtt': false, 'disable-sni': false });
        expect(output).not.toHaveProperty('heartbeat');
    });
});

describe('AnyTLS compatibility', () => {
    it.each(['example.invalid', '192.0.2.1', '[2001:db8::1]'])('handles omitted port and slash for %s', host => {
        const output = urlToClashProxy(`anytls://test@${host}/?sni=real.example.invalid`);
        expect(output).toMatchObject({ server: host.replace(/^\[|\]$/g, ''), port: 443, password: 'test', sni: 'real.example.invalid' });
    });

    it('preserves TLS fingerprint, session values, zero values and booleans', () => {
        const input = {
            type: 'anytls', name: 'AnyTLS', server: '2001:db8::1', port: 443, password: 'a:b@中文/#%',
            sni: 'example.invalid', alpn: ['h2', 'http/1.1'], 'client-fingerprint': 'chrome',
            'idle-session-check-interval': 60, 'idle-session-timeout': 90, 'min-idle-session': 0,
            'skip-cert-verify': false, 'disable-reuse': false, udp: false, 'dialer-proxy': 'upstream'
        };
        const uri = convertClashProxyToUrl(input);
        expect(urlToClashProxy(uri)).toMatchObject(input);
        expect(browserConvert(input)).toBe(uri);
    });

    it('reads v2rayN fingerprint and underscore session aliases', () => {
        expect(urlToClashProxy('anytls://test@example.invalid:443?fp=chrome&idle_session_timeout=45s&min_idle_session=2&insecure=1')).toMatchObject({
            'client-fingerprint': 'chrome', 'idle-session-timeout': 45, 'min-idle-session': 2, 'skip-cert-verify': true
        });
    });
});

describe('WireGuard template YAML regression', () => {
    it.each([false, true, undefined])('keeps multiline YAML valid and preserves DNS setting %s', remoteDns => {
        const proxy = { ...baseWg, ip: '172.16.0.2' };
        if (remoteDns !== undefined) proxy['remote-dns-resolve'] = remoteDns;
        const original = yaml.dump({ proxies: [proxy] });
        const fixed = yaml.load(clashFix(original));
        expect(fixed.proxies[0].type).toBe('wireguard');
        expect(fixed.proxies[0]['remote-dns-resolve']).toBe(remoteDns ?? false);
        const rendered = yaml.load(renderClashFromTemplateModel({ proxies: [proxy] }));
        expect(rendered.proxies[0]).toEqual(proxy);
    });

    it('does not corrupt unrelated config or malformed input', () => {
        const unrelated = 'proxies:\n  - {name: direct, type: direct}\n';
        expect(clashFix(unrelated)).toBe(unrelated);
        const invalid = 'proxies: [wireguard';
        expect(clashFix(invalid)).toBe(invalid);
    });
});
