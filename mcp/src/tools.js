import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import {
  extractNodeNameFromUri,
  formatTraffic,
  generateNodeId,
  generateProfileId,
  generateSubscriptionId,
  isHttpUrl,
  isRemoteSubscriptionEntry,
  redactUrl,
  runWithConcurrency,
  summarizeManualNode,
  summarizeProfile,
  summarizeSubscription,
} from './formatters.js';

function jsonResult(payload) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function errorResult(err) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({ success: false, error: message }, null, 2),
      },
    ],
  };
}

function wrapTool(handler) {
  return async (argsOrExtra, maybeExtra) => {
    try {
      const args = maybeExtra !== undefined ? argsOrExtra : {};
      return await handler(args ?? {});
    } catch (err) {
      return errorResult(err);
    }
  };
}

function splitSources(misubs = []) {
  const subscriptions = [];
  const manualNodes = [];
  for (const item of misubs) {
    if (isRemoteSubscriptionEntry(item)) {
      subscriptions.push(item);
    } else {
      manualNodes.push(item);
    }
  }
  return { subscriptions, manualNodes };
}

const NODE_URI_REGEX = /^(ss|ssr|vmess|vless|trojan|hysteria2?|hy|hy2|tuic|anytls|wireguard|wg|socks5?|http|https|snell):\/\//i;

function looksLikePlainUriLines(text) {
  const lines = text
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  return lines.length > 0 && lines.every(line => NODE_URI_REGEX.test(line));
}

export function registerTools(server, client) {
  // 1. misub_overview
  server.registerTool(
    'misub_overview',
    {
      description: '获取 MiSub 实例总览：订阅统计、即将到期或高流量提醒、手动节点数量、订阅组列表、主订阅地址与存储状态。',
      annotations: { readOnlyHint: true },
    },
    wrapTool(async () => {
      const [data, systemInfo] = await Promise.all([
        client.getData(),
        client.getSystemInfo().catch(() => null),
      ]);

      const misubs = Array.isArray(data?.misubs) ? data.misubs : [];
      const profiles = Array.isArray(data?.profiles) ? data.profiles : [];
      const config = data?.config || {};

      const { subscriptions, manualNodes } = splitSources(misubs);
      const subsById = new Map(subscriptions.map(s => [s.id, s]));

      const alerts = [];
      let totalNodes = 0;
      let enabledSubs = 0;
      for (const sub of subscriptions) {
        const isEnabled = sub.enabled !== false;
        if (isEnabled) enabledSubs += 1;
        totalNodes += Number(sub.nodeCount) || 0;
        const traffic = formatTraffic(sub.userInfo);
        if (traffic) {
          if (traffic.isExpired) {
            alerts.push({ type: 'expired', id: sub.id, name: sub.name, expireAt: traffic.expireAt });
          } else if (traffic.daysUntilExpire !== null && traffic.daysUntilExpire <= 7) {
            alerts.push({
              type: 'expiring_soon',
              id: sub.id,
              name: sub.name,
              daysUntilExpire: traffic.daysUntilExpire,
              expireAt: traffic.expireAt,
            });
          }
          if (traffic.usedPercent !== null && traffic.usedPercent >= 85) {
            alerts.push({
              type: 'high_traffic',
              id: sub.id,
              name: sub.name,
              usedPercent: traffic.usedPercent,
              remainingFormatted: traffic.remainingFormatted,
            });
          }
        }
        if (sub.lastError) {
          alerts.push({ type: 'last_error', id: sub.id, name: sub.name, error: sub.lastError });
        }
      }

      const manualGroups = [...new Set(manualNodes.map(n => n.group).filter(Boolean))];
      const mytoken = config.mytoken || 'auto';
      const mainSubscribeUrl =
        mytoken && mytoken !== 'auto' && client.baseUrl ? `${client.baseUrl}/${mytoken}` : null;

      const envInfo = systemInfo?.systemInfo?.environment || systemInfo?.environment || null;
      return jsonResult({
        success: true,
        instanceUrl: client.baseUrl,
        mainSubscribeUrl,
        mytokenMode: mytoken === 'auto' ? 'auto (未设置固定自定义 token)' : 'custom',
        subscriptions: {
          total: subscriptions.length,
          enabled: enabledSubs,
          disabled: subscriptions.length - enabledSubs,
          totalNodes,
        },
        manualNodes: {
          total: manualNodes.length,
          enabled: manualNodes.filter(n => n.enabled !== false).length,
          groups: manualGroups,
        },
        profiles: {
          total: profiles.length,
          enabled: profiles.filter(p => p.enabled !== false).length,
          items: profiles.map(p => {
            const summary = summarizeProfile(p, subsById, client.baseUrl, config);
            return {
              id: summary.id,
              customId: summary.customId,
              name: summary.name,
              enabled: summary.enabled,
              subscribeUrl: summary.subscribeUrl,
              downloadCount: summary.downloadCount,
            };
          }),
        },
        alerts,
        system: envInfo
          ? {
              storageType: envInfo.storageType || config.storageType || 'unknown',
              availableFeatures: envInfo.availableFeatures || null,
              bindings: envInfo.bindings || null,
            }
          : { storageType: config.storageType || 'unknown' },
      });
    })
  );

  // 2. misub_list_subscriptions
  server.registerTool(
    'misub_list_subscriptions',
    {
      description: '列出 MiSub 中的远程机场订阅，支持按启用状态或关键词过滤，默认脱敏 URL。',
      inputSchema: {
        enabled: z.boolean().optional().describe('按启用状态过滤，true 仅已启用，false 仅已禁用'),
        keyword: z.string().optional().describe('按订阅名称、备注或分组关键词模糊搜索'),
        includeUrl: z.boolean().optional().describe('是否返回完整原始订阅 URL，默认 false（脱敏）'),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool(async ({ enabled, keyword, includeUrl = false }) => {
      const data = await client.getData();
      const { subscriptions } = splitSources(data?.misubs || []);
      const kw = keyword ? keyword.trim().toLowerCase() : '';

      const filtered = subscriptions.filter(sub => {
        if (enabled !== undefined && (sub.enabled !== false) !== enabled) return false;
        if (kw) {
          const haystack = `${sub.name || ''} ${sub.notes || ''} ${sub.group || ''}`.toLowerCase();
          if (!haystack.includes(kw)) return false;
        }
        return true;
      });

      return jsonResult({
        success: true,
        total: filtered.length,
        subscriptions: filtered.map(sub => summarizeSubscription(sub, { includeUrl })),
      });
    })
  );

  // 3. misub_add_subscription
  server.registerTool(
    'misub_add_subscription',
    {
      description: '新增一个远程机场订阅，并可选自动拉取节点数与流量/到期信息。',
      inputSchema: {
        name: z.string().min(1).describe('订阅名称'),
        url: z.string().min(1).describe('订阅链接（必须为 http:// 或 https://）'),
        enabled: z.boolean().optional().describe('是否启用，默认 true'),
        exclude: z.string().optional().describe('排除节点规则（正则或关键词）'),
        notes: z.string().optional().describe('备注'),
        website: z.string().optional().describe('机场官网 URL'),
        customUserAgent: z.string().optional().describe('拉取该订阅时使用的自定义 User-Agent'),
        fetchProxy: z.string().optional().describe('拉取代理地址（如有配置）'),
        autoRefresh: z.boolean().optional().describe('添加后是否立即刷新节点数和流量信息，默认 true'),
      },
    },
    wrapTool(async ({
      name,
      url,
      enabled = true,
      exclude = '',
      notes = '',
      website = '',
      customUserAgent = '',
      fetchProxy = '',
      autoRefresh = true,
    }) => {
      const cleanUrl = url.trim();
      if (!isHttpUrl(cleanUrl)) {
        throw new Error('订阅 URL 格式无效，必须以 http:// 或 https:// 开头');
      }

      const newSub = {
        id: generateSubscriptionId(),
        name: name.trim(),
        url: cleanUrl,
        enabled,
        isManualNode: false,
        exclude,
        notes,
        website,
        customUserAgent,
        fetchProxy,
        status: 'unchecked',
        nodeCount: 0,
      };

      await client.saveDiff({ subscriptions: { added: [newSub] } });

      let refreshWarning = null;
      let refreshedSub = newSub;

      if (autoRefresh) {
        try {
          const countRes = await client.fetchNodeCount({
            url: cleanUrl,
            fetchProxy,
            userAgent: customUserAgent,
          });
          if (countRes?.success && countRes?.data) {
            refreshedSub = {
              ...newSub,
              nodeCount: Number(countRes.data.count) || 0,
              userInfo: countRes.data.userInfo || null,
              lastUpdate: new Date().toISOString(),
            };
          } else {
            refreshWarning = countRes?.error || '订阅已添加，但自动刷新节点/流量信息失败';
          }
        } catch (err) {
          refreshWarning = `订阅已添加，但自动刷新失败: ${err.message}`;
        }
      }

      return jsonResult({
        success: true,
        subscription: summarizeSubscription(refreshedSub),
        ...(refreshWarning ? { refreshWarning } : {}),
      });
    })
  );

  // 4. misub_update_subscription
  server.registerTool(
    'misub_update_subscription',
    {
      description: '修改已有远程订阅的名称、链接、启用状态、排除规则、备注、官网、UA 或拉取代理。',
      inputSchema: {
        id: z.string().min(1).describe('订阅 ID（sub_...）'),
        name: z.string().min(1).optional(),
        url: z.string().min(1).optional(),
        enabled: z.boolean().optional(),
        exclude: z.string().optional(),
        notes: z.string().optional(),
        website: z.string().optional(),
        customUserAgent: z.string().optional(),
        fetchProxy: z.string().optional(),
      },
    },
    wrapTool(async ({ id, ...updates }) => {
      if (updates.url !== undefined && !isHttpUrl(updates.url)) {
        throw new Error('订阅 URL 格式无效，必须以 http:// 或 https:// 开头');
      }

      const data = await client.getData();
      const { subscriptions } = splitSources(data?.misubs || []);
      const existing = subscriptions.find(s => s.id === id);
      if (!existing) {
        throw new Error(`未找到 ID 为 "${id}" 的远程订阅`);
      }

      const cleanUpdates = {};
      for (const [k, v] of Object.entries(updates)) {
        if (v !== undefined) {
          cleanUpdates[k] = typeof v === 'string' ? v.trim() : v;
        }
      }

      const updatedSub = { ...existing, ...cleanUpdates };
      await client.saveDiff({ subscriptions: { updated: [updatedSub] } });

      return jsonResult({
        success: true,
        subscription: summarizeSubscription(updatedSub),
      });
    })
  );

  // 5. misub_delete_subscription
  server.registerTool(
    'misub_delete_subscription',
    {
      description: '删除一个或多个远程订阅，并自动清理所有订阅组（Profile）中对它们的引用。',
      inputSchema: {
        ids: z.array(z.string().min(1)).min(1).describe('要删除的订阅 ID 列表'),
      },
      annotations: { destructiveHint: true },
    },
    wrapTool(async ({ ids }) => {
      const data = await client.getData();
      const { subscriptions } = splitSources(data?.misubs || []);
      const subIdSet = new Set(subscriptions.map(s => s.id));

      const targetIds = ids.filter(id => subIdSet.has(id));
      const notFoundIds = ids.filter(id => !subIdSet.has(id));
      if (targetIds.length === 0) {
        throw new Error(`未找到任何匹配的远程订阅: ${ids.join(', ')}`);
      }

      const removeSet = new Set(targetIds);
      const updatedProfiles = [];
      for (const profile of data?.profiles || []) {
        const prevSubs = Array.isArray(profile.subscriptions) ? profile.subscriptions : [];
        const nextSubs = prevSubs.filter(subId => !removeSet.has(subId));
        if (nextSubs.length !== prevSubs.length) {
          updatedProfiles.push({ ...profile, subscriptions: nextSubs });
        }
      }

      const diff = {
        subscriptions: { removed: targetIds },
        ...(updatedProfiles.length > 0 ? { profiles: { updated: updatedProfiles } } : {}),
      };
      await client.saveDiff(diff);

      return jsonResult({
        success: true,
        deletedIds: targetIds,
        notFoundIds,
        cleanedProfilesCount: updatedProfiles.length,
      });
    })
  );

  // 6. misub_refresh_subscriptions
  server.registerTool(
    'misub_refresh_subscriptions',
    {
      description: '刷新远程订阅的节点数量与剩余流量/到期信息（支持指定 ID 列表或批量刷新所有已启用订阅）。',
      inputSchema: {
        ids: z.array(z.string().min(1)).optional().describe('要刷新的订阅 ID 列表；省略则刷新全部符合条件的订阅'),
        onlyEnabled: z.boolean().optional().describe('未指定 ids 时是否只刷新已启用的订阅，默认 true'),
      },
    },
    wrapTool(async ({ ids, onlyEnabled = true }) => {
      const data = await client.getData();
      const { subscriptions } = splitSources(data?.misubs || []);

      let targets;
      if (Array.isArray(ids) && ids.length > 0) {
        const idSet = new Set(ids);
        targets = subscriptions.filter(s => idSet.has(s.id));
      } else {
        targets = onlyEnabled ? subscriptions.filter(s => s.enabled !== false) : subscriptions;
      }

      if (targets.length === 0) {
        return jsonResult({ success: true, total: 0, results: [] });
      }

      const results = await runWithConcurrency(targets, 3, async sub => {
        try {
          const res = await client.fetchNodeCount({
            url: sub.url,
            fetchProxy: sub.fetchProxy,
            userAgent: sub.customUserAgent,
          });
          if (res?.success && res?.data) {
            return {
              id: sub.id,
              name: sub.name,
              success: true,
              nodeCount: Number(res.data.count) || 0,
              traffic: formatTraffic(res.data.userInfo),
            };
          }
          return {
            id: sub.id,
            name: sub.name,
            success: false,
            error: res?.error || '刷新失败',
          };
        } catch (err) {
          return {
            id: sub.id,
            name: sub.name,
            success: false,
            error: err.message,
          };
        }
      });

      const succeeded = results.filter(r => r.success).length;
      return jsonResult({
        success: true,
        summary: {
          total: results.length,
          succeeded,
          failed: results.length - succeeded,
        },
        results,
      });
    })
  );

  // 7. misub_list_manual_nodes
  server.registerTool(
    'misub_list_manual_nodes',
    {
      description: '列出 MiSub 中的手动节点，支持按启用状态、分组或关键词筛选。',
      inputSchema: {
        enabled: z.boolean().optional(),
        group: z.string().optional().describe('按节点分组筛选'),
        keyword: z.string().optional().describe('按节点名称或分组模糊匹配'),
        includeUrl: z.boolean().optional().describe('是否包含完整节点 URI，默认 false（脱敏）'),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool(async ({ enabled, group, keyword, includeUrl = false }) => {
      const data = await client.getData();
      const { manualNodes } = splitSources(data?.misubs || []);
      const kw = keyword ? keyword.trim().toLowerCase() : '';
      const grp = group ? group.trim().toLowerCase() : '';

      const filtered = manualNodes.filter(node => {
        if (enabled !== undefined && (node.enabled !== false) !== enabled) return false;
        if (grp && (node.group || '').toLowerCase() !== grp) return false;
        if (kw) {
          const name = (node.name || extractNodeNameFromUri(node.url)).toLowerCase();
          const haystack = `${name} ${node.group || ''}`.toLowerCase();
          if (!haystack.includes(kw)) return false;
        }
        return true;
      });

      return jsonResult({
        success: true,
        total: filtered.length,
        nodes: filtered.map(n => summarizeManualNode(n, { includeUrl })),
      });
    })
  );

  // 8. misub_add_manual_nodes
  server.registerTool(
    'misub_add_manual_nodes',
    {
      description: '批量添加手动节点（支持节点 URI 数组、多行文本或 Base64 订阅文本），自动去重并提取节点名称。',
      inputSchema: {
        nodes: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).describe('节点链接数组，或多行/Base64文本'),
        group: z.string().optional().describe('可选分组名'),
        enabled: z.boolean().optional().describe('是否启用，默认 true'),
        namePrefix: z.string().optional().describe('可选节点名称前缀'),
      },
    },
    wrapTool(async ({ nodes, group = '', enabled = true, namePrefix = '' }) => {
      let candidates = [];

      if (Array.isArray(nodes)) {
        for (const item of nodes) {
          const trimmed = item.trim();
          if (trimmed) {
            candidates.push({ url: trimmed, name: extractNodeNameFromUri(trimmed) });
          }
        }
      } else {
        const rawText = nodes.trim();
        if (looksLikePlainUriLines(rawText)) {
          for (const line of rawText.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (trimmed) {
              candidates.push({ url: trimmed, name: extractNodeNameFromUri(trimmed) });
            }
          }
        } else {
          const parsed = await client.parseSubscription(rawText);
          const parsedNodes = parsed?.data?.nodes || [];
          if (parsedNodes.length === 0) {
            throw new Error('未能从输入内容解析出有效节点');
          }
          for (const n of parsedNodes) {
            if (n?.url) {
              candidates.push({
                url: n.url.trim(),
                name: (n.name && String(n.name).trim()) || extractNodeNameFromUri(n.url),
              });
            }
          }
        }
      }

      const data = await client.getData();
      const { manualNodes: existingManualNodes } = splitSources(data?.misubs || []);
      const existingUrls = new Set(existingManualNodes.map(n => String(n.url || '').trim()));

      const added = [];
      let skippedDuplicates = 0;

      for (const candidate of candidates) {
        if (existingUrls.has(candidate.url)) {
          skippedDuplicates += 1;
          continue;
        }
        existingUrls.add(candidate.url);
        const baseName = candidate.name || extractNodeNameFromUri(candidate.url);
        const finalName = namePrefix ? `${namePrefix}${baseName}` : baseName;
        added.push({
          id: generateNodeId(),
          name: finalName,
          url: candidate.url,
          enabled,
          isManualNode: true,
          ...(group ? { group: group.trim() } : {}),
        });
      }

      if (added.length > 0) {
        await client.saveDiff({ subscriptions: { added } });
      }

      return jsonResult({
        success: true,
        addedCount: added.length,
        skippedDuplicates,
        addedNodes: added.map(n => summarizeManualNode(n)),
      });
    })
  );

  // 9. misub_delete_manual_nodes
  server.registerTool(
    'misub_delete_manual_nodes',
    {
      description: '删除指定的手动节点，并自动清理订阅组（Profile）中的无效节点引用。',
      inputSchema: {
        ids: z.array(z.string().min(1)).min(1).describe('要删除的手动节点 ID 列表（node_...）'),
      },
      annotations: { destructiveHint: true },
    },
    wrapTool(async ({ ids }) => {
      const data = await client.getData();
      const { manualNodes } = splitSources(data?.misubs || []);
      const nodeIdSet = new Set(manualNodes.map(n => n.id));

      const targetIds = ids.filter(id => nodeIdSet.has(id));
      const notFoundIds = ids.filter(id => !nodeIdSet.has(id));
      if (targetIds.length === 0) {
        throw new Error(`未找到任何匹配的手动节点: ${ids.join(', ')}`);
      }

      const removeSet = new Set(targetIds);
      const updatedProfiles = [];
      for (const profile of data?.profiles || []) {
        const prevNodes = Array.isArray(profile.manualNodes) ? profile.manualNodes : [];
        const nextNodes = prevNodes.filter(nodeId => !removeSet.has(nodeId));
        if (nextNodes.length !== prevNodes.length) {
          updatedProfiles.push({ ...profile, manualNodes: nextNodes });
        }
      }

      await client.saveDiff({
        subscriptions: { removed: targetIds },
        ...(updatedProfiles.length > 0 ? { profiles: { updated: updatedProfiles } } : {}),
      });

      return jsonResult({
        success: true,
        deletedIds: targetIds,
        notFoundIds,
        cleanedProfilesCount: updatedProfiles.length,
      });
    })
  );

  // 10. misub_list_profiles
  server.registerTool(
    'misub_list_profiles',
    {
      description: '列出所有订阅组（Profile），包含订阅链接、关联机场订阅、手动节点数和下载次数。',
      inputSchema: {
        enabled: z.boolean().optional(),
        keyword: z.string().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool(async ({ enabled, keyword }) => {
      const data = await client.getData();
      const { subscriptions } = splitSources(data?.misubs || []);
      const subsById = new Map(subscriptions.map(s => [s.id, s]));
      const profiles = Array.isArray(data?.profiles) ? data.profiles : [];
      const kw = keyword ? keyword.trim().toLowerCase() : '';

      const filtered = profiles.filter(p => {
        if (enabled !== undefined && (p.enabled !== false) !== enabled) return false;
        if (kw) {
          const haystack = `${p.name || ''} ${p.customId || ''}`.toLowerCase();
          if (!haystack.includes(kw)) return false;
        }
        return true;
      });

      return jsonResult({
        success: true,
        total: filtered.length,
        profiles: filtered.map(p => summarizeProfile(p, subsById, client.baseUrl, data?.config)),
      });
    })
  );

  // 11. misub_upsert_profile
  server.registerTool(
    'misub_upsert_profile',
    {
      description: '创建或更新订阅组（Profile），自动校验关联的订阅与手动节点 ID 是否存在，并返回最终订阅地址。',
      inputSchema: {
        id: z.string().min(1).optional().describe('订阅组 ID；不传则新建，传入则更新已有订阅组'),
        name: z.string().min(1).describe('订阅组名称'),
        customId: z.string().optional().describe('自定义分享路径短 ID（如 my-clash）'),
        enabled: z.boolean().optional().describe('是否启用，默认 true'),
        subscriptionIds: z.array(z.string()).optional().describe('关联的远程订阅 ID 列表'),
        manualNodeIds: z.array(z.string()).optional().describe('关联的手动节点 ID 列表'),
        expiresAt: z.string().nullable().optional().describe('过期时间 ISO 字符串或 null'),
        prefixSettings: z.record(z.any()).optional().describe('节点名称前缀配置对象'),
      },
    },
    wrapTool(async ({
      id,
      name,
      customId,
      enabled,
      subscriptionIds,
      manualNodeIds,
      expiresAt,
      prefixSettings,
    }) => {
      const data = await client.getData();
      const { subscriptions, manualNodes } = splitSources(data?.misubs || []);
      const subsById = new Map(subscriptions.map(s => [s.id, s]));
      const manualById = new Map(manualNodes.map(n => [n.id, n]));
      const profiles = Array.isArray(data?.profiles) ? data.profiles : [];

      if (subscriptionIds !== undefined) {
        const missingSubs = subscriptionIds.filter(sid => !subsById.has(sid));
        if (missingSubs.length > 0) {
          throw new Error(`存在无效的订阅 ID: ${missingSubs.join(', ')}`);
        }
      }
      if (manualNodeIds !== undefined) {
        const missingNodes = manualNodeIds.filter(nid => !manualById.has(nid));
        if (missingNodes.length > 0) {
          throw new Error(`存在无效的手动节点 ID: ${missingNodes.join(', ')}`);
        }
      }

      let savedProfile;
      let action;

      if (id) {
        const existing = profiles.find(p => p.id === id);
        if (!existing) {
          throw new Error(`未找到 ID 为 "${id}" 的订阅组`);
        }
        savedProfile = {
          ...existing,
          name: name.trim(),
          ...(customId !== undefined ? { customId: customId.trim() } : {}),
          ...(enabled !== undefined ? { enabled } : {}),
          ...(subscriptionIds !== undefined ? { subscriptions: subscriptionIds } : {}),
          ...(manualNodeIds !== undefined ? { manualNodes: manualNodeIds } : {}),
          ...(expiresAt !== undefined ? { expiresAt } : {}),
          ...(prefixSettings !== undefined ? { prefixSettings } : {}),
        };
        action = 'updated';
        await client.saveDiff({ profiles: { updated: [savedProfile] } });
      } else {
        savedProfile = {
          id: generateProfileId(),
          name: name.trim(),
          customId: customId ? customId.trim() : '',
          enabled: enabled !== undefined ? enabled : true,
          subscriptions: subscriptionIds || [],
          manualNodes: manualNodeIds || [],
          expiresAt: expiresAt ?? null,
          ...(prefixSettings !== undefined ? { prefixSettings } : {}),
        };
        action = 'created';
        await client.saveDiff({ profiles: { added: [savedProfile] } });
      }

      return jsonResult({
        success: true,
        action,
        profile: summarizeProfile(savedProfile, subsById, client.baseUrl, data?.config),
      });
    })
  );

  // 12. misub_delete_profile
  server.registerTool(
    'misub_delete_profile',
    {
      description: '删除指定的订阅组（Profile）。',
      inputSchema: {
        id: z.string().min(1).describe('订阅组 ID'),
      },
      annotations: { destructiveHint: true },
    },
    wrapTool(async ({ id }) => {
      const data = await client.getData();
      const existing = (data?.profiles || []).find(p => p.id === id);
      if (!existing) {
        throw new Error(`未找到 ID 为 "${id}" 的订阅组`);
      }

      await client.saveDiff({ profiles: { removed: [id] } });
      return jsonResult({
        success: true,
        deletedId: id,
        deletedName: existing.name,
      });
    })
  );

  // 13. misub_inspect_nodes
  server.registerTool(
    'misub_inspect_nodes',
    {
      description: '预览和排查订阅组、单个订阅或临时订阅 URL 解析出的实际节点列表，提供协议/地区统计与分页过滤。',
      inputSchema: {
        profileId: z.string().optional().describe('订阅组 ID'),
        subscriptionId: z.string().optional().describe('单个订阅 ID'),
        url: z.string().optional().describe('直接调试某个订阅 URL'),
        keyword: z.string().optional().describe('按节点名称过滤'),
        protocol: z.string().optional().describe('按协议过滤，例如 vless, trojan, ss, hysteria2'),
        limit: z.number().int().min(1).max(200).optional().describe('返回节点上限，默认 50，最大 200'),
        offset: z.number().int().min(0).optional().describe('分页偏移，默认 0'),
        includeUrl: z.boolean().optional().describe('是否返回完整节点 URI，默认 false（脱敏）'),
        applyTransform: z.boolean().optional().describe('是否应用过滤/前缀等转换规则'),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool(async ({
      profileId,
      subscriptionId,
      url,
      keyword,
      protocol,
      limit = 50,
      offset = 0,
      includeUrl = false,
      applyTransform,
    }) => {
      if (!profileId && !subscriptionId && !url) {
        throw new Error('请至少提供 profileId、subscriptionId 或 url 中的一个参数');
      }

      const payload = {};
      if (profileId) payload.profileId = profileId;
      if (subscriptionId) payload.subscriptionId = subscriptionId;
      if (url) payload.url = url;
      if (applyTransform !== undefined) payload.applyTransform = applyTransform;

      const res = await client.getSubscriptionNodes(payload);
      if (res?.success === false) {
        throw new Error(res.error || '获取节点列表失败');
      }

      const allNodes = Array.isArray(res?.nodes) ? res.nodes : [];
      const kw = keyword ? keyword.trim().toLowerCase() : '';
      const proto = protocol ? protocol.trim().toLowerCase() : '';

      const filtered = allNodes.filter(node => {
        if (kw && !String(node.name || '').toLowerCase().includes(kw)) return false;
        if (proto && String(node.protocol || '').toLowerCase() !== proto) return false;
        return true;
      });

      const paged = filtered.slice(offset, offset + limit).map(node => ({
        name: node.name,
        protocol: node.protocol,
        region: node.region,
        ...(node.url ? { url: includeUrl ? node.url : redactUrl(node.url) } : {}),
      }));

      return jsonResult({
        success: true,
        totalRawNodes: res?.totalCount ?? allNodes.length,
        filteredCount: filtered.length,
        returnedCount: paged.length,
        offset,
        limit,
        stats: res?.stats || null,
        subscriptions: (res?.subscriptions || []).map(s => ({
          name: s.subscriptionName || s.name,
          success: s.success,
          nodeCount: s.nodes?.length ?? s.nodeCount ?? 0,
          error: s.error || null,
        })),
        nodes: paged,
      });
    })
  );

  // 14. misub_get_settings
  server.registerTool(
    'misub_get_settings',
    {
      description: '读取 MiSub 全局系统设置（默认对 BotToken 等敏感字段脱敏）。',
      inputSchema: {
        includeSecrets: z.boolean().optional().describe('是否返回未脱敏的 BotToken 等字段，默认 false'),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool(async ({ includeSecrets = false }) => {
      const settings = await client.getSettings();
      const output = { ...settings };
      if (!includeSecrets) {
        if (output.BotToken) output.BotToken = '***';
        if (output.botToken) output.botToken = '***';
      }
      return jsonResult({ success: true, settings: output });
    })
  );

  // 15. misub_update_settings
  server.registerTool(
    'misub_update_settings',
    {
      description: '增量更新 MiSub 全局设置（如 FileName、mytoken、profileToken、NotifyThresholdDays 等，禁止修改密码）。',
      inputSchema: {
        settings: z.record(z.any()).describe('要合并更新的设置键值对'),
      },
    },
    wrapTool(async ({ settings }) => {
      const forbiddenKeys = ['password', 'adminPassword', 'newPassword', 'oldPassword'];
      for (const key of Object.keys(settings || {})) {
        if (forbiddenKeys.includes(key)) {
          throw new Error(`出于安全限制，MCP 不支持通过设置接口修改 "${key}"，请在 MiSub Web 后台手动修改管理员密码`);
        }
      }

      const res = await client.saveSettings(settings);
      return jsonResult({
        success: res?.success !== false,
        result: res,
      });
    })
  );

  // 16. misub_system_status
  server.registerTool(
    'misub_system_status',
    {
      description: '查看 MiSub 系统运行状态、存储信息、定时同步（Cron）配置与最近访问/运行日志。',
      inputSchema: {
        includeLogs: z.boolean().optional().describe('是否附带最近日志，默认 true'),
        logLimit: z.number().int().min(1).max(100).optional().describe('返回日志条数，默认 20'),
      },
      annotations: { readOnlyHint: true },
    },
    wrapTool(async ({ includeLogs = true, logLimit = 20 }) => {
      const [systemInfo, cronStatus, logsRes] = await Promise.all([
        client.getSystemInfo().catch(err => ({ error: err.message })),
        client.getCronStatus().catch(err => ({ error: err.message })),
        includeLogs ? client.getLogs().catch(err => ({ error: err.message })) : Promise.resolve(null),
      ]);

      let logs = null;
      if (includeLogs && logsRes) {
        if (Array.isArray(logsRes.data)) {
          logs = logsRes.data.slice(0, logLimit);
        } else if (Array.isArray(logsRes)) {
          logs = logsRes.slice(0, logLimit);
        } else {
          logs = logsRes;
        }
      }

      return jsonResult({
        success: true,
        systemInfo: systemInfo?.systemInfo || systemInfo,
        cronStatus,
        ...(includeLogs ? { logs } : {}),
      });
    })
  );

  // 17. misub_trigger_cron
  server.registerTool(
    'misub_trigger_cron',
    {
      description: '手动触发一次 MiSub 定时任务（同步订阅并检查到期/流量告警通知）。',
    },
    wrapTool(async () => {
      const result = await client.triggerCron();
      return jsonResult({ success: true, result });
    })
  );

  // 18. misub_export_backup
  server.registerTool(
    'misub_export_backup',
    {
      description: '导出 MiSub 订阅、订阅组与设置备份；传入 saveToFile 可直接保存到本地 JSON 文件。',
      inputSchema: {
        includeSubscriptions: z.boolean().optional().describe('是否包含订阅与手动节点，默认 true'),
        includeProfiles: z.boolean().optional().describe('是否包含订阅组，默认 true'),
        includeSettings: z.boolean().optional().describe('是否包含系统设置，默认 false'),
        saveToFile: z.string().optional().describe('可选本地保存文件路径；传入后将写入文件并返回元数据'),
      },
    },
    wrapTool(async ({
      includeSubscriptions = true,
      includeProfiles = true,
      includeSettings = false,
      saveToFile,
    }) => {
      const res = await client.exportData({
        includeSubscriptions,
        includeProfiles,
        includeSettings,
      });

      const exportData = res?.exportData ? structuredClone(res.exportData) : { data: {} };
      if (!exportData.data || typeof exportData.data !== 'object') {
        exportData.data = {};
      }

      // MiSub 上游 /api/system/export 在 D1 行级存储下可能返回空数组，自动用 /api/data 兜底补全
      let usedFallback = false;
      const needSubsFallback = includeSubscriptions && (!Array.isArray(exportData.data.subscriptions) || exportData.data.subscriptions.length === 0);
      const needProfilesFallback = includeProfiles && (!Array.isArray(exportData.data.profiles) || exportData.data.profiles.length === 0);
      if (needSubsFallback || needProfilesFallback) {
        const liveData = await client.getData();
        if (needSubsFallback && Array.isArray(liveData?.misubs) && liveData.misubs.length > 0) {
          exportData.data.subscriptions = liveData.misubs;
          usedFallback = true;
        }
        if (needProfilesFallback && Array.isArray(liveData?.profiles) && liveData.profiles.length > 0) {
          exportData.data.profiles = liveData.profiles;
          usedFallback = true;
        }
      }
      if (includeSettings && (!exportData.data.settings || Object.keys(exportData.data.settings).length === 0)) {
        const liveSettings = await client.getSettings();
        if (liveSettings && Object.keys(liveSettings).length > 0) {
          exportData.data.settings = liveSettings;
          usedFallback = true;
        }
      }

      const metadata = {
        ...(res?.metadata || {}),
        subscriptionsCount: exportData.data.subscriptions?.length ?? res?.metadata?.subscriptionsCount ?? 0,
        profilesCount: exportData.data.profiles?.length ?? res?.metadata?.profilesCount ?? 0,
        settingsCount: Object.keys(exportData.data.settings || {}).length,
        size: JSON.stringify(exportData).length,
        ...(usedFallback ? { source: 'api-data-fallback' } : {}),
      };

      if (saveToFile) {
        const resolvedPath = path.resolve(saveToFile);
        await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
        await fs.writeFile(resolvedPath, JSON.stringify(exportData, null, 2), 'utf8');
        return jsonResult({
          success: true,
          savedTo: resolvedPath,
          metadata,
        });
      }

      return jsonResult({
        success: true,
        metadata,
        exportData,
      });
    })
  );
}
