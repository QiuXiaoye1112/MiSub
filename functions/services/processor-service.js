/**
 * MiSub Core Processing Service
 * Handles the logic of: Profile Resolving -> Node Fetching -> Transformation Pipeline -> Response Rendering
 */

import { generateCombinedNodeList } from './subscription-service.js';
import { transformBuiltinSubscription } from '../modules/subscription/transformer-factory.js';
import { renderClashFromIniTemplate } from '../modules/subscription/template-pipeline.js';
import { getBuiltinTemplate } from '../modules/subscription/builtin-template-registry.js';
import { fetchTransformTemplate } from '../modules/subscription/transform-template-cache.js';
import { base64EncodeUtf8 } from '../modules/utils.js';
import { prepareUriSubscription } from '../modules/subscription/uri-export.js';

function getTemplateExtension(templateUrl) {
    const raw = typeof templateUrl === 'string' ? templateUrl.trim() : '';
    if (!raw) return '';

    try {
        const parsed = new URL(raw);
        return parsed.pathname.split('/').pop()?.split('.').pop()?.toLowerCase() || '';
    } catch {
        const cleanPath = raw.split('#')[0].split('?')[0];
        return cleanPath.split('/').pop()?.split('.').pop()?.toLowerCase() || '';
    }
}

function renderUriSubscription(nodeList, target, userInfoHeader) {
    const prepared = prepareUriSubscription(nodeList, { target });
    return {
        content: prepared.rejected ? prepared.error : base64EncodeUtf8(prepared.content),
        contentType: 'text/plain; charset=utf-8',
        status: prepared.rejected ? 406 : 200,
        headers: { ...(userInfoHeader ? { 'Subscription-Userinfo': userInfoHeader } : {}), ...prepared.headers }
    };
}

export function isIniTemplateSource(templateSource, builtinTemplateEntry = null) {
    if (builtinTemplateEntry?.format === 'ini') return true;
    return getTemplateExtension(templateSource?.value) === 'ini';
}

export class ProcessorService {
    /**
     * Generate nodes based on target format and configuration
     * @param {Object} context 
     * @param {Object} config 
     * @param {Object} params 
     */
    static async processNodes(context, config, params) {
        const { 
            userAgent, 
            targetMisubs, 
            prependedContent, 
            generationSettings, 
            isDebugToken, 
            shouldSkipCertVerify 
        } = params;

        // 1. Fetch and combine nodes
        const combinedNodeList = await generateCombinedNodeList(
            context,
            { ...config, enableAccessLog: false },
            userAgent,
            targetMisubs,
            prependedContent,
            generationSettings,
            isDebugToken,
            shouldSkipCertVerify
        );

        return combinedNodeList;
    }

    /**
     * Render the combined node list into the final format
     * @param {Object} options 
     */
    static async renderOutput(options) {
        const {
            targetFormat,
            combinedNodeList,
            subName,
            config,
            builtinOptions = {},
            templateSource = { kind: 'none', value: '' },
            managedConfigUrl,
            storageAdapter,
            userInfoHeader
        } = options || {};

        // Check for Base64 (simplest case)
        if (targetFormat === 'base64') {
            return renderUriSubscription(combinedNodeList, builtinOptions.uriTarget, userInfoHeader);
        }

        // Handle built-in generation with optional templates
        const builtinProxyContent = transformBuiltinSubscription(combinedNodeList, targetFormat, {
            ...builtinOptions,
            managedConfigUrl
        });

        if (!builtinProxyContent) {
            // Fallback to raw Base64 if generator fails
            return renderUriSubscription(combinedNodeList, builtinOptions.uriTarget, userInfoHeader);
        }

        let finalContent = builtinProxyContent;
        let contentType = 'text/plain; charset=utf-8';
        const headers = userInfoHeader ? { 'Subscription-Userinfo': userInfoHeader } : {};

        const builtinTemplateEntry = templateSource.kind === 'builtin' ? getBuiltinTemplate(templateSource.value) : null;
        const remoteTemplateUrl = templateSource.kind === 'remote' ? templateSource.value : '';

        if (builtinTemplateEntry || remoteTemplateUrl) {
            const templateText = builtinTemplateEntry?.content || await fetchTransformTemplate(storageAdapter, remoteTemplateUrl);
            const isIniTemplate = isIniTemplateSource(templateSource, builtinTemplateEntry);

            if (templateText && isIniTemplate) {
                const renderParams = {
                    nodeList: combinedNodeList,
                    fileName: subName,
                    targetFormat,
                    ruleLevel: builtinOptions.ruleLevel,
                    interval: config.UpdateInterval || 86400,
                    managedConfigUrl,
                    skipCertVerify: builtinOptions.skipCertVerify,
                    enableUdp: builtinOptions.enableUdp,
                    enableTfo: builtinOptions.enableTfo,
                    addFlagEmoji: builtinOptions.addFlagEmoji,
                    isMeta: builtinOptions.isMeta
                };

                if (targetFormat === 'clash') {
                    finalContent = renderClashFromIniTemplate(templateText, renderParams);
                    contentType = 'application/x-yaml; charset=utf-8';
                }
            }
        }

        // Set proper content type for built-in formats if not set by template
        if (contentType === 'text/plain; charset=utf-8') {
            if (targetFormat === 'clash') contentType = 'application/x-yaml; charset=utf-8';
        }

        return {
            content: finalContent,
            contentType,
            headers
        };
    }
}
