import { describe, expect, it, vi } from 'vitest';

vi.mock('../../functions/modules/auth-middleware.js', async (importOriginal) => ({
    ...await importOriginal(),
    authMiddleware: vi.fn(async () => true)
}));
import { handleApiRequest } from '../../functions/modules/api-router.js';

describe('retired client directory', () => {
    it.each([
        ['GET', '/api/clients'],
        ['POST', '/api/clients/init'],
        ['DELETE', '/api/clients?id=sample']
    ])('no longer handles %s %s or accesses old storage', async (method, path) => {
        const kv = { get: vi.fn(), put: vi.fn(), delete: vi.fn() };
        const response = await handleApiRequest(new Request('https://sample.example' + path, { method }), { MISUB_KV: kv });
        expect(response.status).toBe(404);
        expect(kv.get).not.toHaveBeenCalled();
        expect(kv.put).not.toHaveBeenCalled();
        expect(kv.delete).not.toHaveBeenCalled();
    });
});
