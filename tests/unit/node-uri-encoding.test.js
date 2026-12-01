import { describe, expect, it } from 'vitest';
import { fixNodeUrlEncoding } from '../../functions/utils/node-utils.js';
import { parseNodeList } from '../../functions/modules/utils/node-parser.js';
import { serializeUriSubscription } from '../../functions/modules/subscription/ss2022-uri-export.js';
import { urlToClashProxy } from '../../functions/utils/url-to-clash.js';

describe('URI component encoding at the real intake boundary', () => {
    it.each(['@', '#', '?', '/', '%23', '%40', '+', ':', '测试密码', 'a&b=c'])('keeps Trojan password %s through repeated intake', password => {
        const uri = `trojan://${encodeURIComponent(password)}@node.example:443#name`;
        expect(fixNodeUrlEncoding(fixNodeUrlEncoding(uri))).toBe(uri);
        const parsed = parseNodeList(uri);
        expect(parsed).toHaveLength(1);
        const exported = serializeUriSubscription(parsed[0].url);
        expect(urlToClashProxy(exported)).toMatchObject({ server: 'node.example', password });
    });

    it.each(['%23', '%40', 'p+q', 'p#q', 'p&q=x'])('does not decode HY2 authentication or obfs password early (%s)', password => {
        const uri = `hysteria2://${encodeURIComponent(password)}@node.example:443?obfs=salamander&obfs-password=${encodeURIComponent(password)}#test`;
        expect(fixNodeUrlEncoding(fixNodeUrlEncoding(uri))).toBe(uri);
        expect(urlToClashProxy(parseNodeList(uri)[0].url)).toMatchObject({ password, 'obfs-password': password });
    });

    it.each(['a#b', 'a%23b', 'a@b', 'a?b'])('keeps percent-encoded plain SS passwords (%s)', password => {
        const uri = `ss://aes-128-gcm:${encodeURIComponent(password)}@node.example:8388#test`;
        expect(urlToClashProxy(parseNodeList(uri)[0].url)).toMatchObject({ password, server: 'node.example', port: 8388 });
    });

    it('treats literal percent escapes in names as data and remains idempotent', () => {
        const uri = 'trojan://password@node.example:443#a%2523b';
        expect(fixNodeUrlEncoding(uri)).toBe(uri);
        expect(urlToClashProxy(uri).name).toBe('a%23b');
    });
});
