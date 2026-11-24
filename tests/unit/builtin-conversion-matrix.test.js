import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { ProcessorService } from '../../functions/services/processor-service.js';
import {
    resolveBuiltinEngineFlags,
    resolveTemplateSource
} from '../../functions/modules/subscription/main-handler.js';

const NODE_LIST = 'trojan://pass@1.1.1.1:443#HK-01';

const storageAdapter = {
    get: vi.fn().mockResolvedValue(null),
    put: vi.fn()
};

describe('Builtin conversion matrix characterization', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(`
[Proxy Group]
MyGroup = select, HK-01, DIRECT

[Rule]
MATCH,MyGroup
`, { status: 200 })));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.clearAllMocks();
    });

    it('documents builtin versus remote template source handling', () => {
        const builtinSource = resolveTemplateSource('builtin:clash_acl4ssr_full');
        expect(builtinSource).toEqual({ kind: 'builtin', value: 'clash_acl4ssr_full' });

        const remoteSource = resolveTemplateSource('https://example.com/template.ini?token=***');
        expect(remoteSource).toEqual({ kind: 'remote', value: 'https://example.com/template.ini?token=***' });

        expect(resolveTemplateSource('')).toEqual({ kind: 'none', value: '' });
    });

    it('applies the configured builtin engine flags', () => {
        expect(resolveBuiltinEngineFlags({ builtinSkipCertVerify: true, builtinEnableUdp: true })).toEqual({
            shouldSkipCertificateVerify: true,
            shouldEnableUdp: true
        });
    });

    it('renders builtin ini templates through the model pipeline for Clash', async () => {
        const result = await ProcessorService.renderOutput({
            targetFormat: 'clash',
            combinedNodeList: NODE_LIST,
            subName: 'Matrix Test',
            config: { UpdateInterval: 86400 },
            builtinOptions: { ruleLevel: 'std', enableUdp: true, skipCertVerify: false },
            templateSource: { kind: 'builtin', value: 'clash_misub_minimal' },
            managedConfigUrl: 'https://example.com/sub?target=clash&builtin=1',
            storageAdapter
        });

        expect(result.contentType).toBe('application/x-yaml; charset=utf-8');
        expect(result.content).toContain('proxy-groups:');
        expect(fetch).not.toHaveBeenCalled();
    });

    it('falls back to base64 node output when no builtin renderer supports the requested target', async () => {
        const result = await ProcessorService.renderOutput({
            targetFormat: 'unsupported-target',
            combinedNodeList: NODE_LIST,
            subName: 'Unsupported Matrix Test',
            config: {},
            builtinOptions: {},
            templateSource: { kind: 'none', value: '' },
            managedConfigUrl: '',
            storageAdapter
        });

        expect(result.contentType).toBe('text/plain; charset=utf-8');
        expect(result.content).toBe(Buffer.from(NODE_LIST, 'utf8').toString('base64'));
    });
});
