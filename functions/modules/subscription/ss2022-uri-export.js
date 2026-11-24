// SIP002: AEAD-2022 uses a literal method separator and percent-encoded
// password, not base64-wrapped userinfo. Do this only for URI subscriptions.
export function serializeUriSubscription(nodeList) {
    return nodeList.split('\n').map(line => line.replace(
        /^(ss:\/\/2022-blake3-[a-z0-9-]+:)([^@\s]+)(@[^\r\n]+)/i,
        (original, prefix, password, suffix) => {
            try {
                const decoded = decodeURIComponent(password);
                if (!/^[A-Za-z0-9+/_=-]+(?::[A-Za-z0-9+/_=-]+)*$/.test(decoded)) {
                    return original;
                }
                return prefix + encodeURIComponent(decoded) + suffix;
            } catch {
                return original;
            }
        }
    )).join('\n');
}
