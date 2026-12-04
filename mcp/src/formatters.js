import crypto from 'node:crypto';

export function generateSubscriptionId() {
  return `sub_${crypto.randomUUID()}`;
}

export function generateNodeId() {
  return `node_${crypto.randomUUID()}`;
}

export function generateProfileId() {
  return crypto.randomUUID();
}

export function isHttpUrl(value) {
  return typeof value === 'string' && /^https?:\/\//i.test(value.trim());
}

export function isRemoteSubscriptionEntry(entry) {
  return isHttpUrl(entry?.url)
    && (entry.isManualNode === false || (entry.isManualNode !== true
      && !(typeof entry.id === 'string' && /^node_[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(entry.id))));
}

const SENSITIVE_QUERY_KEYS = new Set(['token', 'key', 'secret', 'password', 'pwd', 'auth', 'pass']);

export function redactUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const url = rawUrl.trim();

  if (isHttpUrl(url)) {
    try {
      const parsed = new URL(url);
      for (const [k, v] of parsed.searchParams.entries()) {
        if (k.toLowerCase() === 'flag') continue;
        if (SENSITIVE_QUERY_KEYS.has(k.toLowerCase()) || v.length > 16) {
          parsed.searchParams.set(k, '***');
        }
      }
      const segments = parsed.pathname.split('/').map(seg => {
        const looksLikeToken = seg.length >= 10 && /[A-Z]/.test(seg) && /[a-z0-9]/.test(seg);
        return seg.length > 16 || looksLikeToken ? `${seg.slice(0, 4)}***` : seg;
      });
      parsed.pathname = segments.join('/');
      return parsed.toString();
    } catch {
      return url.replace(/(https?:\/\/[^/?#]+).*/, '$1/***');
    }
  }

  const lower = url.toLowerCase();
  if (lower.startsWith('vmess://') || lower.startsWith('ssr://')) {
    const scheme = url.slice(0, url.indexOf('://') + 3);
    const hashIdx = url.indexOf('#');
    return hashIdx !== -1 ? `${scheme}***${url.slice(hashIdx)}` : `${scheme}***`;
  }

  return url.replace(/^([a-z0-9+.-]+:\/\/)[^@]+@/i, '$1***@');
}

export function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  const fixed = idx === 0 ? String(Math.round(value)) : value.toFixed(2).replace(/\.00$/, '');
  return `${fixed} ${units[idx]}`;
}

export function formatTraffic(userInfo, nowMs = Date.now()) {
  if (!userInfo || typeof userInfo !== 'object') return null;

  const upload = Number(userInfo.upload) || 0;
  const download = Number(userInfo.download) || 0;
  const total = Number(userInfo.total) || 0;
  const usedBytes = upload + download;
  const remainingBytes = total > 0 ? Math.max(0, total - usedBytes) : null;
  const usedPercent = total > 0 ? Number(((usedBytes / total) * 100).toFixed(2)) : null;

  let expireAt = null;
  let daysUntilExpire = null;
  let isExpired = false;
  const rawExpire = Number(userInfo.expire);
  if (Number.isFinite(rawExpire) && rawExpire > 0) {
    const expireMs = rawExpire > 1e12 ? rawExpire : rawExpire * 1000;
    expireAt = new Date(expireMs).toISOString();
    daysUntilExpire = Number(((expireMs - nowMs) / 86400000).toFixed(1));
    isExpired = expireMs <= nowMs;
  }

  return {
    usedBytes,
    usedFormatted: formatBytes(usedBytes),
    totalFormatted: total > 0 ? formatBytes(total) : null,
    remainingFormatted: remainingBytes !== null ? formatBytes(remainingBytes) : null,
    usedPercent,
    expireAt,
    daysUntilExpire,
    isExpired,
  };
}

export function extractNodeNameFromUri(uri) {
  if (!uri || typeof uri !== 'string') return '未命名节点';
  const trimmed = uri.trim();

  const hashIdx = trimmed.indexOf('#');
  if (hashIdx !== -1 && hashIdx < trimmed.length - 1) {
    const rawFragment = trimmed.slice(hashIdx + 1).trim();
    try {
      const decoded = decodeURIComponent(rawFragment).trim();
      if (decoded) return decoded;
    } catch {
      if (rawFragment) return rawFragment;
    }
  }

  if (/^vmess:\/\//i.test(trimmed)) {
    try {
      const payload = trimmed.slice('vmess://'.length).split('#')[0].trim();
      const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
      const jsonText = Buffer.from(normalized, 'base64').toString('utf8');
      const obj = JSON.parse(jsonText);
      if (obj?.ps && typeof obj.ps === 'string' && obj.ps.trim()) {
        return obj.ps.trim();
      }
      if (obj?.add) {
        return `vmess-${obj.add}`;
      }
    } catch {
      // ignore invalid base64 vmess
    }
  }

  const schemeMatch = trimmed.match(/^([a-z0-9+.-]+):\/\//i);
  const scheme = schemeMatch ? schemeMatch[1].toLowerCase() : 'node';
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname) return `${scheme}-${parsed.hostname}`;
  } catch {
    // ignore non-standard URI
  }
  return `${scheme}-node`;
}

export function summarizeSubscription(sub, { includeUrl = false } = {}) {
  return {
    id: sub.id,
    name: sub.name || '未命名订阅',
    enabled: sub.enabled !== false,
    url: includeUrl ? sub.url : redactUrl(sub.url),
    nodeCount: Number(sub.nodeCount) || 0,
    traffic: formatTraffic(sub.userInfo),
    exclude: sub.exclude || '',
    notes: sub.notes || '',
    website: sub.website || '',
    group: sub.group || '',
    customUserAgent: sub.customUserAgent || '',
    fetchProxy: sub.fetchProxy || '',
    lastUpdate: sub.lastUpdate || null,
    lastError: sub.lastError || null,
  };
}

export function summarizeManualNode(node, { includeUrl = false } = {}) {
  return {
    id: node.id,
    name: node.name || extractNodeNameFromUri(node.url),
    enabled: node.enabled !== false,
    group: node.group || '',
    url: includeUrl ? node.url : redactUrl(node.url),
  };
}

export function summarizeProfile(profile, subsById, baseUrl, config) {
  const token = config?.profileToken || 'profiles';
  const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
  const slug = profile.customId || profile.id;
  const subscribeUrl = cleanBase ? `${cleanBase}/${token}/${slug}` : `/${token}/${slug}`;

  const subIds = Array.isArray(profile.subscriptions) ? profile.subscriptions : [];
  const manualIds = Array.isArray(profile.manualNodes) ? profile.manualNodes : [];

  return {
    id: profile.id,
    customId: profile.customId || '',
    name: profile.name || '未命名订阅组',
    enabled: profile.enabled !== false,
    subscribeUrl,
    downloadCount: Number(profile.downloadCount) || 0,
    expiresAt: profile.expiresAt || null,
    subscriptions: subIds.map(id => {
      const sub = subsById?.get(id);
      return {
        id,
        name: sub?.name || '(不存在或已删除)',
        enabled: sub ? sub.enabled !== false : false,
      };
    }),
    manualNodeIds: manualIds,
    manualNodeCount: manualIds.length,
    prefixSettings: profile.prefixSettings || null,
  };
}

export async function runWithConcurrency(items, limit, fn) {
  const safeLimit = Math.max(1, Number(limit) || 1);
  const results = new Array(items.length);
  let cursor = 0;

  async function worker() {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) break;
      results[index] = await fn(items[index], index);
    }
  }

  const workers = Array.from({ length: Math.min(safeLimit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}
