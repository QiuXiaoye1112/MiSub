import { describe, it, expect } from 'vitest';
import yaml from 'js-yaml';
import { parseIniTemplate } from '../../functions/modules/subscription/template-parsers/ini-template-parser.js';
import { renderClashFromIniTemplate } from '../../functions/modules/subscription/template-pipeline.js';
import { getBuiltinTemplate } from '../../functions/modules/subscription/builtin-template-registry.js';


describe('Template pipeline', () => {
    it('should parse limited ini template into unified model', () => {
        const model = parseIniTemplate(`
[Proxy Group]
节点选择 = select, HK-01, JP-01, DIRECT
自动选择 = url-test, HK-01, JP-01, url=http://www.gstatic.com/generate_204, interval=300

[Rule]
DOMAIN-SUFFIX,google.com,节点选择
GEOIP,CN,DIRECT
MATCH,节点选择
        `, {
            fileName: 'Demo',
            targetFormat: 'clash'
        });

        expect(model.groups).toHaveLength(2);
        expect(model.rules).toHaveLength(3);
        expect(model.groups[0].name).toBe('节点选择');
        expect(model.rules[2].type).toBe('match');
    });

    it('should render clash yaml from limited ini template', () => {
        const rendered = renderClashFromIniTemplate(`
[Proxy Group]
节点选择 = select, HK-01, JP-01, DIRECT

[Rule]
DOMAIN-SUFFIX,google.com,节点选择
MATCH,节点选择
        `, {
            proxies: [
                { name: 'HK-01', type: 'trojan', server: '1.1.1.1', port: 443, password: 'pass' },
                { name: 'JP-01', type: 'trojan', server: '2.2.2.2', port: 443, password: 'pass' }
            ],
            managedConfigUrl: 'https://example.com/sub'
        });

        const parsed = yaml.load(rendered);
        expect(parsed['proxy-groups'][0].name).toBe('节点选择');
        expect(parsed.rules).toContain('MATCH,节点选择');
        expect(parsed.profile['subscription-url']).toBe('https://example.com/sub');
    });

    it('should exclude DIRECT from auto-select groups when rendering templates', () => {
        const rendered = renderClashFromIniTemplate(`
[Proxy Group]
节点选择 = select, 自动选择, DIRECT
自动选择 = url-test, HK-01, JP-01, DIRECT

[Rule]
MATCH,节点选择
        `, {
            proxies: [
                { name: 'HK-01', type: 'trojan', server: '1.1.1.1', port: 443, password: 'pass' },
                { name: 'JP-01', type: 'trojan', server: '2.2.2.2', port: 443, password: 'pass' }
            ]
        });

        const parsed = yaml.load(rendered);
        const autoSelectGroup = parsed['proxy-groups'].find(group => group.name === '自动选择');
        expect(autoSelectGroup.proxies).toEqual(['HK-01', 'JP-01']);
        expect(autoSelectGroup.proxies).not.toContain('DIRECT');
    });

    it('should keep Clash template relay-like groups as plain select without dialer-proxy', () => {
        const rendered = renderClashFromIniTemplate(`
[Proxy Group]
🔗 链式代理 = select, 入口节点, HK-01, DIRECT
入口节点 = select, HK-01, DIRECT

[Rule]
MATCH,🔗 链式代理
        `, {
            proxies: [
                { name: 'HK-01', type: 'trojan', server: '1.1.1.1', port: 443, password: 'pass' }
            ]
        });

        const parsed = yaml.load(rendered);
        const relayLikeGroup = parsed['proxy-groups'].find(group => group.name === '🔗 链式代理');
        expect(relayLikeGroup.type).toBe('select');
        expect(relayLikeGroup.proxies).toEqual(['入口节点', 'HK-01', 'DIRECT']);
        expect(relayLikeGroup['dialer-proxy']).toBeUndefined();
    });

    it('should merge duplicate proxy groups with the same name before rendering', () => {
        const rendered = renderClashFromIniTemplate(`
[Proxy Group]
节点选择 = select, HK-01
节点选择 = select, JP-01, DIRECT
自动选择 = url-test, HK-01, JP-01

[Rule]
MATCH,节点选择
        `, {
            proxies: [
                { name: 'HK-01', type: 'trojan', server: '1.1.1.1', port: 443, password: 'pass' },
                { name: 'JP-01', type: 'trojan', server: '2.2.2.2', port: 443, password: 'pass' }
            ]
        });

        const parsed = yaml.load(rendered);
        const selectGroups = parsed['proxy-groups'].filter(group => group.name === '节点选择');
        expect(selectGroups).toHaveLength(1);
        expect(selectGroups[0].proxies).toContain('HK-01');
        expect(selectGroups[0].proxies).toContain('JP-01');
        expect(selectGroups[0].proxies).toContain('DIRECT');
    });

    it('should parse the shipped minimal builtin [custom] template', () => {
        const builtinTemplate = getBuiltinTemplate('clash_misub_minimal');
        const model = parseIniTemplate(builtinTemplate.content, {
            fileName: 'MiSub Minimal',
            targetFormat: 'clash'
        });

        expect(model.groups).toEqual([
            expect.objectContaining({ name: '节点选择', type: 'select', filters: ['.*'] })
        ]);
        expect(model.rules).toContainEqual(expect.objectContaining({ type: 'rule-set', policy: '节点选择' }));
        expect(model.rules.at(-1)).toMatchObject({ type: 'final', policy: '节点选择' });
    });

    it('should convert the shipped preset rules into usable Clash YAML providers', () => {
        const builtinTemplate = getBuiltinTemplate('clash_misub_minimal');
        const rendered = renderClashFromIniTemplate(builtinTemplate.content, {
            nodeList: [
                'trojan://password@1.2.3.4:443#HK-01',
                'trojan://password@1.2.3.5:443#JP-01',
                'trojan://password@1.2.3.6:443#US-01'
            ].join('\n'),
            targetFormat: 'clash'
        });

        const parsed = yaml.load(rendered);
        const providers = parsed['rule-providers'] || {};
        const providerUrls = Object.values(providers).map(provider => provider.url);

        expect(providerUrls.map(url => new URL(url).pathname.split('/').at(-1)).sort()).toEqual([
            'ChinaDomain.yaml', 'ProxyMedia.yaml', 'Telegram.yaml'
        ]);
        const providerRules = parsed.rules.filter(rule => rule.startsWith('RULE-SET,'));
        expect(providerRules.map(rule => rule.split(',')[1]).sort()).toEqual(Object.keys(providers).sort());
        expect(parsed.proxies).toHaveLength(3);
        expect(parsed['proxy-groups'].find(group => group.name === '节点选择')?.proxies).toEqual(
            parsed.proxies.map(proxy => proxy.name)
        );
        expect(parsed.rules.at(-1)).toBe('MATCH,节点选择');
    });

    it('should map ACL4SSR root Clash list rules to existing provider ruleset urls', () => {
        const rendered = renderClashFromIniTemplate(`
[custom]
ruleset=📲 电报消息,https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/Telegram.list
ruleset=🚀 节点选择,https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/ProxyGFWlist.list
ruleset=🐟 漏网之鱼,[]FINAL
custom_proxy_group=🚀 节点选择\`select\`[]DIRECT\`.*
`, {
            nodeList: 'trojan://password@1.2.3.4:443#HK-01',
            targetFormat: 'clash'
        });

        const parsed = yaml.load(rendered);
        const providerUrls = Object.values(parsed['rule-providers'] || {}).map(provider => provider.url);

        expect(providerUrls).toContain('https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/Providers/Ruleset/Telegram.yaml');
        expect(providerUrls).toContain('https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/Providers/ProxyGFWlist.yaml');
    });
});
