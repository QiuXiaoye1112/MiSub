import { describe, it, expect } from 'vitest';
import { BUILTIN_TEMPLATE_REGISTRY, getBuiltinTemplate } from '../../functions/modules/subscription/builtin-template-registry.js';
import { parseIniTemplate } from '../../functions/modules/subscription/template-parsers/ini-template-parser.js';
import { applySmartModelOptimizations } from '../../functions/modules/subscription/template-processor.js';
import { TRANSFORM_ASSETS } from '../../src/constants/transform-assets.js';

const defaultId = 'clash_misub_minimal';

const sampleProxies = [
    { name: '香港 01', type: 'ss', server: 'hk.example.com', port: 443, cipher: 'aes-128-gcm', password: 'x' },
    { name: '日本 01', type: 'ss', server: 'jp.example.com', port: 443, cipher: 'aes-128-gcm', password: 'x' },
    { name: '美国 01', type: 'ss', server: 'us.example.com', port: 443, cipher: 'aes-128-gcm', password: 'x' },
    { name: '新加坡 01', type: 'ss', server: 'sg.example.com', port: 443, cipher: 'aes-128-gcm', password: 'x' }
];

function getDefaultModel(ruleLevel) {
    const template = getBuiltinTemplate(defaultId);
    expect(template).toMatchObject({ id: defaultId, target: 'clash', format: 'ini' });

    const model = parseIniTemplate(template.content, { proxies: sampleProxies, ruleLevel });
    return applySmartModelOptimizations(model);
}

describe('Builtin template rule audit', () => {
    it('keeps the frontend presets and backend registry in sync with a single minimal default', () => {
        const assets = TRANSFORM_ASSETS.configs.filter(asset => asset.sourceType === 'builtin-preset');
        expect(assets.map(asset => asset.url).sort()).toEqual(
            Object.keys(BUILTIN_TEMPLATE_REGISTRY).map(id => `builtin:${id}`).sort()
        );
        expect(assets.filter(asset => asset.is_default).map(asset => asset.url)).toEqual([
            `builtin:${defaultId}`
        ]);
    });

    it('includes all imported nodes in the minimal selector at the base rule level', () => {
        const { groups } = getDefaultModel('base');
        expect(groups).toHaveLength(1);
        expect(groups[0]).toMatchObject({
            name: '节点选择', type: 'select', members: sampleProxies.map(proxy => proxy.name)
        });
    });

    it('creates populated, proxy-only regional auto groups at the standard rule level', () => {
        const { groups } = getDefaultModel('std');
        const autoGroups = groups.filter(group => group.type === 'url-test');
        expect(autoGroups).toHaveLength(sampleProxies.length);

        const members = autoGroups.flatMap(group => group.members);
        expect(members.sort()).toEqual(sampleProxies.map(proxy => proxy.name).sort());
        expect(autoGroups.find(group => group.name === '🇺🇸 美国节点')?.members).toEqual(['美国 01']);
    });

    it.each(['base', 'std'])('uses only existing policy names and ends with a fallback at level %s', ruleLevel => {
        const { groups, rules } = getDefaultModel(ruleLevel);
        const knownPolicies = new Set(['DIRECT', 'REJECT', ...groups.map(group => group.name)]);
        for (const rule of rules) {
            expect(knownPolicies.has(rule.policy), `missing policy: ${rule.policy}`).toBe(true);
        }

        expect(rules).toContainEqual(expect.objectContaining({ type: 'geoip', value: 'CN', policy: 'DIRECT' }));
        expect(rules.at(-1)).toMatchObject({ type: 'final', policy: '节点选择' });
    });
});
