import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { MiSubClient } from '../src/client.js';
import { registerTools } from '../src/tools.js';

function applyPatch(items = [], diff = {}) {
  let next = [...items];
  if (Array.isArray(diff.removed) && diff.removed.length > 0) {
    const rm = new Set(diff.removed);
    next = next.filter(i => !rm.has(i.id));
  }
  if (Array.isArray(diff.updated) && diff.updated.length > 0) {
    const up = new Map(diff.updated.map(i => [i.id, i]));
    next = next.map(i => (up.has(i.id) ? { ...i, ...up.get(i.id) } : i));
  }
  if (Array.isArray(diff.added) && diff.added.length > 0) {
    const existingIds = new Set(next.map(i => i.id));
    next = [...next, ...diff.added.filter(i => !existingIds.has(i.id))];
  }
  return next;
}

function createMockMiSubServer({ password = 'test-password' } = {}) {
  const state = {
    validTokens: new Set(),
    tokenSeq: 0,
    loginCount: 0,
    forceDataUnauthOnce: false,
    forceNext401: false,
    cronTriggered: 0,
    misubs: [
      {
        id: 'sub_11111111-1111-4111-8111-111111111111',
        name: 'Alpha 机场',
        url: 'https://sub.alpha.example/api/v1/client/subscribe?token=secret_alpha_token_123456',
        enabled: true,
        isManualNode: false,
        exclude: '官网',
        notes: '主力',
        nodeCount: 25,
        userInfo: {
          upload: 10 * 1024 ** 3,
          download: 80 * 1024 ** 3,
          total: 100 * 1024 ** 3,
          expire: Math.floor((Date.now() + 3 * 86400 * 1000) / 1000),
        },
      },
      {
        id: 'node_22222222-2222-4222-8222-222222222222',
        name: 'Existing SG',
        url: 'vless://uuid-1111@sg.example.com:443?security=tls#Existing%20SG',
        enabled: true,
        isManualNode: true,
        group: '自建',
      },
    ],
    profiles: [
      {
        id: '33333333-3333-4333-8333-333333333333',
        name: '主力聚合',
        customId: 'main',
        enabled: true,
        subscriptions: ['sub_11111111-1111-4111-8111-111111111111'],
        manualNodes: ['node_22222222-2222-4222-8222-222222222222'],
        downloadCount: 7,
      },
    ],
    config: {
      FileName: 'MiSub',
      mytoken: 'my-secret-sub',
      profileToken: 'profiles',
      storageType: 'd1',
      BotToken: '123456:telegram-bot-secret',
      NotifyThresholdDays: 3,
    },
    logs: [
      { timestamp: '2026-12-04T10:00:00Z', level: 'info', message: 'sync ok' },
      { timestamp: '2026-12-04T09:00:00Z', level: 'warn', message: 'slow sub' },
    ],
  };

  function isAuthed(req) {
    const cookie = req.headers.cookie || '';
    const match = cookie.match(/auth_session=([^;\s]+)/);
    return Boolean(match && state.validTokens.has(match[1]));
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      let body = '';
      req.on('data', chunk => {
        body += chunk;
      });
      req.on('end', () => {
        if (!body) return resolve({});
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
      req.on('error', reject);
    });
  }

  function sendJson(res, status, data, extraHeaders = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json', ...extraHeaders });
    res.end(JSON.stringify(data));
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    const pathname = reqUrl.pathname;

    if (pathname === '/api/login' && req.method === 'POST') {
      const body = await readJson(req);
      if (body.password !== password) {
        return sendJson(res, 401, { error: '密码错误' });
      }
      state.loginCount += 1;
      state.tokenSeq += 1;
      const token = `tok_${state.tokenSeq}`;
      state.validTokens.add(token);
      return sendJson(
        res,
        200,
        { success: true },
        { 'Set-Cookie': `auth_session=${token}; Path=/; HttpOnly; SameSite=Lax` }
      );
    }

    if (pathname === '/api/data' && req.method === 'GET') {
      if (state.forceDataUnauthOnce) {
        state.forceDataUnauthOnce = false;
        return sendJson(res, 200, { authenticated: false, message: 'Not logged in' });
      }
      if (!isAuthed(req)) {
        return sendJson(res, 200, { authenticated: false, message: 'Not logged in' });
      }
      return sendJson(res, 200, {
        misubs: state.misubs,
        profiles: state.profiles,
        config: state.config,
      });
    }

    if (state.forceNext401) {
      state.forceNext401 = false;
      return sendJson(res, 401, { error: 'Unauthorized' });
    }

    if (!isAuthed(req)) {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }

    if (pathname === '/api/misubs' && req.method === 'POST') {
      const body = await readJson(req);
      if (body.diff) {
        if (body.diff.subscriptions) {
          state.misubs = applyPatch(state.misubs, body.diff.subscriptions);
        }
        if (body.diff.profiles) {
          state.profiles = applyPatch(state.profiles, body.diff.profiles);
        }
      } else if (Array.isArray(body.misubs) && Array.isArray(body.profiles)) {
        state.misubs = body.misubs;
        state.profiles = body.profiles;
      } else {
        return sendJson(res, 400, { success: false, message: 'Invalid payload' });
      }
      return sendJson(res, 200, {
        success: true,
        message: '增量更新已保存',
        data: { misubs: state.misubs, profiles: state.profiles },
      });
    }

    if (pathname === '/api/node_count' && req.method === 'POST') {
      const body = await readJson(req);
      const userInfo = {
        upload: 5 * 1024 ** 3,
        download: 15 * 1024 ** 3,
        total: 200 * 1024 ** 3,
        expire: Math.floor((Date.now() + 30 * 86400 * 1000) / 1000),
      };
      const count = 42;
      state.misubs = state.misubs.map(item =>
        item.url === body.url
          ? { ...item, nodeCount: count, userInfo, lastUpdate: new Date().toISOString() }
          : item
      );
      return sendJson(res, 200, { success: true, data: { count, userInfo } });
    }

    if (pathname === '/api/parse_subscription' && req.method === 'POST') {
      const body = await readJson(req);
      const decoded = Buffer.from(body.content, 'base64').toString('utf8');
      const lines = decoded.split(/\r?\n/).filter(Boolean);
      return sendJson(res, 200, {
        success: true,
        data: {
          nodes: lines.map((url, i) => ({ url, name: `Parsed-${i + 1}` })),
          totalCount: lines.length,
        },
      });
    }

    if (pathname === '/api/subscription_nodes' && req.method === 'POST') {
      const nodes = [
        { name: 'HK 01', protocol: 'vless', region: 'HK', url: 'vless://secret-uuid-1@hk1.example:443#HK%2001' },
        { name: 'JP 01', protocol: 'trojan', region: 'JP', url: 'trojan://secret-pass@jp1.example:443#JP%2001' },
        { name: 'HK 02', protocol: 'vless', region: 'HK', url: 'vless://secret-uuid-2@hk2.example:443#HK%2002' },
      ];
      return sendJson(res, 200, {
        success: true,
        totalCount: nodes.length,
        nodes,
        stats: { protocols: { vless: 2, trojan: 1 }, regions: { HK: 2, JP: 1 } },
        subscriptions: [{ subscriptionName: 'Alpha 机场', success: true, nodes }],
      });
    }

    if (pathname === '/api/settings' && req.method === 'GET') {
      return sendJson(res, 200, state.config);
    }

    if (pathname === '/api/settings' && req.method === 'POST') {
      const body = await readJson(req);
      state.config = { ...state.config, ...body };
      return sendJson(res, 200, { success: true, data: state.config });
    }

    if (pathname === '/api/system/info' && req.method === 'GET') {
      return sendJson(res, 200, {
        success: true,
        systemInfo: {
          environment: {
            storageType: 'd1',
            availableFeatures: { kv: false, d1: true, dual: true },
            bindings: { hasKv: true, hasD1: true, hasAdminPassword: true },
          },
          statistics: {
            subscriptions: { total: state.misubs.length },
            profiles: { total: state.profiles.length },
          },
        },
      });
    }

    if (pathname === '/api/cron/status' && req.method === 'GET') {
      return sendJson(res, 200, { enabled: true, config: { type: 'hourly-subscription-sync' } });
    }

    if (pathname === '/api/cron/trigger' && req.method === 'POST') {
      state.cronTriggered += 1;
      return sendJson(res, 200, { success: true, triggeredCount: state.cronTriggered });
    }

    if (pathname === '/api/logs' && req.method === 'GET') {
      return sendJson(res, 200, { success: true, data: state.logs });
    }

    if (pathname === '/api/system/export' && req.method === 'POST') {
      const body = await readJson(req);
      const exportData = {
        exportedAt: new Date().toISOString(),
        data: {
          ...(body.includeSubscriptions ? { subscriptions: state.misubs } : {}),
          ...(body.includeProfiles ? { profiles: state.profiles } : {}),
          ...(body.includeSettings ? { settings: state.config } : {}),
        },
      };
      return sendJson(res, 200, {
        success: true,
        exportData,
        metadata: {
          subscriptionsCount: exportData.data.subscriptions?.length || 0,
          profilesCount: exportData.data.profiles?.length || 0,
        },
      });
    }

    return sendJson(res, 404, { error: 'Not Found' });
  });

  return { server, state };
}

function createHarness(client) {
  const registered = new Map();
  const fakeServer = {
    registerTool(name, config, handler) {
      registered.set(name, { config, handler });
    },
  };
  registerTools(fakeServer, client);

  return {
    toolNames: [...registered.keys()],
    async callTool(name, args = {}) {
      const entry = registered.get(name);
      assert.ok(entry, `Tool ${name} should be registered`);
      const res = await entry.handler(args, {});
      const text = res.content?.[0]?.text || '';
      return {
        isError: Boolean(res.isError),
        data: JSON.parse(text),
      };
    },
  };
}

describe('MiSub MCP Server', () => {
  let mock;
  let baseUrl;
  let client;
  let harness;

  before(async () => {
    mock = createMockMiSubServer({ password: 'test-password' });
    await new Promise(resolve => mock.server.listen(0, '127.0.0.1', resolve));
    const addr = mock.server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
    client = new MiSubClient({ baseUrl, password: 'test-password' });
    harness = createHarness(client);
  });

  after(async () => {
    await new Promise(resolve => mock.server.close(resolve));
  });

  it('authenticates via cookie and auto-relogins on 401 and /api/data authenticated:false', async () => {
    const prevLogins = mock.state.loginCount;
    const data1 = await client.getData();
    assert.equal(data1.misubs.length, 2);
    assert.equal(mock.state.loginCount, prevLogins + 1);

    mock.state.forceDataUnauthOnce = true;
    const data2 = await client.getData();
    assert.equal(data2.profiles.length, 1);
    assert.equal(mock.state.loginCount, prevLogins + 2);

    mock.state.forceNext401 = true;
    const settings = await client.getSettings();
    assert.equal(settings.FileName, 'MiSub');
    assert.equal(mock.state.loginCount, prevLogins + 3);
  });

  it('returns overview with alerts, unwrapped bindings, and redacted URLs', async () => {
    const res = await harness.callTool('misub_overview');
    assert.equal(res.isError, false);
    assert.equal(res.data.mainSubscribeUrl, `${baseUrl}/my-secret-sub`);
    assert.equal(res.data.subscriptions.total, 1);
    assert.equal(res.data.manualNodes.total, 1);
    assert.equal(res.data.alerts.some(a => a.type === 'expiring_soon'), true);
    assert.equal(res.data.alerts.some(a => a.type === 'high_traffic'), true);
    assert.equal(res.data.system.bindings.hasD1, true);
  });

  it('supports full subscription CRUD, autoRefresh, URL redaction, and cascading profile cleanup', async () => {
    const listBefore = await harness.callTool('misub_list_subscriptions');
    assert.equal(listBefore.data.subscriptions[0].url.includes('secret_alpha_token_123456'), false);
    assert.equal(listBefore.data.subscriptions[0].url.includes('***'), true);

    const added = await harness.callTool('misub_add_subscription', {
      name: 'Beta 机场',
      url: 'https://beta.example/x/AbCdEf123456?token=super_secret_beta_token',
      exclude: '测试',
      autoRefresh: true,
    });
    assert.equal(added.isError, false);
    assert.equal(added.data.subscription.url.includes('AbCdEf123456'), false);
    assert.equal(added.data.subscription.url.includes('AbCd***'), true);
    assert.equal(added.data.subscription.nodeCount, 42);
    assert.equal(added.data.subscription.traffic.totalFormatted, '200 GB');
    const betaId = added.data.subscription.id;
    assert.match(betaId, /^sub_/);

    const updated = await harness.callTool('misub_update_subscription', {
      id: betaId,
      name: 'Beta 机场 Pro',
      enabled: false,
    });
    assert.equal(updated.data.subscription.name, 'Beta 机场 Pro');
    assert.equal(updated.data.subscription.enabled, false);

    // Attach Beta to profile then delete Beta -> profile reference must be cleaned
    await harness.callTool('misub_upsert_profile', {
      id: '33333333-3333-4333-8333-333333333333',
      name: '主力聚合',
      subscriptionIds: ['sub_11111111-1111-4111-8111-111111111111', betaId],
    });

    const deleted = await harness.callTool('misub_delete_subscription', { ids: [betaId] });
    assert.equal(deleted.isError, false);
    assert.deepEqual(deleted.data.deletedIds, [betaId]);
    assert.equal(deleted.data.cleanedProfilesCount, 1);

    const profilesAfter = await harness.callTool('misub_list_profiles');
    const subIds = profilesAfter.data.profiles[0].subscriptions.map(s => s.id);
    assert.equal(subIds.includes(betaId), false);
  });

  it('refreshes subscriptions via misub_refresh_subscriptions', async () => {
    const res = await harness.callTool('misub_refresh_subscriptions', {});
    assert.equal(res.isError, false);
    assert.equal(res.data.summary.succeeded, 1);
    assert.equal(res.data.results[0].nodeCount, 42);
  });

  it('adds manual nodes with deduplication and base64 parsing, then deletes with profile cleanup', async () => {
    const addPlain = await harness.callTool('misub_add_manual_nodes', {
      nodes: [
        'vless://uuid-1111@sg.example.com:443?security=tls#Existing%20SG',
        'trojan://pass-999@jp.example.com:443#Tokyo%20Edge',
      ],
      group: '自建',
    });
    assert.equal(addPlain.isError, false);
    assert.equal(addPlain.data.addedCount, 1);
    assert.equal(addPlain.data.skippedDuplicates, 1);
    assert.equal(addPlain.data.addedNodes[0].name, 'Tokyo Edge');
    const tokyoId = addPlain.data.addedNodes[0].id;

    // Base64 payload goes through /api/parse_subscription
    const b64 = Buffer.from('ss://YWVzLTEyOC1nY206cGFzcw==@us.example.com:8388#US-1', 'utf8').toString('base64');
    const addB64 = await harness.callTool('misub_add_manual_nodes', {
      nodes: b64,
      group: '导入',
    });
    assert.equal(addB64.isError, false);
    assert.equal(addB64.data.addedCount, 1);
    const usId = addB64.data.addedNodes[0].id;

    const listed = await harness.callTool('misub_list_manual_nodes', { group: '自建' });
    assert.equal(listed.data.total, 2);

    // Attach tokyoId to profile and delete both new nodes
    await harness.callTool('misub_upsert_profile', {
      id: '33333333-3333-4333-8333-333333333333',
      name: '主力聚合',
      manualNodeIds: ['node_22222222-2222-4222-8222-222222222222', tokyoId],
    });

    const del = await harness.callTool('misub_delete_manual_nodes', { ids: [tokyoId, usId] });
    assert.equal(del.isError, false);
    assert.equal(del.data.deletedIds.length, 2);
    assert.equal(del.data.cleanedProfilesCount, 1);
  });

  it('creates, updates, rejects invalid references, and deletes profiles', async () => {
    const invalid = await harness.callTool('misub_upsert_profile', {
      name: '无效引用测试',
      subscriptionIds: ['sub_nonexistent'],
    });
    assert.equal(invalid.isError, true);
    assert.match(invalid.data.error, /无效的订阅 ID/);

    const created = await harness.callTool('misub_upsert_profile', {
      name: '极简测试组',
      customId: 'lite',
      subscriptionIds: ['sub_11111111-1111-4111-8111-111111111111'],
    });
    assert.equal(created.isError, false);
    assert.equal(created.data.action, 'created');
    assert.equal(created.data.profile.subscribeUrl, `${baseUrl}/profiles/lite`);
    assert.doesNotMatch(created.data.profile.id, /^profile_/);

    const deleted = await harness.callTool('misub_delete_profile', { id: created.data.profile.id });
    assert.equal(deleted.isError, false);
    assert.equal(deleted.data.deletedName, '极简测试组');
  });

  it('inspects nodes with filtering, pagination, and URL redaction', async () => {
    const res = await harness.callTool('misub_inspect_nodes', {
      profileId: '33333333-3333-4333-8333-333333333333',
      protocol: 'vless',
      keyword: 'HK',
      limit: 1,
      offset: 1,
    });
    assert.equal(res.isError, false);
    assert.equal(res.data.totalRawNodes, 3);
    assert.equal(res.data.filteredCount, 2);
    assert.equal(res.data.returnedCount, 1);
    assert.equal(res.data.nodes[0].name, 'HK 02');
    assert.equal(res.data.nodes[0].url, 'vless://***@hk2.example:443#HK%2002');
  });

  it('protects secrets on settings read and blocks password changes on settings update', async () => {
    const read = await harness.callTool('misub_get_settings');
    assert.equal(read.data.settings.BotToken, '***');

    const blocked = await harness.callTool('misub_update_settings', {
      settings: { password: 'hacked' },
    });
    assert.equal(blocked.isError, true);
    assert.match(blocked.data.error, /密码/);

    const ok = await harness.callTool('misub_update_settings', {
      settings: { NotifyThresholdDays: 5 },
    });
    assert.equal(ok.isError, false);
    assert.equal(mock.state.config.NotifyThresholdDays, 5);
  });

  it('checks system status, triggers cron, and exports backup to file', async () => {
    const status = await harness.callTool('misub_system_status', { includeLogs: true, logLimit: 1 });
    assert.equal(status.isError, false);
    assert.equal(status.data.logs.length, 1);

    const cron = await harness.callTool('misub_trigger_cron');
    assert.equal(cron.isError, false);
    assert.equal(mock.state.cronTriggered, 1);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'misub-mcp-test-'));
    const backupFile = path.join(tmpDir, 'backup.json');
    try {
      const exported = await harness.callTool('misub_export_backup', {
        includeSubscriptions: true,
        includeProfiles: true,
        saveToFile: backupFile,
      });
      assert.equal(exported.isError, false);
      assert.equal(exported.data.savedTo, backupFile);
      const written = JSON.parse(await fs.readFile(backupFile, 'utf8'));
      assert.equal(written.data.subscriptions.length, 2);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('works end-to-end over stdio transport without stdout pollution', async () => {
    const transport = new StdioClientTransport({
      command: 'node',
      args: [path.resolve('src/index.js')],
      env: {
        ...process.env,
        MISUB_URL: baseUrl,
        MISUB_PASSWORD: 'test-password',
      },
      stderr: 'pipe',
    });

    const mcpClient = new Client(
      { name: 'misub-mcp-test-client', version: '1.0.0' },
      { capabilities: {} }
    );

    try {
      await mcpClient.connect(transport);
      const listed = await mcpClient.listTools();
      assert.equal(listed.tools.length, 18);

      const callRes = await mcpClient.callTool({
        name: 'misub_overview',
        arguments: {},
      });
      assert.equal(callRes.isError ?? false, false);
      const parsed = JSON.parse(callRes.content[0].text);
      assert.equal(parsed.success, true);
      assert.equal(parsed.instanceUrl, baseUrl);
    } finally {
      await mcpClient.close();
    }
  });
});
