import { anytlsProxyToUri } from '../../../../functions/utils/anytls-compat.js';

// The browser and subscription Worker use the same protocol serializer.
export function convertAnytlsToUrl(proxy) {
    try {
        return anytlsProxyToUri(proxy);
    } catch {
        return null;
    }
}
