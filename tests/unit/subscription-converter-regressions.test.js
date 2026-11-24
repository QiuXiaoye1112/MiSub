import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { generateProxiesOnly } from '../../functions/modules/subscription/builtin-clash-generator.js';
import { convertClashProxyToUrl } from '../../functions/utils/clash-to-url.js';
import { urlToClashProxy } from '../../functions/utils/url-to-clash.js';

const addr = { name: 'demo', server: 'example.invalid', port: 443 };

describe('subscription converter protocol regressions', () => {
    it('round-trips a Trojan gRPC service name', () => {
        const uri = convertClashProxyToUrl({
            ...addr, type: 'trojan', password: 'fake', network: 'grpc',
            'grpc-opts': { 'grpc-service-name': 'my/service' }
        });
        expect(urlToClashProxy(uri)).toMatchObject({
            network: 'grpc', 'grpc-opts': { 'grpc-service-name': 'my/service' }
        });
    });
    it('preserves v2ray-plugin through Clash input and URI parsing', () => {
        const uri = convertClashProxyToUrl({
            ...addr, type: 'ss', cipher: 'aes-128-gcm', password: 'fake',
            plugin: 'v2ray-plugin', 'plugin-opts': { host: 'example.invalid', mode: 'websocket', path: '/stream;v=1', tls: true }
        });
        expect(urlToClashProxy(uri)).toMatchObject({
            plugin: 'v2ray-plugin', 'plugin-opts': { host: 'example.invalid', mode: 'websocket', path: '/stream;v=1', tls: true }
        });
    });
    it('preserves TLS and optional credentials in HTTP proxy nodes, not subscription URLs', () => {
        const uri = convertClashProxyToUrl({ ...addr, type: 'http', tls: true, sni: 'example.invalid' });
        expect(uri).toMatch(/^https:\/\//);
        expect(yaml.load(generateProxiesOnly(uri)).proxies[0]).toMatchObject({ type: 'http', tls: true, sni: 'example.invalid' });
        expect(urlToClashProxy('http://example.invalid:8090#demo')).toMatchObject({type: 'http', port: 8090});
        expect(urlToClashProxy('https://example.invalid/subscription/mixed')).toBeNull();
    });
    it('round-trips Hysteria v1 for Clash', () => {
        const uri = convertClashProxyToUrl({
            ...addr, type: 'hysteria', 'auth-str': 'fake', up: '30 Mbps', down: '100 Mbps',
            protocol: 'udp', obfs: 'example value'
        });
        expect(urlToClashProxy(uri)).toMatchObject({
            type: 'hysteria', 'auth-str': 'fake', up: '30 Mbps', down: '100 Mbps',
            protocol: 'udp', obfs: 'example value'
        });
    });
});
