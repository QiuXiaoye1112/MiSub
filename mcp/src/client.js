const DEFAULT_TIMEOUT_MS = 30000;
const LONG_TIMEOUT_MS = 60000;

function extractAuthSessionCookie(headers) {
  let setCookieList = [];
  if (typeof headers?.getSetCookie === 'function') {
    setCookieList = headers.getSetCookie();
  } else {
    const raw = headers?.get?.('set-cookie');
    if (raw) {
      setCookieList = raw.split(/,(?=\s*[!#$%&'*+\-.^_`|~0-9A-Za-z]+=)/);
    }
  }

  for (const header of setCookieList) {
    const match = String(header).match(/\bauth_session=([^;\s]+)/);
    if (match) {
      return `auth_session=${match[1]}`;
    }
  }
  return null;
}

async function parseResponseBody(response) {
  const text = await response.text();
  if (!text) return { data: null, rawText: '' };
  try {
    return { data: JSON.parse(text), rawText: text };
  } catch {
    return { data: null, rawText: text };
  }
}

export class MiSubClient {
  /**
   * HTTP client for MiSub admin APIs with automatic cookie session management.
   */
  constructor({ baseUrl, password, timeoutMs, fetchImpl } = {}) {
    const envBaseUrl = baseUrl ?? process.env.MISUB_URL ?? '';
    this.baseUrl = String(envBaseUrl).trim().replace(/\/+$/, '');
    this.password = password ?? process.env.MISUB_PASSWORD ?? '';
    const envTimeout = Number(timeoutMs ?? process.env.MISUB_TIMEOUT_MS);
    this.timeoutMs = Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : DEFAULT_TIMEOUT_MS;
    this.fetchImpl = fetchImpl ?? globalThis.fetch;
    this.cookie = null;
    this._loginPromise = null;
  }

  _assertConfigured() {
    if (!this.baseUrl) {
      throw new Error('MiSub URL 未配置：请设置环境变量 MISUB_URL（例如 https://your-misub.pages.dev）');
    }
    if (!/^https?:\/\//i.test(this.baseUrl)) {
      throw new Error(`MiSub URL 格式无效（${this.baseUrl}）：必须以 http:// 或 https:// 开头`);
    }
    if (!this.password) {
      throw new Error('MiSub 管理员密码未配置：请设置环境变量 MISUB_PASSWORD');
    }
  }

  async login() {
    this._assertConfigured();
    if (this._loginPromise) {
      return this._loginPromise;
    }

    this._loginPromise = (async () => {
      const response = await this.fetchImpl(`${this.baseUrl}/api/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ password: this.password }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      const { data, rawText } = await parseResponseBody(response);
      if (!response.ok) {
        const msg = data?.error || data?.message || rawText || response.statusText || 'Login failed';
        throw new Error(`MiSub 登录失败 (HTTP ${response.status}): ${msg}`);
      }

      const cookie = extractAuthSessionCookie(response.headers);
      if (!cookie) {
        throw new Error('MiSub 登录响应未包含 auth_session Cookie，请检查服务地址是否指向正确的 MiSub 实例');
      }

      this.cookie = cookie;
      return cookie;
    })();

    try {
      return await this._loginPromise;
    } finally {
      this._loginPromise = null;
    }
  }

  async request(path, { method = 'GET', body, timeoutMs, _retried = false } = {}) {
    this._assertConfigured();
    if (!this.cookie) {
      await this.login();
    }

    const headers = {
      Cookie: this.cookie,
      Accept: 'application/json',
    };
    const init = {
      method,
      headers,
      signal: AbortSignal.timeout(timeoutMs ?? this.timeoutMs),
    };

    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    const response = await this.fetchImpl(`${this.baseUrl}${path}`, init);
    const { data, rawText } = await parseResponseBody(response);

    const isDataUnauthenticated = path === '/api/data' && response.ok && data && data.authenticated === false;
    if ((response.status === 401 || isDataUnauthenticated) && !_retried) {
      this.cookie = null;
      await this.login();
      return this.request(path, { method, body, timeoutMs, _retried: true });
    }

    if (!response.ok) {
      const msg = data?.error || data?.message || rawText || response.statusText || 'Request failed';
      throw new Error(`MiSub API 请求失败 ${method} ${path} (HTTP ${response.status}): ${msg}`);
    }

    if (isDataUnauthenticated) {
      throw new Error('MiSub 认证失败：重登录后会话仍无效');
    }

    return data;
  }

  getData() {
    return this.request('/api/data');
  }

  saveDiff(diff = {}) {
    // Always include both subscriptions and profiles keys in diff so MiSub's
    // D1 row-level handler marks both as handled instead of rewriting legacy 'main' rows.
    const normalizedDiff = {
      subscriptions: { added: [], updated: [], removed: [], ...(diff.subscriptions || {}) },
      profiles: { added: [], updated: [], removed: [], ...(diff.profiles || {}) },
    };
    return this.request('/api/misubs', {
      method: 'POST',
      body: { diff: normalizedDiff },
    });
  }

  fetchNodeCount({ url, fetchProxy, plusAsSpace, userAgent }) {
    const payload = { url };
    if (fetchProxy) payload.fetchProxy = fetchProxy;
    if (plusAsSpace) payload.plusAsSpace = true;
    if (userAgent) payload.userAgent = userAgent;
    return this.request('/api/node_count', {
      method: 'POST',
      body: payload,
      timeoutMs: LONG_TIMEOUT_MS,
    });
  }

  getSubscriptionNodes(payload) {
    return this.request('/api/subscription_nodes', {
      method: 'POST',
      body: payload,
      timeoutMs: LONG_TIMEOUT_MS,
    });
  }

  debugSubscription(payload) {
    return this.request('/api/debug_subscription', {
      method: 'POST',
      body: payload,
      timeoutMs: LONG_TIMEOUT_MS,
    });
  }

  parseSubscription(content) {
    return this.request('/api/parse_subscription', {
      method: 'POST',
      body: { content },
    });
  }

  checkNodesHealth(nodeUrls, timeout) {
    const body = { nodeUrls };
    if (timeout !== undefined) body.timeout = timeout;
    return this.request('/api/nodes/health', {
      method: 'POST',
      body,
    });
  }

  getSettings() {
    return this.request('/api/settings');
  }

  saveSettings(partialSettings) {
    return this.request('/api/settings', {
      method: 'POST',
      body: partialSettings,
    });
  }

  getSystemInfo() {
    return this.request('/api/system/info');
  }

  getLogs() {
    return this.request('/api/logs');
  }

  getCronStatus() {
    return this.request('/api/cron/status');
  }

  triggerCron() {
    return this.request('/api/cron/trigger', {
      method: 'POST',
      body: {},
      timeoutMs: LONG_TIMEOUT_MS,
    });
  }

  exportData({ includeSubscriptions = true, includeProfiles = true, includeSettings = false } = {}) {
    return this.request('/api/system/export', {
      method: 'POST',
      body: { includeSubscriptions, includeProfiles, includeSettings },
    });
  }
}
