import { afterEach, describe, expect, it, vi } from 'vitest';

import { extractValidNodes, parseNodeList } from '../../functions/modules/utils/node-parser.js';
import { determineTargetFormat } from '../../functions/modules/subscription/user-agent-utils.js';
import { buildSubscriptionNodeCacheKey, generateCombinedNodeList } from '../../functions/services/subscription-service.js';
import { isRemoteSubscriptionEntry } from '../../src/shared/source-entry.js';
import { isManualNodeEntry } from '../../src/composables/manual-nodes/filters.js';

const httpsNode = 'https://test:sample@proxy.example:443#TLS';
const namedHttpNode = 'http://proxy.example:80#Plain';
const source = { id: 'sub-a', enabled: true, url: 'https://provider.example/paths/sub#source', enableNodeCache: true };
const config = { enableAccessLog: false, enableFlagEmoji: false };
const combine = (items, storage) => generateCombinedNodeList(
    { storage }, config, 'FlClash', items, '', { enableSubscriptions: false }, false
);

describe('subscription intake and dispatch compatibility', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('accepts current and legacy Clash YAML arrays', () => {
        const items = '\n  - {name: demo, type: ss, server: proxy.example, port: 443, cipher: aes-128-gcm, password: sample}';
        const modern = extractValidNodes('proxies:' + items);
        expect(modern).toHaveLength(1);
        expect(extractValidNodes('Proxy:' + items)).toEqual(modern);
        expect(extractValidNodes('"Proxy":' + items)).toEqual(modern);
    });

    it('retains HTTP(S) node URIs without treating ordinary web links as proxy nodes', () => {
        const unrelated = ['https://example.org/docs#intro', 'https://test:sample@example.org/resource', 'http://example.org:8080'];
        const nodes = parseNodeList([httpsNode, namedHttpNode, ...unrelated].join('\n'));
        expect(nodes.map(node => node.url)).toEqual([httpsNode, namedHttpNode]);
    });

    it.each([
        ['target=CLASH', 'clash'],
        ['target=NODES', 'nodes'],
        ['target=V2Ray', 'base64'],
        ['target=TROJAN', 'base64'],
        ['v2ray=1', 'base64'],
        ['target=Surge&ver=5', 'unsupported'],
        ['target=Shadowrocket', 'base64'],
        ['?singbox=1', 'unsupported'],
    ])('canonicalizes the explicit target %s', (query, expected) => {
        expect(determineTargetFormat('Shadowrocket/2.2', new URLSearchParams(query))).toBe(expected);
    });

    it('separates explicitly added manual HTTP(S) nodes from remote sources and never fetches them', async () => {
        const node = { id: 'a-manual-node', isManualNode: true, url: httpsNode };
        const oldManual = { id: 'node_801889a2-15f7-45cd-bc37-7fc48e1aa719', url: namedHttpNode };
        expect(isManualNodeEntry(node)).toBe(true);
        expect(isManualNodeEntry(oldManual)).toBe(true);
        expect(isRemoteSubscriptionEntry({ ...oldManual, isManualNode: false })).toBe(true);
        expect(isManualNodeEntry(source)).toBe(false);
        const fetch = vi.fn();
        vi.stubGlobal('fetch', fetch);
        expect((await combine([node, oldManual])).trim().split('\n')).toEqual([httpsNode, namedHttpNode]);
        expect(fetch).not.toHaveBeenCalled();
    });

    it('retains Snell, Naive, WireGuard and HTTP(S) nodes in the protective cache and on fallback', async () => {
        const nodeLinks = [
            'snell://sample@proxy.example:443?version=4#Snell',
            'naive+https://test:sample@proxy.example:443#Naive',
            'wireguard://sample@proxy.example:51820#WG',
            httpsNode,
            namedHttpNode,
        ];
        const map = new Map();
        const storage = { get: vi.fn(async k => map.get(k)), put: vi.fn(async (k, v) => map.set(k, v)) };
        const fetch = vi.fn()
            .mockResolvedValueOnce(new Response(nodeLinks.join('\n')))
            .mockResolvedValueOnce(new Response('Unavailable', { status: 403 }));
        vi.stubGlobal('fetch', fetch);
        expect((await combine([source], storage)).trim().split('\n')).toEqual(nodeLinks);
        expect(map.get(buildSubscriptionNodeCacheKey(source)).nodes).toEqual(nodeLinks);
        expect((await combine([source], storage)).trim().split('\n')).toEqual(nodeLinks);
        expect(fetch).toHaveBeenCalledTimes(2);
    });
});
