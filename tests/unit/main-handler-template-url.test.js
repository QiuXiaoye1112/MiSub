import { describe, it, expect } from 'vitest';
import yaml from 'js-yaml';
import { buildManagedConfigUrl, extractProxySectionFromBuiltin, resolveTemplateSource, resolveTemplateUrl } from '../../functions/modules/subscription/main-handler.js';
describe('Main handler template url', () => {
    it('should preserve subscription url while removing cache flags', () => {
        const url = buildManagedConfigUrl('https://example.com/sub?token=abc&refresh=1&nocache=1');

        expect(url).toBe('https://example.com/sub?token=abc');
    });

    it('extracts only Clash proxy entries in list mode', () => {
        const content = [
            'proxies:',
            '  - { name: test, type: ss, server: example.invalid }',
            '',
            'proxy-groups:',
            '  - { name: Proxy, type: select, proxies: [test] }'
        ].join('\n');

        expect(yaml.load(extractProxySectionFromBuiltin(content, 'clash'))).toEqual([{ name: 'test', type: 'ss', server: 'example.invalid' }]);
        expect(extractProxySectionFromBuiltin(content, 'quanx')).toBe('');
    });

    it('should resolve template sources by mode', () => {
        expect(resolveTemplateUrl('builtin', 'https://example.com/a.yaml', 'https://example.com/fallback.yaml')).toBe('');
        expect(resolveTemplateUrl('global', '', 'https://example.com/fallback.yaml')).toBe('https://example.com/fallback.yaml');
        expect(resolveTemplateUrl('preset', 'https://example.com/preset.yaml', 'https://example.com/fallback.yaml')).toBe('https://example.com/preset.yaml');
        expect(resolveTemplateUrl('custom', 'https://example.com/custom.yaml', 'https://example.com/fallback.yaml')).toBe('https://example.com/custom.yaml');
        expect(resolveTemplateSource('builtin:clash_acl4ssr_full')).toEqual({ kind: 'builtin', value: 'clash_acl4ssr_full' });
    });
});
