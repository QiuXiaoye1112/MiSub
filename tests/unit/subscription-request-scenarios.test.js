import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import yaml from 'js-yaml';
import { generateCombinedNodeList } from '../../functions/services/subscription-service.js';
import { determineUriClient } from '../../functions/modules/subscription/user-agent-utils.js';

const { createAdapter } = vi.hoisted(() => ({ createAdapter: vi.fn() }));
vi.mock('../../functions/storage-adapter.js', () => ({
    StorageFactory: { createAdapter, getStorageType: async () => 'kv', resolveKV: () => null }
}));
import { handleMisubRequest } from '../../functions/modules/subscription/main-handler.js';

const makeNode = (name, extra = {}) => ({
    id: name, name, enabled: true, url: `trojan://sample@${name.toLowerCase()}.example:443#${name}`, ...extra
});
function setup({ subscriptions = [makeNode('US'), makeNode('JP')], profiles = [], settings = {} } = {}) {
    const config = { mytoken: 'test', profileToken: 'profiles', enableFlagEmoji: false, enableTrafficNode: false, ...settings };
    const store = new Map([['worker_settings_v1', config]]);
    const adapter = {
        store, get: vi.fn(async key => store.get(key)),
        put: vi.fn(async (key, value) => { store.set(key, value); return true; }),
        getAllSubscriptions: async () => subscriptions, getAllProfiles: async () => profiles,
        getSubscriptionsByIds: async ids => subscriptions.filter(item => ids.includes(item.id))
    };
    createAdapter.mockReturnValue(adapter);
    return { adapter, subscriptions, profiles, config };
}
async function request(query = '', userAgent = 'v2rayN', path = 'test') {
    const pending = [];
    const response = await handleMisubRequest({
        request: new Request(`https://misub.example/${path}${query}`, { headers: { 'User-Agent': userAgent } }),
        env: {}, waitUntil: promise => pending.push(promise)
    });
    await Promise.all(pending);
    const body = await response.text();
    const content = !response.ok ? body : response.headers.get('Content-Type')?.includes('yaml') || query.includes('list=true') ? yaml.load(body)
        : query.includes('target=nodes') ? body : Buffer.from(body, 'base64').toString();
    return { response, body, content };
}

describe('subscription request variants and lifecycle', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        for (const name of ['log', 'debug', 'warn']) vi.spyOn(console, name).mockImplementation(() => {});
        vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected network access'); }));
    });
    afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    it.each(['v2rayN', 'v2rayNG', 'Shadowrocket', 'FlClash'])('isolates include/exclude/rename variants for %s', async ua => {
        setup();
        const first = await request('?exclude=JP', ua);
        const hit = await request('?exclude=JP', ua);
        expect(hit.response.headers.get('X-Cache-Status')).toBe('HIT');
        const text = value => typeof value === 'string' ? value : JSON.stringify(value.proxies);
        expect(text(first.content)).toContain('us.example');
        expect(text(first.content)).not.toContain('jp.example');
        const other = await request('?exclude=US', ua);
        expect(text(other.content)).toContain('jp.example');
        expect(text(other.content)).not.toContain('us.example');
        expect(other.response.headers.get('X-Cache-Status')).toBe('MISS');
        const all = await request('', ua);
        expect(text(all.content)).toContain('us.example');
        expect(text(all.content)).toContain('jp.example');
        const included = await request('?include=US', ua);
        expect(text(included.content)).not.toContain('jp.example');
        const renamed = await request('?rename=US%40America', ua);
        expect(text(renamed.content)).toContain('America');
        expect(text((await request('', ua)).content)).not.toContain('America');
    });

    it('caches an intentionally empty result and never falls back to old nonempty nodes', async () => {
        setup();
        await request();
        expect((await request('?include=NO_MATCH')).content).toBe('');
        const hit = await request('?include=NO_MATCH');
        expect(hit.content).toBe('');
        expect(hit.response.headers.get('X-Node-Count')).toBe('0');
        expect(hit.response.headers.get('X-Cache-Status')).toBe('HIT');
    });

    it('invalidates cached results when a node is changed or disabled', async () => {
        const { subscriptions } = setup();
        await request();
        subscriptions[0].enabled = false;
        const updated = await request();
        expect(updated.content).not.toContain('us.example');
        expect(updated.response.headers.get('X-Cache-Status')).toBe('MISS');
        subscriptions[1].url = 'trojan://new-secret@changed.example:8443#JP';
        expect((await request()).content).toContain('changed.example:8443');
    });

    it('ignores legacy aggregate cache entries after the converter upgrade', async () => {
        const { adapter } = setup();
        adapter.store.set('node_cache_token_test', { nodes: 'trojan://old@old.example:443#old', nodeCount: 1, timestamp: Date.now() });
        const result = await request();
        expect(result.content).not.toContain('old.example');
        expect(result.content).toContain('us.example');
        expect(result.response.headers.get('X-Cache-Status')).toBe('MISS');
    });

    it.each([
        ['v2rayN', ''], ['v2rayNG', ''], ['Shadowrocket', ''], ['FlClash', ''],
        ['mihomo', '?list=true'], ['curl', '?target=nodes']
    ])('enforces profile expiry before cache reads for %s %s', async (ua, query) => {
        const { adapter } = setup({ profiles: [{ id: 'p', enabled: true, name: 'expired', expiresAt: '2000-01-01', manualNodes: ['US'] }] });
        adapter.store.set('node_cache_profile_p', { nodes: 'trojan://secret@real.example:443#real', nodeCount: 1, timestamp: Date.now() });
        const result = await request(query, ua, 'profiles/p');
        expect(result.response.status).toBe(200);
        expect(result.body).not.toContain('real.example');
        expect(JSON.stringify(result.content)).not.toContain('real.example');
        expect(JSON.stringify(result.content)).toContain('127.0.0.1');
        expect(result.response.headers.get('X-Node-Count')).toBe('1');
        expect(adapter.get.mock.calls.some(([key]) => key === 'node_cache_profile_p')).toBe(false);
        expect(fetch).not.toHaveBeenCalled();
    });

    it.each(['Shadowrocket', 'v2rayN', 'v2rayNG', 'FlClash'])('returns subscription usage headers for %s', async ua => {
        setup({ subscriptions: [makeNode('US', { userInfo: { upload: '10', download: 20, total: '1000', expire: 2000000000 } }),
            makeNode('JP', { userInfo: { upload: 3, download: '5', total: 2000, expire: 1900000000 } })] });
        for (let repeat = 0; repeat < 2; repeat++) {
            const result = await request('', ua);
            expect(result.response.headers.get('Subscription-Userinfo')).toBe('upload=13; download=25; total=3000; expire=2000000000');
            expect(result.response.headers.get('Profile-Update-Interval')).toBe('24');
        }
    });

    it('expires a profile at the exact expiry instant, including built-in template output', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
        setup({ profiles: [{ id: 'p', name: 'deadline', enabled: true, expiresAt: '2030-01-01T00:00:00Z',
            manualNodes: ['US'], transformConfigMode: 'custom', transformConfig: 'builtin:clash_misub_minimal' }] });
        const result = await request('', 'FlClash', 'profiles/p');
        expect(result.response.status).toBe(200);
        expect(result.content.proxies).toHaveLength(1);
        expect(result.content.proxies[0].server).toBe('127.0.0.1');
        expect(result.body).not.toContain('us.example');
        expect(fetch).not.toHaveBeenCalled();
    });

    it('preserves source certificate choice by default and honors both explicit overrides', async () => {
        setup({ subscriptions: [makeNode('US', { url: 'trojan://sample@us.example:443?allowInsecure=1#US' })] });
        expect((await request('', 'FlClash')).content.proxies[0]['skip-cert-verify']).toBe(true);
        expect((await request('?scv=false', 'FlClash')).content.proxies[0]['skip-cert-verify']).toBe(false);
        expect((await request('?scv=1', 'FlClash')).content.proxies[0]['skip-cert-verify']).toBe(true);
    });

    it('does not reintroduce removed emoji in the final YAML and emits a YAML array for list mode', async () => {
        setup({ settings: { enableFlagEmoji: true } });
        const result = await request('?emoji=false', 'FlClash');
        expect(result.content.proxies.map(node => node.name)).toEqual(['US', 'JP']);
        const list = await request('?emoji=false&list=true', 'FlClash');
        expect(yaml.load(list.body).map(node => node.name)).toEqual(['US', 'JP']);
        expect(list.body).not.toContain('proxy-groups');
    });

    it.each([
        ['v2rayN', 'socks5://user:password@socks.example:443?tls=1#TLS'],
        ['v2rayNG', 'anytls://password@anytls.example:443#AnyTLS']
    ])('returns precise counts and 406 for an entirely incompatible subscription (%s)', async (ua, incompatible) => {
        const { subscriptions } = setup({ subscriptions: [makeNode('unsupported', { url: incompatible })] });
        const rejected = await request('', ua);
        expect(rejected.response.status).toBe(406);
        expect(rejected.body).toContain('Mihomo');
        expect(rejected.response.headers.get('X-Node-Count')).toBe('0');
        expect(rejected.response.headers.get('X-MiSub-Unsupported-Count')).toBe('1');
        expect(rejected.body).not.toContain('password');
        subscriptions.push(makeNode('US'));
        for (let repeat = 0; repeat < 2; repeat++) {
            const mixed = await request('', ua);
            expect(mixed.response.status).toBe(200);
            expect(mixed.content).toContain('us.example');
            expect(mixed.content).not.toContain(incompatible);
            expect(mixed.response.headers.get('X-Node-Count')).toBe('1');
            expect(mixed.response.headers.get('X-MiSub-Unsupported-Count')).toBe('1');
        }
    });

    it.each([
        ['v2rayNG/2.3.15', '', 'v2rayng'], ['v2rayN/7.25.6', '', 'v2rayn'],
        ['Shadowrocket', 'target=v2ray', 'v2ray'], ['v2rayN', 'target=Shadowrocket', 'shadowrocket'],
        ['curl', 'v2rayng=1', 'v2rayng'], ['curl', '', 'generic']
    ])('retains client identity for %s %s', (ua, query, expected) => {
        expect(determineUriClient(ua, new URLSearchParams(query))).toBe(expected);
    });
});

describe('source fallback follows current transforms', () => {
    afterEach(() => vi.unstubAllGlobals());
    it('reapplies filters and prefixes to cached raw nodes after upstream failure', async () => {
        const { adapter } = setup();
        const sub = { id: 'source', enabled: true, name: 'Airport', url: 'https://source.example/sub', enableNodeCache: true, exclude: 'JP' };
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('trojan://sample@us.example:443#US\ntrojan://sample@jp.example:443#JP'))
            .mockResolvedValue(new Response('Denied', { status: 403 })));
        const combine = () => generateCombinedNodeList({ storage: adapter }, { enableFlagEmoji: false }, 'FlClash', [sub]);
        expect(await combine()).toContain('us.example');
        expect(adapter.store.get('node_cache_subscription_source').nodes).toHaveLength(2);
        sub.exclude = 'US';
        const fallback = await combine();
        expect(fallback).toContain('jp.example');
        expect(fallback).not.toContain('us.example');
        expect(decodeURIComponent(fallback)).toContain('Airport - JP');
        sub.include = 'NO_MATCH';
        expect(await combine()).toBe('');
        sub.url = 'https://different.example/sub';
        sub.include = '';
        expect(await combine()).toBe('');
    });
});
