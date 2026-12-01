import { describe, expect, it } from 'vitest';
import yaml from 'js-yaml';
import { prepareUriSubscription } from '../../functions/modules/subscription/uri-export.js';
import { convertClashProxyToUrl } from '../../functions/utils/clash-to-url.js';
import { parseNodeList } from '../../functions/modules/utils/node-parser.js';
import { generateProxiesOnly } from '../../functions/modules/subscription/builtin-clash-generator.js';
import { ProcessorService } from '../../functions/services/processor-service.js';

const uuid = '00000000-0000-4000-8000-000000000001';
const key = Buffer.alloc(32, 42).toString('base64');
const compatible = 'trojan://test@node.example:443#valid';
const multiPeer = {
    type: 'wireguard', name: 'multi', ip: '172.16.0.2', 'private-key': key,
    peers: [
        { server: '192.0.2.1', port: 51820, 'public-key': key, 'allowed-ips': ['10.0.0.0/8'] },
        { server: '192.0.2.2', port: 51821, 'public-key': key, 'allowed-ips': ['192.168.0.0/16'] }
    ]
};

describe('destination-specific URI export', () => {
    it.each(['v2rayn', 'v2rayng', 'v2ray'])('exports an integer HY2 port with mport for %s', target => {
        const uri = 'hysteria2://p%40ss@[2001:db8::1]:30000-50000,55000?sni=tls.example&hop-interval=20#HY2';
        const result = prepareUriSubscription(uri, { target });
        const exported = new URL(result.content);
        expect(exported.hostname).toBe('[2001:db8::1]');
        expect(exported.port).toBe('30000');
        expect(exported.searchParams.get('mport')).toBe('30000-50000,55000');
        expect(decodeURIComponent(exported.username)).toBe('p@ss');
        expect(result.rejected).toBe(false);
        expect(result.headers['X-MiSub-Warnings']).toContain('ignored-hy2-hop-interval');
        expect(prepareUriSubscription(result.content, { target }).content).toBe(result.content);
    });

    it.each(['shadowrocket', 'generic'])('retains the native HY2 range representation for %s', target => {
        const uri = 'hy2://test@[2001:db8::1]:30000-50000?sni=test.example#HY2';
        expect(prepareUriSubscription(uri, { target }).content).toBe(uri);
    });

    it('does not claim NG can import protocols absent from its URI formatter registry', () => {
        const nodes = `${compatible}\nanytls://test@any.example:443#any\ntuic://${uuid}:test@tuic.example:443#tuic`;
        const result = prepareUriSubscription(nodes, { target: 'v2rayng' });
        expect(result.content).toBe(compatible);
        expect(result.headers).toMatchObject({ 'X-Node-Count': '1', 'X-MiSub-Unsupported-Count': '2' });
        expect(prepareUriSubscription(nodes, { target: 'v2rayn' }).headers['X-Node-Count']).toBe('3');
    });

    it.each(['v2rayn', 'v2rayng', 'shadowrocket', 'generic'])('never leaks the internal multi-peer carrier to %s', target => {
        const uri = convertClashProxyToUrl(multiPeer);
        const result = prepareUriSubscription(uri, { target });
        expect(result.rejected).toBe(true);
        expect(result.content).toBe('');
        expect(result.headers['X-MiSub-Warnings']).toContain('wireguard-multiple-peers');
        const output = yaml.load(generateProxiesOnly(uri)).proxies[0];
        expect(output.peers).toEqual(multiPeer.peers);
    });

    it('preserves TUIC v4 for Mihomo while distinguishing unsupported from unverified URI importers', () => {
        const uri = convertClashProxyToUrl({ type: 'tuic', name: 'v4', server: 'test.example', port: 443, token: 'p@ss:word' });
        expect(prepareUriSubscription(uri, { target: 'v2rayn' }).rejected).toBe(true);
        const shadowrocket = prepareUriSubscription(uri, { target: 'shadowrocket' });
        expect(shadowrocket.rejected).toBe(false);
        expect(shadowrocket.content).toBe(uri);
        expect(shadowrocket.headers['X-MiSub-Warnings']).toContain('tuic-v4-uri-unverified');
        expect(yaml.load(generateProxiesOnly(uri)).proxies[0].token).toBe('p@ss:word');
    });

    it('reports incompatible plugins and SOCKS TLS instead of exporting bare replacements', () => {
        const nodes = [
            { type: 'ss', name: 'SS', server: 'node.example', port: 443, cipher: 'aes-128-gcm', password: 'test', plugin: 'shadow-tls', 'plugin-opts': { host: 'cover.example', password: 'secret', version: 3 } },
            { type: 'socks5', name: 'SOCKS', server: 'node.example', port: 443, tls: true }
        ].map(convertClashProxyToUrl).join('\n');
        const result = prepareUriSubscription(nodes, { target: 'v2rayn' });
        expect(result.rejected).toBe(true);
        expect(result.headers['X-MiSub-Unsupported-Count']).toBe('2');
        const proxies = yaml.load(generateProxiesOnly(nodes)).proxies;
        expect(proxies[0].plugin).toBe('shadow-tls');
        expect(proxies[1]).toMatchObject({ type: 'socks5', tls: true });
    });

    it('applies the same capability boundary to ProcessorService exports', async () => {
        const result = await ProcessorService.renderOutput({
            targetFormat: 'base64', combinedNodeList: convertClashProxyToUrl(multiPeer),
            builtinOptions: { uriTarget: 'v2rayn' }, config: {}
        });
        expect(result.status).toBe(406);
        expect(result.content).toContain('Mihomo');
        expect(result.content).not.toContain('misub-wg=');
        expect(result.headers['X-Node-Count']).toBe('0');
    });

    it('checks cipher policy for Base64URL credentials and rejects malformed endpoints', () => {
        const userInfo = Buffer.from('rc4-md5:???').toString('base64url');
        expect(parseNodeList(`ss://${userInfo}@node.example:443#bad`)).toEqual([]);
        expect(parseNodeList('ss://aes-128-gcm:test@node.example:70000#bad')).toEqual([]);
    });
});
