import { normalizeHysteria2Uri } from '../../../src/shared/uri-codec.js';
import { normalizeShadowsocksUri } from '../../../src/shared/shadowsocks-uri.js';
import { getUriCompatibilityWarnings } from '../../../src/shared/uri-compatibility.js';

export { getUriCompatibilityWarnings };

// SIP002: AEAD-2022 uses a literal method separator and percent-encoded
// password, not base64-wrapped userinfo. Do this only for URI subscriptions.
export function serializeUriSubscription(nodeList, options = {}) {
    return nodeList.split('\n').map(line => {
        const ending = line.endsWith('\r') ? '\r' : '';
        if (ending) line = line.slice(0, -1);
        if (typeof options.onWarning === 'function') {
            for (const issue of getUriCompatibilityWarnings(line, options)) options.onWarning(issue);
        }
        return normalizeHysteria2Uri(normalizeShadowsocksUri(line), options) + ending;
    }).join('\n');
}
