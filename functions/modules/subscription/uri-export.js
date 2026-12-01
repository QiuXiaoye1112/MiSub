import { serializeUriSubscription, getUriCompatibilityWarnings } from './ss2022-uri-export.js';
import { getWireguardUriExportIssue } from '../../utils/wireguard-compat.js';
import { getTuicUriExportIssue } from '../../utils/tuic-compat.js';
import { filterSubscriptionExportProtocols } from './export-protocol-policy.js';

// A client's URI importer can support fewer features than its underlying core.
// Report those limits instead of emitting a deceptively usable, stripped node.
export function prepareUriSubscription(nodeList, { target = 'generic' } = {}) {
    const client = String(target).toLowerCase();
    const nodes = filterSubscriptionExportProtocols(String(nodeList || '')).split('\n').map(line => line.trim()).filter(Boolean);
    const retained = [];
    const issues = [];
    let unsupportedCount = 0;
    for (const node of nodes) {
        const nodeIssues = getUriCompatibilityWarnings(node, { target: client });
        const wireguardIssue = getWireguardUriExportIssue(node);
        if (wireguardIssue) nodeIssues.push({ ...wireguardIssue, severity: 'unsupported' });
        const tuicIssue = getTuicUriExportIssue(node, { target: client });
        if (tuicIssue) nodeIssues.push(tuicIssue);
        if (client === 'v2rayng' && /^(anytls|tuic):\/\//i.test(node)) {
            nodeIssues.push({ code: 'unsupported-v2rayng-protocol', severity: 'unsupported',
                message: 'The verified v2rayNG URI importer has no AnyTLS or TUIC formatter.' });
        }
        const unsupported = nodeIssues.some(issue => issue.severity === 'unsupported' || issue.code.startsWith('unsupported-'));
        issues.push(...nodeIssues);
        if (unsupported) unsupportedCount++;
        else retained.push(node);
    }
    const codes = [...new Set(issues.map(issue => issue.code))];
    const headers = { 'X-Node-Count': String(retained.length) };
    if (unsupportedCount) headers['X-MiSub-Unsupported-Count'] = String(unsupportedCount);
    if (codes.length) headers['X-MiSub-Warnings'] = codes.join(',');
    const rejected = nodes.length > 0 && retained.length === 0 && unsupportedCount > 0;
    return {
        content: serializeUriSubscription(retained.join('\n'), { target: client }),
        issues, headers, rejected,
        error: rejected ? `当前客户端的 URI 导入器无法表示这些节点（${codes.join(', ')}）。请使用 Mihomo / FlClash 的 Clash YAML 订阅。` : ''
    };
}
