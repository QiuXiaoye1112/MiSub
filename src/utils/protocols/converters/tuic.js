import { tuicProxyToUri } from '../../../../functions/utils/tuic-compat.js';

// The browser and subscription Worker use the same protocol serializer.
export function convertTuicToUrl(proxy) {
    try {
        return tuicProxyToUri(proxy);
    } catch {
        return null;
    }
}
