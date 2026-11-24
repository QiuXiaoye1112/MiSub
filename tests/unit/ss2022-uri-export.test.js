import assert from 'node:assert/strict';
import { serializeUriSubscription } from '../../functions/modules/subscription/ss2022-uri-export.js';

const prefix = 'ss://2022-blake3-aes-256-gcm:';
const testKey = Buffer.alloc(32, 255).toString('base64');
const secondKey = Buffer.alloc(32, 250).toString('base64');
const twoKeys = testKey + ':' + secondKey;
const suffix = '@example.invalid:443/?plugin=obfs-local%3Bobfs%3Dhttp#name%20one';

test('encodes a raw SS2022 dual key without rewriting the rest of the URL', () => {
    const actual = serializeUriSubscription(prefix + twoKeys + suffix);
    assert.equal(actual, prefix + encodeURIComponent(twoKeys) + suffix);
    assert.equal(decodeURIComponent(new URL(actual).password), twoKeys);
});

test('does not double-encode a normalized link and preserves IPv6 and UDP', () => {
    const uri = prefix + encodeURIComponent(twoKeys) + '@[2001:db8::1]:443/?udp=1#node';
    assert.equal(serializeUriSubscription(uri), uri);
});

test('normalizes partially encoded keys and supports a single key', () => {
    assert.equal(serializeUriSubscription(prefix + testKey + '%3A' + secondKey + suffix),
        prefix + encodeURIComponent(twoKeys) + suffix);
    assert.equal(serializeUriSubscription(prefix + testKey + suffix),
        prefix + encodeURIComponent(testKey) + suffix);
});

test('leaves legacy SS, other protocols, malformed escape sequences and line breaks alone', () => {
    const original = ['ss://YWVzLTEyOC1nY206cGFzcw@example.invalid:443#legacy',
        'vless://test@example.invalid:443#other', prefix + '%2' + suffix, ''].join('\r\n');
    assert.equal(serializeUriSubscription(original), original);
});
