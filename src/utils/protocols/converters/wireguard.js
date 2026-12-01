import { wireguardProxyToUri } from '../../../../functions/utils/wireguard-compat.js';

// The browser and subscription Worker use the same protocol serializer.
export function convertWireguardToUrl(proxy) {
    try {
        return wireguardProxyToUri(proxy);
    } catch {
        return null;
    }
}
