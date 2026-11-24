import { describe, expect, it } from 'vitest';
import yaml from 'js-yaml';
import { generateBuiltinClashConfig } from '../../functions/modules/subscription/builtin-clash-generator.js';

const NODE_LIST = [
    'trojan://test@hk.example.invalid:443?sni=hk.example.invalid#香港入口-HK-01',
    'trojan://test@us.example.invalid:443?sni=us.example.invalid#美国落地-US-01',
    'ss://YWVzLTI1Ni1nY206cGFzcw@sg.example.invalid:8388#狮城-SG-01'
].join('\n');

describe('内置分流保留基础策略，不启用旧 Relay 等级', () => {
    it.each([
        ['Clash', false],
        ['Mihomo/Meta', true]
    ])('%s 忽略旧 Relay 等级，并绑定真实节点和规则', (_client, isMeta) => {
        const defaults = generateBuiltinClashConfig(NODE_LIST, { isMeta });
        const retained = generateBuiltinClashConfig(NODE_LIST, { isMeta, ruleLevel: 'relay' });
        expect(retained).toBe(defaults);

        const parsed = yaml.load(retained);
        expect(parsed.proxies).toHaveLength(3);
        expect(parsed.proxies.every(proxy => !Object.hasOwn(proxy, 'dialer-proxy'))).toBe(true);
        expect(parsed['proxy-groups']).toEqual([
            {
                name: '节点选择',
                type: 'select',
                proxies: parsed.proxies.map(proxy => proxy.name)
            }
        ]);
        expect(parsed['rule-providers']).toBeUndefined();
        expect(parsed.rules.at(-1)).toBe('MATCH,节点选择');
    });
});
