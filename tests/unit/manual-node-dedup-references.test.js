import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { buildDedupPlan } from '../../src/composables/manual-nodes/dedup.js';
import { useManualNodes } from '../../src/composables/useManualNodes.js';
import { api } from '../../src/lib/http.js';
import { useDataStore } from '../../src/stores/useDataStore.js';

vi.mock('../../src/lib/http.js', () => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../../src/stores/toast.js', () => ({
  useToastStore: () => ({ showToast: vi.fn() })
}));

const endpoint = 'vless://11111111-1111-4111-8111-111111111111@node.example:443';

describe('manual node deduplication', () => {
  beforeEach(() => {
    localStorage.clear();
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  it('does not collapse a query delimiter embedded in a parameter value', () => {
    const plan = buildDedupPlan([
      { id: 'embedded', url: `${endpoint}?type=ws&path=%2Fws%3Fa%3D1%26sni%3Db` },
      { id: 'separate', url: `${endpoint}?type=ws&path=%2Fws%3Fa%3D1&sni=b` }
    ]);

    expect(plan.keepCount).toBe(2);
    expect(plan.removeCount).toBe(0);
  });

  it('keeps each profile pointing to the deduplicated node without changing its position', async () => {
    const store = useDataStore();
    const { buildDedupPlan, applyDedupPlan } = useManualNodes(store.markDirty);
    const other = 'ss://other';
    store.hydrateFromData({
      misubs: [
        { id: 'before', url: other, enabled: true },
        { id: 'original', url: `${endpoint}?type=ws&path=%2Fws#original`, name: 'Original', enabled: true },
        { id: 'after', url: 'ss://after', enabled: true },
        { id: 'keeper', url: `${endpoint}?path=%2fws&type=ws#keeper`, name: 'Keeper', group: 'Favorite', enabled: true }
      ],
      profiles: [
        { id: 'first', manualNodes: ['before', 'original', 'after', 'keeper'] },
        { id: 'second', manualNodes: ['original'] },
        { id: 'unaffected', manualNodes: ['after', 'before'] }
      ]
    });

    const plan = buildDedupPlan();
    expect(plan.replacements).toEqual(new Map([['original', 'keeper']]));
    applyDedupPlan(plan);

    expect(store.subscriptions.map(({ id }) => id)).toEqual(['before', 'after', 'keeper']);
    expect(store.profiles.map(({ manualNodes }) => manualNodes)).toEqual([
      ['before', 'keeper', 'after'], ['keeper'], ['after', 'before']
    ]);

    api.post.mockResolvedValueOnce({ success: true });
    await store.saveData();
    expect(api.post.mock.calls[0][1].profiles[1].manualNodes).toEqual(['keeper']);
  });

  it('preserves supported object-shaped subscription references through fetch and save', async () => {
    const store = useDataStore();
    const override = { id: 'first', exclude: 'TEST', operators: [{ type: 'filter', enabled: true }] };
    api.get.mockResolvedValueOnce({
      misubs: [
        { id: 'first', url: 'https://first.example' },
        { id: 'plain', url: 'https://plain.example' }
      ],
      profiles: [{
        id: 'profile',
        subscriptions: ['first', 'plain', override, 'missing', { id: 'also-missing', exclude: 'TEST' }]
      }]
    });
    await store.fetchData(true);
    expect(store.profiles[0].subscriptions).toEqual([override, 'plain']);

    api.post.mockResolvedValueOnce({ success: true });
    await store.saveData();
    expect(api.post.mock.calls[0][1].profiles[0].subscriptions).toEqual([override, 'plain']);

    store.removeSubscriptionFromProfiles('first');
    expect(store.profiles[0].subscriptions).toEqual(['plain']);
  });
});
