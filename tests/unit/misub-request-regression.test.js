import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createAdapter = vi.fn();
const getStorageType = vi.fn();

vi.mock('../../functions/storage-adapter.js', () => ({
    StorageFactory: {
        createAdapter: (...args) => createAdapter(...args),
        getStorageType: (...args) => getStorageType(...args),
        resolveKV: () => null
    }
}));

function createStorageAdapter({ settings = {}, subscriptions = [], profiles = [] } = {}) {
    const store = new Map([
        ['worker_settings_v1', settings],
        ['misub_subscriptions_v1', subscriptions],
        ['misub_profiles_v1', profiles]
    ]);

    return {
        store,
        get: vi.fn(async (key) => store.has(key) ? store.get(key) : null),
        put: vi.fn(async (key, value) => {
            store.set(key, value);
            return true;
        }),
        getAllSubscriptions: vi.fn(async () => subscriptions),
        getAllProfiles: vi.fn(async () => profiles),
        getSubscriptionsByIds: vi.fn(async (ids) => subscriptions.filter(item => ids.includes(item.id)))
    };
}

describe('handleMisubRequest regression coverage', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        getStorageType.mockResolvedValue('kv');
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it.each(['Shadowrocket', 'v2rayN', 'v2rayNG'])('exports compatible raw subscription for %s', async userAgent => {
        const key = Buffer.alloc(32, 255).toString('base64');
        const ss = 'ss://2022-blake3-aes-256-gcm:' + key + ':' + key + '@node.example:443#ss';
        const http = 'http://manual.example:8080#http';
        const source = 'https://airport.example/sub';
        const upstreamNode = 'trojan://password@airport-node.example:443';
        const subscriptions = [
            { id: 'ss', name: 'ss', enabled: true, url: ss },
            { id: 'http', name: 'http', enabled: true, url: http, isManualNode: true },
            { id: 'source', name: 'airport', enabled: true, url: source },
            { id: 'snell', name: 'snell', enabled: true, url: 'snell://password@retired.example:443#snell' }
        ];
        createAdapter.mockReturnValue(createStorageAdapter({
            settings: { mytoken: 'stable-token', enableTrafficNode: false }, subscriptions
        }));
        const fetchNode = vi.fn(async () => new Response(
            upstreamNode + '#upstream\nhttps://user:password@upstream-proxy.example:443#https-proxy'
        ));
        vi.stubGlobal('fetch', fetchNode);
        const { handleMisubRequest } = await import('../../functions/modules/subscription/main-handler.js');
        const response = await handleMisubRequest({
            request: new Request('https://misub.example/stable-token?refresh=1', {
                headers: { 'User-Agent': userAgent }
            }),
            env: {}, waitUntil: vi.fn()
        });
        expect(response.status).toBe(200);
        const nodes = Buffer.from(await response.text(), 'base64').toString();
        expect(nodes).toContain('ss://2022-blake3-aes-256-gcm:' + encodeURIComponent(key + ':' + key) + '@node.example:443');
        expect(nodes).toContain(upstreamNode + '#');
        expect(nodes).not.toMatch(/^https?:\/\//m);
        expect(response.headers.get('X-Node-Count')).toBe('2');
        expect(nodes).not.toContain('snell://');
        expect(fetchNode).toHaveBeenCalledTimes(1);
        expect(fetchNode.mock.calls[0][0].url).toBe(source);
    });

    it.each([
        ['Shadowrocket', '', false],
        ['v2rayN', '', false],
        ['v2rayNG', '', false],
        ['FlClash', '', true],
        ['curl', '?target=nodes', false]
    ])('filters retired protocols from an existing cache (%s %s)', async (userAgent, params, isClash) => {
        const uuid = '00000000-0000-4000-8000-000000000001';
        const wgKey = encodeURIComponent(Buffer.alloc(32, 42).toString('base64'));
        const retained = [
            `ss://2022-blake3-aes-256-gcm:${Buffer.alloc(32, 255).toString('base64')}@ss.example:443#ss2022`,
            'hy2://password@hy2.example:443#hy2',
            'anytls://password@anytls.example:443#anytls',
            'ss://YWVzLTEyOC1nY206cGFzcw@classic-ss.example:443#ss',
            `tuic://${uuid}:password@tuic.example:443?sni=tuic.example#tuic`,
            `wireguard://${wgKey}@wg.example:51820?publickey=${wgKey}&address=172.16.0.2%2F32#wg`,
            'socks5://user:password@socks.example:1080#socks'
        ];
        const retired = [
            'http://user:password@http.example:8080#http',
            'https://user:password@https.example:443#https',
            'ssr://retired',
            'hysteria://password@legacy.example:443#hy1',
            'snell://password@legacy.example:443#snell',
            'naive+https://user:password@legacy.example:443#naive'
        ];
        const adapter = createStorageAdapter({
            settings: { mytoken: 'stable-token', enableFlagEmoji: false },
            subscriptions: [...retained, ...retired].map((url, index) => ({
                id: String(index), enabled: true, isManualNode: true, url
            }))
        });
        createAdapter.mockReturnValue(adapter);
        const { handleMisubRequest } = await import('../../functions/modules/subscription/main-handler.js');
        await handleMisubRequest({
            request: new Request('https://misub.example/stable-token' + (params || '?') + '&refresh=1', { headers: { 'User-Agent': userAgent } }),
            env: {}, waitUntil: vi.fn()
        });
        const response = await handleMisubRequest({
            request: new Request('https://misub.example/stable-token' + params, { headers: { 'User-Agent': userAgent } }),
            env: {}, waitUntil: vi.fn()
        });

        expect(response.status).toBe(200);
        expect(response.headers.get('X-Cache-Status')).toBe('HIT');
        const body = await response.text();
        if (isClash) {
            const yaml = (await import('js-yaml')).default;
            const proxies = yaml.load(body).proxies;
            expect(proxies.map(proxy => proxy.type)).toEqual(['ss', 'hysteria2', 'anytls', 'ss', 'tuic', 'wireguard', 'socks5']);
        } else {
            const exported = params ? body : Buffer.from(body, 'base64').toString();
            const expectedProtocols = userAgent === 'v2rayNG'
                ? ['ss', 'hy2', 'ss', 'wireguard', 'socks5']
                : ['ss', 'hy2', 'anytls', 'ss', 'tuic', 'wireguard', 'socks5'];
            expect(exported.split('\n').filter(Boolean).map(node => node.split('://')[0])).toEqual(expectedProtocols);
            expect(exported).toContain('2022-blake3-aes-256-gcm:');
        }
        if (!params) expect(response.headers.get('X-Node-Count')).toBe(String(userAgent === 'v2rayNG' ? retained.length - 2 : retained.length));
        expect(adapter.store.get('node_cache_token_stable-token').nodeCount).toBe(retained.length + retired.length);
    });

    it('keeps the three live protocol families in FlClash YAML', async () => {
        const id = '00000000-0000-4000-8000-000000000001';
        const key = Buffer.alloc(32, 255).toString('base64');
        const vmess = Buffer.from(JSON.stringify({
            v: '2', ps: 'vmess', add: 'vmess.example', port: 443, id, aid: 0,
            net: 'ws', path: '/test', tls: 'tls'
        })).toString('base64');
        const subscriptions = [
            { id: 'ss', name: 'ss', enabled: true, url: 'ss://2022-blake3-aes-256-gcm:' + key + ':' + key + '@ss.example:443#ss' },
            { id: 'vless', name: 'vless', enabled: true, url: 'vless://' + id + '@vless.example:443?type=tcp&security=reality#vless' },
            { id: 'vmess', name: 'vmess', enabled: true, url: 'vmess://' + vmess }
        ];
        createAdapter.mockReturnValue(createStorageAdapter({
            settings: { mytoken: 'stable-token', enableTrafficNode: false }, subscriptions
        }));
        const { handleMisubRequest } = await import('../../functions/modules/subscription/main-handler.js');
        const response = await handleMisubRequest({
            request: new Request('https://misub.example/stable-token?refresh=1', {
                headers: { 'User-Agent': 'FlClash' }
            }),
            env: {}, waitUntil: vi.fn()
        });
        const yaml = (await import('js-yaml')).default;
        expect(response.status).toBe(200);
        expect(response.headers.get('Content-Type')).toContain('yaml');
        const nodes = yaml.load(await response.text()).proxies;
        expect(nodes.map(node => node.type).sort()).toEqual(['ss', 'vless', 'vmess']);
        expect(nodes.find(node => node.type === 'ss').password).toBe(key + ':' + key);
    });

    it.each([
        ['sing-box', ''], ['Surge/5.0', ''], ['Loon', ''],
        ['Quantumult X', ''], ['Egern/1.0', ''], ['Clash', '&target=singbox'],
        ['Clash', '&target=surge'], ['curl', '&quanx=1']
    ])('rejects retired subscription destinations (%s %s) without fetching sources', async (ua, params) => {
        createAdapter.mockReturnValue(createStorageAdapter({
            settings: { mytoken: 'stable-token' },
            subscriptions: [{ id: 'remote', name: 'Remote', enabled: true, url: 'https://airport.example/sub' }]
        }));
        const fetchSource = vi.fn();
        vi.stubGlobal('fetch', fetchSource);
        const { handleMisubRequest } = await import('../../functions/modules/subscription/main-handler.js');
        const response = await handleMisubRequest({
            request: new Request('https://misub.example/stable-token?refresh=1' + params, { headers: { 'User-Agent': ua } }),
            env: {}, waitUntil: vi.fn()
        });
        expect(response.status).toBe(406);
        expect(fetchSource).not.toHaveBeenCalled();
    });

    it('uses the real storage adapter for per-subscription protective node cache', async () => {
        const subscriptions = [{
            id: 'sub-a',
            name: '机场A',
            url: 'https://airport.example/sub',
            enabled: true,
            enableNodeCache: true,
            userInfo: { total: 1073741824, upload: 0, download: 0 }
        }];
        const adapter = createStorageAdapter({
            settings: { mytoken: 'stable-token', enableFlagEmoji: false, enableTrafficNode: true },
            subscriptions
        });
        createAdapter.mockReturnValue(adapter);
        vi.stubGlobal('fetch', vi.fn(async () => new Response('trojan://pass@example.com:443#HK', { status: 200 })));

        const { handleMisubRequest } = await import('../../functions/modules/subscription/main-handler.js');
        const response = await handleMisubRequest({
            request: new Request('https://misub.example/stable-token?target=nodes&refresh=1', {
                headers: { 'User-Agent': 'ClashMeta' }
            }),
            env: {},
            waitUntil: vi.fn()
        });
        const text = await response.text();

        expect(response.status).toBe(200);
        expect(text).toContain('trojan://pass@example.com:443#');
        expect(text).not.toContain('127.0.0.1:443');
        expect(text).not.toContain(encodeURIComponent('流量剩余'));
        expect(adapter.put).toHaveBeenCalledWith(
            'node_cache_subscription_sub-a',
            expect.objectContaining({
                nodes: ['trojan://pass@example.com:443#HK'],
                nodeCount: 1
            })
        );
    });

    it('uses built-in rendering despite old external settings and keeps the explicit raw node endpoint', async () => {
        const subscriptions = [{
            id: 'sub-a',
            name: '机场A',
            url: 'https://airport.example/sub',
            enabled: true
        }];
        const adapter = createStorageAdapter({
            settings: {
                mytoken: 'stable-token',
                enableFlagEmoji: false,
                enableTrafficNode: false,
                subconverter: { engineMode: 'external', defaultBackend: 'https://sub.example/sub?' }
            },
            subscriptions
        });
        createAdapter.mockReturnValue(adapter);
        vi.stubGlobal('fetch', vi.fn(async () => new Response('trojan://pass@example.com:443#HK', { status: 200 })));

        const { handleMisubRequest } = await import('../../functions/modules/subscription/main-handler.js');
        const initialResponse = await handleMisubRequest({
            request: new Request('https://misub.example/stable-token?target=clash&refresh=1', {
                headers: { 'User-Agent': 'ClashMeta' }
            }),
            env: {},
            waitUntil: vi.fn()
        });
        expect(initialResponse.status).toBe(200);
        expect(initialResponse.headers.get('Location')).toBeNull();
        expect(initialResponse.headers.get('X-MiSub-Mode')).toBe('builtin-clash');

        const dataSourceResponse = await handleMisubRequest({
            request: new Request('https://misub.example/stable-token?target=nodes', { headers: { 'User-Agent': 'curl' } }),
            env: {},
            waitUntil: vi.fn()
        });
        const dataSourceText = await dataSourceResponse.text();

        expect(dataSourceResponse.status).toBe(200);
        expect(dataSourceResponse.headers.get('X-MiSub-Mode')).toBe('node-export-plain');
        expect(dataSourceText).toContain('trojan://pass@example.com:443#');
        expect(dataSourceText).not.toMatch(/^[A-Za-z0-9+/=]+$/);
    });
});
