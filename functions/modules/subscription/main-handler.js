import { isRemoteSubscriptionEntry } from '../../../src/shared/source-entry.js';
import { StorageFactory } from '../../storage-adapter.js';
import { migrateConfigSettings, migrateProfileIds, base64EncodeUtf8 } from '../utils.js';
import { generateCombinedNodeList } from '../../services/subscription-service.js';
import { sendEnhancedTgNotification, tgEscape } from '../notifications.js';
import { KV_KEY_SUBS, KV_KEY_PROFILES, KV_KEY_SETTINGS, DEFAULT_SETTINGS as defaultSettings } from '../config.js';
import { createDisguiseResponse } from '../disguise-page.js';
import { generateCacheKey, setCache, createNodeCacheSignature, createCacheHeaders } from '../../services/node-cache-service.js';
import { resolveRequestContext } from './request-context.js';
import { resolveNodeListWithCache } from './cache-manager.js';
import { ProcessorService } from '../../services/processor-service.js';
import { logAccessSuccess, shouldSkipLogging as shouldSkipAccessLog } from './access-logger.js';
import { isBrowserAgent, determineTargetFormat, determineUriClient, isMetaCore } from './user-agent-utils.js';
import { authMiddleware } from '../auth-middleware.js';
import { getBuiltinTemplate } from './builtin-template-registry.js';
import { prepareUriSubscription } from './uri-export.js';
import { filterSubscriptionExportProtocols } from './export-protocol-policy.js';
import yaml from 'js-yaml';

const PROFILE_DOWNLOAD_COUNT_PREFIX = 'misub_profile_download_count_';

function getProfileDownloadCountKey(profile) {
    return `${PROFILE_DOWNLOAD_COUNT_PREFIX}${profile.customId || profile.id}`;
}

export function extractProxySectionFromBuiltin(content, targetFormat) {
    if (typeof content !== 'string' || content.trim() === '') return '';

    if (targetFormat === 'clash') {
        try {
            const proxies = yaml.load(content)?.proxies;
            return Array.isArray(proxies) ? yaml.dump(proxies, { lineWidth: -1, noRefs: true }).trim() : '';
        } catch { return ''; }
    }

    return '';
}

export function buildManagedConfigUrl(requestUrl) {
    const managedUrl = new URL(requestUrl);
    managedUrl.searchParams.delete('refresh');
    managedUrl.searchParams.delete('nocache');
    return managedUrl.toString();
}

export function resolveTemplateUrl(mode, value, fallbackUrl = '') {
    const normalizedMode = typeof mode === 'string' ? mode.trim().toLowerCase() : '';
    const normalizedValue = typeof value === 'string' ? value.trim() : '';
    const normalizedFallback = typeof fallbackUrl === 'string' ? fallbackUrl.trim() : '';

    if (normalizedMode === 'builtin') return '';
    if (normalizedMode === 'global') return normalizedFallback;
    if (normalizedMode === 'preset' || normalizedMode === 'custom') return normalizedValue;

    return normalizedValue;
}

export function resolveTemplateSource(value) {
    const normalizedValue = typeof value === 'string' ? value.trim() : '';
    if (!normalizedValue) return { kind: 'none', value: '' };
    if (normalizedValue.startsWith('builtin:')) {
        return { kind: 'builtin', value: normalizedValue.slice('builtin:'.length) };
    }
    return { kind: 'remote', value: normalizedValue };
}

export function resolveBuiltinEngineFlags(config = {}) {
    return {
        shouldSkipCertificateVerify: Boolean(config.builtinSkipCertVerify),
        shouldEnableUdp: Boolean(config.builtinEnableUdp)
    };
}

export function resolveBuiltinRequestOptions({ searchParams, userAgent = '' } = {}) {
    return {
        userAgent,
        searchParams: searchParams || new URLSearchParams('')
    };
}

export function buildSubscriptionUserInfo(targetMisubs) {
    const number = value => Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : 0;
    const totals = targetMisubs.reduce((acc, sub) => {
        if (sub.enabled && sub.userInfo) {
            for (const key of ['upload', 'download', 'total']) acc[key] += number(sub.userInfo[key]);
            acc.expire = Math.max(acc.expire, number(sub.userInfo.expire));
        }
        return acc;
    }, { upload: 0, download: 0, total: 0, expire: 0 });
    return totals.total > 0
        ? `upload=${totals.upload}; download=${totals.download}; total=${totals.total}; expire=${totals.expire}`
        : null;
}

/**
 * 处理MiSub订阅请求
 * @param {Object} context - Cloudflare上下文
 * @returns {Promise<Response>} HTTP响应
 */
export async function handleMisubRequest(context) {
    const { request, env } = context;
    const url = new URL(request.url);
    const userAgentHeader = request.headers.get('User-Agent') || "Unknown";

    console.log(`\n[MiSub Request] ${request.method} ${url.pathname}${url.search}`);
    console.log(`[MiSub UA] ${userAgentHeader}`);

    const storageAdapter = StorageFactory.createAdapter(env, await StorageFactory.getStorageType(env));
    context.storage = storageAdapter;
    const [settingsData, allMisubs, allProfiles] = await Promise.all([
        storageAdapter.get(KV_KEY_SETTINGS),
        storageAdapter.getAllSubscriptions(),
        storageAdapter.getAllProfiles()
    ]);
    const settings = settingsData || {};

    // 自动迁移旧版 profile ID（去除 'profile_' 前缀）
    if (migrateProfileIds(allProfiles)) {
        storageAdapter.put(KV_KEY_PROFILES, allProfiles).catch(err =>
            console.error('[Migration] Failed to persist migrated profile IDs:', err)
        );
    }
    // 关键：我们在这里定义了 `config`，后续都应该使用它
    const config = migrateConfigSettings({ ...defaultSettings, ...settings });
    context.accessLogPersistenceMode = config.accessLogPersistenceMode || 'light';

    // [Subconverter API] 提取 URL 控制参数，用于覆盖默认设置
    const urlInclude = url.searchParams.get('include');
    const urlExclude = url.searchParams.get('exclude');
    const urlRename = url.searchParams.get('rename');
    const urlEmoji = url.searchParams.get('emoji'); // true/false
    const urlUdp = url.searchParams.get('udp');     // true/false
    const urlTfo = url.searchParams.get('tfo');     // true/false
    const urlScv = url.searchParams.get('scv');     // true/false (skip-cert-verify)
    const urlList = url.searchParams.get('list') === 'true';

    const isBrowser = isBrowserAgent(userAgentHeader);

    console.log(`[MiSub Logic] isBrowser: ${isBrowser}, Disguise: ${config.disguise?.enabled}`);

    const isAuthenticated = await authMiddleware(request, env);

    if (config.disguise?.enabled && isBrowser && !url.searchParams.has('callback_token') && !isAuthenticated) {
        // [Smart Camouflage]
        // If disguise is enabled and it's a browser request (not a known client),
        // show the disguise page unless the user is authenticated.
        return createDisguiseResponse(config.disguise, request.url);
    }

    context.url = url; // [核心修复] 将 url 挂载到 context，确保后续服务能获取到 debug 参数
    const { token, profileIdentifier } = resolveRequestContext(url, config, allProfiles);

    console.log(`[MiSub Parse] Token: ${token}, Profile: ${profileIdentifier}`);
    const shouldSkipLogging = shouldSkipAccessLog(userAgentHeader);

    let targetMisubs;
    let subName = config.FileName;
    let isProfileExpired = false; // Moved declaration here

    const DEFAULT_EXPIRED_NODE = `trojan://00000000-0000-0000-0000-000000000000@127.0.0.1:443#${encodeURIComponent('您的订阅已失效')}`;

    let currentProfile = null;

    if (profileIdentifier) {
        // [修正] 使用 config 變量
        if (!token || token !== config.profileToken) {
            return new Response('Invalid Profile Token', { status: 403 });
        }
        currentProfile = allProfiles.find(p => (p.customId && p.customId === profileIdentifier) || p.id === profileIdentifier);
        const profile = currentProfile;
        if (profile && profile.enabled) {
            // Check if the profile has an expiration date and if it's expired
            if (profile.expiresAt) {
                const expiryDate = new Date(profile.expiresAt);
                const now = new Date();
                if (now >= expiryDate) {
                    isProfileExpired = true;
                }
            }

            if (isProfileExpired) {
                subName = profile.name; // Still use profile name for filename
                targetMisubs = [{ id: 'expired-node', url: DEFAULT_EXPIRED_NODE, name: '您的订阅已到期', isExpiredNode: true }]; // Set expired node as the only targetMisub
            } else {
                subName = profile.name;
                targetMisubs = [];
                const relatedIds = [
                    ...(Array.isArray(profile.subscriptions) ? profile.subscriptions.map(item => item && typeof item === 'object' ? item.id : item) : []),
                    ...(Array.isArray(profile.manualNodes) ? profile.manualNodes : [])
                ].filter(Boolean);
                const relatedSubs = typeof storageAdapter.getSubscriptionsByIds === 'function'
                    ? await storageAdapter.getSubscriptionsByIds(Array.from(new Set(relatedIds)))
                    : allMisubs;
                const misubMap = new Map(relatedSubs.map(item => [item.id, item]));

                // 1. Add subscriptions in order defined by profile
                const profileSubIds = profile.subscriptions || [];
                if (Array.isArray(profileSubIds)) {
                    profileSubIds.forEach(item => {
                        // 支持两种格式：纯字符串 ID 或 带有覆盖配置的对象 { id, exclude, operators, ... }
                        const isObject = item && typeof item === 'object';
                        const id = isObject ? item.id : item;
                        
                        const baseSub = misubMap.get(id);
                        if (baseSub && baseSub.enabled && isRemoteSubscriptionEntry(baseSub)) {
                            // 如果是对象，则合并覆盖配置（Profile 级别的设置优先级更高）
                            const sub = isObject ? { ...baseSub, ...item } : baseSub;
                            targetMisubs.push(sub);
                        }
                    });
                }

                // 2. Add manual nodes in order defined by profile
                const profileNodeIds = profile.manualNodes || [];
                if (Array.isArray(profileNodeIds)) {
                    profileNodeIds.forEach(id => {
                        const node = misubMap.get(id);
                        if (node && node.enabled && typeof node.url === 'string' && !isRemoteSubscriptionEntry(node)) {
                            targetMisubs.push(node);
                        }
                    });
                }
            }
            // [新增] 增加订阅组下载计数
            // 仅在非回调请求时及非内部请求时增加计数(避免重复计数)
            // 且仅当开启访问日志时才计数
            if (!url.searchParams.has('callback_token') && !shouldSkipLogging && config.enableAccessLog) {
                try {
                    const downloadCountKey = getProfileDownloadCountKey(profile);
                    const currentCount = Number(await storageAdapter.get(downloadCountKey)) || 0;
                    context.waitUntil(
                        storageAdapter.put(downloadCountKey, currentCount + 1)
                            .catch(err => console.error('[Download Count] Failed to update:', err))
                    );

                } catch (err) {
                    // 计数失败不影响订阅服务
                    console.error('[Download Count] Error:', err);
                }
            }
        } else {
            return new Response('Profile not found or disabled', { status: 404 });
        }
    } else {
        // [修正] 使用 config 變量
        if (!token || token !== config.mytoken) {
            return new Response('Invalid Token', { status: 403 });
        }
        targetMisubs = allMisubs.filter(s => s.enabled);
    }

    const targetFormat = determineTargetFormat(userAgentHeader, url.searchParams);
    const uriTarget = determineUriClient(userAgentHeader, url.searchParams);
    if (targetFormat === 'unsupported') {
        return new Response('不再支持此订阅格式。可用格式：Clash / Mihomo、v2ray、小火箭。', {
            status: 406,
            headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
        });
    }

    // [Access Log] Record access log and stats if enabled
    if (!url.searchParams.has('callback_token') && !shouldSkipLogging && config.enableAccessLog) {
        // [Log Deduplication]
        // Removed the premature LogService.addLog here.
        // We will pass the log metadata to generateCombinedNodeList (or log manually for cache hits)
        // to ensure we have the correct stats and avoid duplicates.
    }

    const { shouldSkipCertificateVerify, shouldEnableUdp } = resolveBuiltinEngineFlags(config);

    const globalTemplateUrl = config.externalTemplateEnabled === true
        ? resolveTemplateUrl('custom', config.transformConfig, '')
        : '';
    const templateUrl = currentProfile
        ? resolveTemplateUrl(currentProfile.transformConfigMode, currentProfile.transformConfig, globalTemplateUrl)
        : globalTemplateUrl;
    const templateSource = resolveTemplateSource(templateUrl);

    // [逻辑统一] 规则等级：URL 参数 > 订阅组设置 > 全局设置 > 默认值 (std)
    // [重要变更] 如果使用了远程自定义配置 (templateSource.kind === 'remote')，则完全禁用内置等级 (强制为 none)
    const resolvedProfileLevel = currentProfile?.ruleLevel || currentProfile?.clashRuleLevel || '';
    const resolvedGlobalLevel = 'base';
    
    let ruleLevel;
    if (templateSource.kind === 'remote') {
        ruleLevel = 'none';
    } else {
        ruleLevel = url.searchParams.get('level') || url.searchParams.get('ruleLevel') || resolvedProfileLevel || resolvedGlobalLevel;
    }

    // === 缓存机制：快速响应客户端请求 ===
    const cacheKey = generateCacheKey(
        profileIdentifier ? 'profile' : 'token',
        profileIdentifier || token
    );
    const cacheSignature = isProfileExpired ? undefined : await createNodeCacheSignature({
        config, profile: currentProfile, sources: targetMisubs, userAgent: userAgentHeader,
        include: urlInclude, exclude: urlExclude, rename: urlRename, emoji: urlEmoji, ruleLevel
    });

    // 检查是否强制刷新（通过 URL 参数）
    const forceRefresh = url.searchParams.has('refresh') || url.searchParams.has('nocache') || url.searchParams.has('debug');

    // 定义刷新函数（用于后台刷新）
    const refreshNodes = async (isBackground = false) => {
        const isDebugToken = (token === 'b0b422857bb46aba65da8234c84f38c6');
        // 组合节点列表
        // 传递 context 对象以获取请求信息用于日志记录
        context.startTime = Date.now();

        // Prepare log metadata to pass down
        const clientIp = request.headers.get('CF-Connecting-IP')
            || request.headers.get('X-Real-IP')
            || request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim()
            || 'N/A';
        const country = request.headers.get('CF-IPCountry') || 'N/A';
        const domain = url.hostname;

        context.logMetadata = {
            clientIp,
            geoInfo: { country, city: request.cf?.city, isp: request.cf?.asOrganization, asn: request.cf?.asn },
            format: targetFormat,
            token: profileIdentifier ? (profileIdentifier) : token,
            type: profileIdentifier ? 'profile' : 'token',
            domain
        };

        const activeProfile = profileIdentifier ? allProfiles.find(p => (p.customId && p.customId === profileIdentifier) || p.id === profileIdentifier) : null;

        // 设置优先级：订阅组设置 > 全局设置 > 内置默认值
        // prefixSettings 回退逻辑
        const profilePrefixSettings = activeProfile?.prefixSettings || null;
        const effectivePrefixSettings = {
            enableManualNodes: true,
            enableSubscriptions: true,
            manualNodePrefix: ''
        };

        if (profilePrefixSettings && typeof profilePrefixSettings === 'object') {
            if (profilePrefixSettings.enableManualNodes !== null && profilePrefixSettings.enableManualNodes !== undefined) {
                effectivePrefixSettings.enableManualNodes = profilePrefixSettings.enableManualNodes;
            }
            if (profilePrefixSettings.enableSubscriptions !== null && profilePrefixSettings.enableSubscriptions !== undefined) {
                effectivePrefixSettings.enableSubscriptions = profilePrefixSettings.enableSubscriptions;
            }
            if (profilePrefixSettings.manualNodePrefix && profilePrefixSettings.manualNodePrefix.trim() !== '') {
                effectivePrefixSettings.manualNodePrefix = profilePrefixSettings.manualNodePrefix;
            }
        }

        // nodeTransform 回退逻辑
        const globalNodeTransformPresets = Array.isArray(config.nodeTransformPresets) ? config.nodeTransformPresets : [];
        const profileNodeTransform = activeProfile?.nodeTransform ?? null;
        const profileNodeTransformPresetId = activeProfile?.nodeTransformPresetId || '';
        const profilePresetNodeTransform = profileNodeTransformPresetId
            ? (globalNodeTransformPresets.find(item => item?.id === profileNodeTransformPresetId)?.config || null)
            : null;
        const hasProfileNodeTransform =
            profileNodeTransform && Object.keys(profileNodeTransform).length > 0;

        // nodeTransform 使用整体覆盖逻辑
        const effectiveNodeTransform = hasProfileNodeTransform
            ? profileNodeTransform
            : profilePresetNodeTransform
            || {};

        const generationSettings = {
            ...effectivePrefixSettings,
            nodeTransform: { ...effectiveNodeTransform },
            name: subName,
            operators: Array.isArray(activeProfile?.operators) ? [...activeProfile.operators] : [],
            exclude: urlExclude ?? activeProfile?.exclude,
            include: urlInclude ?? activeProfile?.include,
            // [Issue #345] 透传 emoji 开关到内置生成器
            addFlagEmoji: effectiveNodeTransform.addFlagEmoji
        };

        // [Subconverter API] 动态注入更名算子 (rename=old@new|A@B)
        if (urlRename) {
            const renameGroups = urlRename.split('|');
            renameGroups.forEach(group => {
                const [regex, replace] = group.split('@');
                if (regex) {
                    generationSettings.operators.push({
                        type: 'rename',
                        enabled: true,
                        params: {
                            regex: {
                                enabled: true,
                                rules: [{
                                    pattern: regex,
                                    replacement: replace || '',
                                    flags: 'gi'
                                }]
                            }
                        }
                    });
                }
            });
        }

        // [Subconverter API] 控制 Emoji 注入
        if (urlEmoji === 'false') {
            generationSettings.nodeTransform.addFlagEmoji = false;
            generationSettings.nodeTransform.removeFlagEmoji = true;
        } else if (urlEmoji === 'true') {
            generationSettings.nodeTransform.addFlagEmoji = true;
        }

        const freshNodes = await generateCombinedNodeList(
            context, // 传入完整 context
            { ...config, enableAccessLog: false }, // [Deferred Logging] Disable service-side logging, we will log manually in handler
            userAgentHeader,
            targetMisubs,
            '',
            {
                ...generationSettings,
                // [强制透传] 确保 ruleLevel 在订阅组内能够生效
                ruleLevel: ruleLevel || generationSettings.ruleLevel
            }
        );
        const sourceNames = targetMisubs
            .filter(isRemoteSubscriptionEntry)
            .map(s => s.name || s.url);
        await setCache(storageAdapter, cacheKey, freshNodes, sourceNames, { signature: cacheSignature, allowEmpty: true });
        return freshNodes;
    };

    // Expiry is checked before any cache lookup for every format. Never return
    // or refresh real cached nodes for a profile which has already expired.
    const { combinedNodeList: unfilteredNodeList, cacheHeaders } = isProfileExpired ? {
        combinedNodeList: DEFAULT_EXPIRED_NODE + '\n',
        cacheHeaders: createCacheHeaders('BYPASS', 1)
    } : await resolveNodeListWithCache({
        storageAdapter,
        cacheKey,
        cacheSignature,
        forceRefresh,
        refreshNodes,
        context,
        targetMisubsCount: targetMisubs.length
    });

    const combinedNodeList = filterSubscriptionExportProtocols(unfilteredNodeList);
    if (combinedNodeList !== unfilteredNodeList) {
        cacheHeaders['X-Node-Count'] = String(combinedNodeList.split('\n').filter(line => line.trim()).length);
    }

    console.log(`[MiSub Nodes] Count/Length: ${combinedNodeList ? combinedNodeList.length : 0}`);

    const domain = url.hostname;
    const userInfoHeader = buildSubscriptionUserInfo(targetMisubs);
    const subscriptionHeaders = userInfoHeader ? {
        'Subscription-Userinfo': userInfoHeader,
        'Profile-Update-Interval': String(config.UpdateInterval || 24)
    } : {};

    // The diagnostic plain node list is not a separate client format.
    if (targetFormat === 'nodes') {
        const contentToReturn = isProfileExpired ? (DEFAULT_EXPIRED_NODE + '\n') : combinedNodeList;
        return new Response(contentToReturn, { 
            headers: { 
                "Content-Type": "text/plain; charset=utf-8", 
                'Cache-Control': 'no-store, no-cache',
                ...cacheHeaders,
                ...subscriptionHeaders,
                'X-MiSub-Mode': 'node-export-plain'
            } 
        });
    }

    if (targetFormat === 'base64') {
        let contentToEncode;
        if (isProfileExpired) {
            contentToEncode = DEFAULT_EXPIRED_NODE + '\n';
        } else {
            contentToEncode = combinedNodeList;
        }
        const headers = { "Content-Type": "text/plain; charset=utf-8", 'Cache-Control': 'no-store, no-cache', ...subscriptionHeaders };
        Object.entries(cacheHeaders).forEach(([key, value]) => {
            headers[key] = value;
        });

        // [Deferred Logging] Log Success for Base64 (Direct Return)
        if (!url.searchParams.has('callback_token') && !shouldSkipLogging) {
            // 发送 Telegram 通知（独立于访问日志开关，只需配置 BotToken 和 ChatID）
            const clientIp = request.headers.get('CF-Connecting-IP')
                || request.headers.get('X-Real-IP')
                || request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim()
                || 'N/A';
            context.waitUntil(
                sendEnhancedTgNotification(
                    config,
                    '🛰️ <b>订阅被访问</b>',
                    clientIp,
                    `<b>域名:</b> <code>${tgEscape(domain)}</code>\n<b>客户端:</b> <code>${tgEscape(userAgentHeader)}</code>\n<b>请求格式:</b> <code>${tgEscape(targetFormat)}</code>\n<b>订阅组:</b> <code>${tgEscape(subName)}</code>`
                )
            );

            // 访问日志（需要 enableAccessLog 开关）
            if (config.enableAccessLog) {
                logAccessSuccess({
                    context,
                    env,
                    request,
                    userAgentHeader,
                    targetFormat,
                    token,
                    profileIdentifier,
                    subName,
                    domain
                });
            }
        }

        const prepared = prepareUriSubscription(contentToEncode, { target: uriTarget });
        Object.assign(headers, prepared.headers);
        return new Response(prepared.rejected ? prepared.error : base64EncodeUtf8(prepared.content), {
            status: prepared.rejected ? 406 : 200, headers
        });
    }


    // [Subconverter API] URL 参数优先级高于全局/Profile 设置
    const finalSkipCertVerify = urlScv !== null ? (urlScv === 'true' || urlScv === '1') : (shouldSkipCertificateVerify ? true : undefined);
    const finalEnableUdp = urlUdp !== null ? (urlUdp === 'true' || urlUdp === '1') : shouldEnableUdp;
    const finalEnableTfo = urlTfo === null ? undefined : (urlTfo === 'true' || urlTfo === '1');

    const builtinOptions = {
        ...resolveBuiltinRequestOptions({ searchParams: url.searchParams, userAgent: userAgentHeader }),
        fileName: subName,
        managedConfigUrl: '',
        interval: config.UpdateInterval || 86400,
        skipCertVerify: finalSkipCertVerify,
        enableUdp: finalEnableUdp,
        enableTfo: finalEnableTfo,
        // Names have already passed the configured emoji/rename pipeline.
        addFlagEmoji: false,
        uriTarget,
        ruleLevel: ruleLevel, // 统一后的规则等级
        isMeta: isMetaCore(userAgentHeader, url.searchParams)
    };

    const managedConfigUrl = buildManagedConfigUrl(request.url);

    if (targetFormat === 'clash') {
        try {
            let { content: finalContent, contentType, headers: resultHeaders, status = 200 } = await ProcessorService.renderOutput({
                targetFormat,
                combinedNodeList,
                subName,
                config,
                builtinOptions,
                templateSource,
                managedConfigUrl,
                storageAdapter,
                userInfoHeader
            });

            if (contentType?.includes('yaml')) {
                const renderedProxies = yaml.load(finalContent)?.proxies;
                if (Array.isArray(renderedProxies)) cacheHeaders['X-Node-Count'] = String(renderedProxies.length);
            }

            // [Subconverter API] 处理 list=true 逻辑：仅输出节点片段
            if (urlList) {
                const extracted = extractProxySectionFromBuiltin(finalContent, targetFormat);
                if (extracted) {
                    finalContent = extracted;
                    contentType = 'text/plain; charset=utf-8';
                }
            }

            // [RFC 6266 / RFC 5987] Standardized Content-Disposition
            // filename: ASCII-only fallback, filename*: UTF-8 encoded
            const asciiSubName = subName.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '\\"');
            const encodedSubName = encodeURIComponent(subName).replace(/'/g, "%27").replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/\*/g, "%2A");
            
            const responseHeaders = new Headers({
                "Content-Disposition": `attachment; filename="${asciiSubName}"; filename*=utf-8''${encodedSubName}`,
                'Content-Type': contentType || 'text/plain; charset=utf-8',
                'Cache-Control': 'no-store, no-cache',
                'X-MiSub-Mode': `builtin-${targetFormat}`,
                'Access-Control-Allow-Origin': '*'
            });

            Object.entries(subscriptionHeaders).forEach(([key, value]) => responseHeaders.set(key, value));

            Object.entries(cacheHeaders).forEach(([key, value]) => responseHeaders.set(key, value));
            Object.entries(resultHeaders).forEach(([k, v]) => responseHeaders.set(k, v));

            if (!url.searchParams.has('callback_token') && !shouldSkipLogging) {
                const clientIp = request.headers.get('CF-Connecting-IP')
                    || request.headers.get('X-Real-IP')
                    || request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim()
                    || 'N/A';
                context.waitUntil(
                    sendEnhancedTgNotification(
                        config,
                        '🛰️ <b>订阅被访问</b> (内置转换)',
                        clientIp,
                        `<b>域名:</b> <code>${tgEscape(domain)}</code>\n<b>客户端:</b> <code>${tgEscape(userAgentHeader)}</code>\n<b>请求格式:</b> <code>${tgEscape(targetFormat)}</code>\n<b>订阅组:</b> <code>${tgEscape(subName)}</code>`
                    )
                );

                if (config.enableAccessLog) {
                    logAccessSuccess({
                        context,
                        env,
                        request,
                        userAgentHeader,
                        targetFormat: `builtin-${targetFormat}`,
                        token,
                        profileIdentifier,
                        subName,
                        domain
                    });
                }
            }

            return new Response(finalContent || '', { status, headers: responseHeaders });

        } catch (e) {
            console.error(`[Builtin${targetFormat}] Generation failed:`, e);
        }
    }

    const base64Headers = { "Content-Type": "text/plain; charset=utf-8", 'Cache-Control': 'no-store, no-cache', ...subscriptionHeaders };
    Object.entries(cacheHeaders).forEach(([key, value]) => {
        base64Headers[key] = value;
    });

    const prepared = prepareUriSubscription(combinedNodeList, { target: uriTarget });
    Object.assign(base64Headers, prepared.headers);
    return new Response(prepared.rejected ? prepared.error : base64EncodeUtf8(prepared.content), {
        status: prepared.rejected ? 406 : 200, headers: base64Headers
    });
}
