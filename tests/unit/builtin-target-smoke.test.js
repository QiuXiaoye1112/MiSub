import { describe, expect, it } from 'vitest';
import yaml from 'js-yaml';
import { transformBuiltinSubscription } from '../../functions/modules/subscription/transformer-factory.js';

const NODE_LIST = [
    'trojan://password@1.2.3.4:443?sni=example.com#HK-01',
    'ss://YWVzLTEyOC1nY206cGFzc3dvcmQ=@1.2.3.5:8388#JP-01'
].join('\n');

describe('Builtin target smoke output', () => {
    it('renders parseable Clash YAML with core sections', () => {
        const rendered = transformBuiltinSubscription(NODE_LIST, 'clash', {
            fileName: 'Smoke Clash',
            ruleLevel: 'std',
            managedConfigUrl: 'https://example.com/sub?target=clash&builtin=1'
        });
        const parsed = yaml.load(rendered);

        expect(Array.isArray(parsed.proxies)).toBe(true);
        expect(parsed.proxies.length).toBeGreaterThan(0);
        expect(Array.isArray(parsed['proxy-groups'])).toBe(true);
        expect(parsed['proxy-groups'].length).toBeGreaterThan(0);
        expect(Array.isArray(parsed.rules)).toBe(true);
        expect(parsed.rules.length).toBeGreaterThan(0);
    });

    it.each(['surge&ver=4', 'loon', 'quanx', 'singbox', 'sing-box', 'egern'])(
        'does not provide a dedicated exporter for %s', target => {
            expect(transformBuiltinSubscription(NODE_LIST, target)).toBeNull();
        }
    );

    it('honors addFlagEmoji=false in builtin Clash', () => {
        const node = 'ss://YWVzLTEyOC1nY206cGFzc3dvcmQ=@1.2.3.4:443#HKNode';
        const rendered = transformBuiltinSubscription(node, 'clash', {
            fileName: 'Emoji Clash',
            ruleLevel: 'std',
            addFlagEmoji: false
        });

        expect(rendered).toContain('HKNode');
        expect(rendered).not.toContain('🌍 HKNode');
        expect(rendered).not.toContain('🇭🇰 HKNode');
    });
});
