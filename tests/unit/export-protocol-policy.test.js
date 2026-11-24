import { describe, expect, it } from 'vitest';
import { filterSubscriptionExportProtocols } from '../../functions/modules/subscription/export-protocol-policy.js';

describe('subscription protocol export policy', () => {
    it('omits only retired schemes, including HTTP proxies but not Hysteria 2 or TUIC', () => {
        const retired = ['http', 'https', 'ssr', 'hysteria', 'snell', 'naive', 'naive+http', 'naive+https', 'naive+quic']
            .map(scheme => scheme.toUpperCase() + '://user@example.invalid:443#retired');
        const retained = ['hysteria2', 'hy2', 'tuic', 'anytls', 'vmess', 'vless', 'trojan', 'wireguard', 'socks5']
            .map(scheme => scheme + '://user@example.invalid:443#keep');
        retained.push(
            'ss://aes-128-gcm:password@example.invalid:443#classic',
            'ss://2022-blake3-aes-256-gcm:password@example.invalid:443#2022'
        );
        expect(filterSubscriptionExportProtocols([...retired, ...retained].join('\r\n')))
            .toBe(retained.join('\r\n'));
    });

    it('leaves no nodes when the subscription only contains retired protocols', () => {
        expect(filterSubscriptionExportProtocols('ssr://old\nnaive+http://old')).toBe('');
    });
});
