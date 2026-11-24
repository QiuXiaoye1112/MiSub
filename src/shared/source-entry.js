// HTTP(S) can represent either a subscription URL or a proxy node. Preserve
// intent on explicitly entered manual nodes instead of guessing from the URL.
export function isHttpUrl(value) {
    return typeof value === 'string' && /^https?:\/\//i.test(value.trim());
}

export function isRemoteSubscriptionEntry(entry) {
    return isHttpUrl(entry?.url)
        && (entry.isManualNode === false || (entry.isManualNode !== true
            && !(typeof entry.id === 'string' && /^node_[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(entry.id))));
}

// In unstructured upstream content, don't classify ordinary HTTP links as
// proxies. A named port-only endpoint or an authenticated authority can be a
// proxy URI; a URL with a resource path is not one.
export function isHttpProxyNodeUrl(value) {
    if (!isHttpUrl(value)) return false;
    const url = value.trim();
    try {
        const parsed = new URL(url);
        if (!parsed.hostname || parsed.pathname !== '/') return false;
        const authority = url.match(/^https?:\/\/([^/?#]+)/i)?.[1] || '';
        const explicitPort = /:\d+$/.test(authority.split('@').at(-1));
        return Boolean(parsed.username || parsed.password || (explicitPort && parsed.hash.length > 1));
    } catch {
        return false;
    }
}
