// Only synthetic credentials and documentation/example addresses.
export const clientExportFixtures = [];

{
const publicKey = 'u6Y4EoroyForWlizLQzVuwUAWwvQf1An-Z7dpgu85jA';
const base = {
    server: 'node.example', port: 8443,
    uuid: '00000000-0000-4000-8000-000000000001', password: 'example-password',
    tls: true, servername: 'cover.example', sni: 'cover.example',
    'client-fingerprint': 'chrome'
};
const input = [];
const add = (type, name, settings = {}) => input.push({ ...base, type, name: `${type}-${name}`, ...settings });
for (const type of ['vless', 'vmess', 'trojan']) {
    add(type, 'grpc', { network: 'grpc', 'grpc-opts': { 'grpc-service-name': 'MyService' } });
    add(type, 'httpupgrade', { network: 'ws', 'ws-opts': {
        path: '/upgrade', headers: { Host: 'cdn.example' },
        'v2ray-http-upgrade': true, 'v2ray-http-upgrade-fast-open': true
    } });
    add(type, 'tls', { alpn: ['h2', 'http/1.1'], 'skip-cert-verify': true });
}
for (const type of ['vless', 'vmess']) {
    add(type, 'http-camouflage', { network: 'http', 'http-opts': {
        path: ['/one', '/two'], headers: { Host: ['cdn.example'] }
    } });
}
for (const type of ['vless', 'trojan']) {
    add(type, 'reality', { 'reality-opts': { 'public-key': publicKey, 'short-id': 'abcd' } });
}
add('vless', 'encryption', { encryption: `mlkem768x25519plus.native.1rtt.${publicKey}` });
add('vless', 'xhttp-download', { network: 'xhttp', alpn: ['h3'], 'xhttp-opts': {
    path: '/up', host: 'up.example', mode: 'packet-up',
    headers: { Authorization: 'Bearer example' }, 'no-grpc-header': false,
    'x-padding-bytes': '100-200', 'sc-min-posts-interval-ms': 10,
    'reuse-settings': { 'max-concurrency': '2-8', 'h-keep-alive-period': -1 },
    'download-settings': { server: 'down.example', port: 443, tls: true,
        servername: 'down.example', 'client-fingerprint': 'chrome', alpn: ['h2'],
        'skip-cert-verify': false, path: '/down', host: 'cdn.example',
        'reuse-settings': { 'max-connections': '4' } }
} });
add('vless', 'xhttp-reality-download', { network: 'xhttp', 'xhttp-opts': {
    path: '/up', mode: 'packet-up', 'download-settings': {
        server: 'down.example', tls: true, servername: 'cover.example',
        'client-fingerprint': 'chrome', 'reality-opts': { 'public-key': publicKey, 'short-id': 'abcd' }
    }
} });

clientExportFixtures.push(...input);
}

{
const key = Buffer.alloc(32, 42).toString('base64');
const pub = Buffer.alloc(32, 43).toString('base64');
const psk = Buffer.alloc(32, 44).toString('base64');
const base = { type: 'wireguard', name: 'test-wg', server: '192.0.2.1', port: 51820, 'private-key': key, 'public-key': pub, ip: '172.16.0.2', 'remote-dns-resolve': false };
const cases = [
    ['wg-ipv4', { ...base, 'pre-shared-key': psk, reserved: 'AQID', mtu: 1420, 'persistent-keepalive': 25 }],
    ['wg-ipv6-only', { ...base, server: '2001:db8::1', ip: undefined, ipv6: '2001:db8::2' }],
    ['wg-dual-stack', { ...base, ipv6: '2001:db8::2' }],
    ['wg-single-peer', { type: 'wireguard', name: 'single', 'private-key': key, ip: '172.16.0.2', peers: [{ server: '192.0.2.1', port: 51820, 'public-key': pub, 'pre-shared-key': psk, 'allowed-ips': ['0.0.0.0/0'] }] }],
    ['wg-multiple-peers', { type: 'wireguard', name: 'multi', 'private-key': key, ip: '172.16.0.2', ipv6: '2001:db8::2', peers: [{ server: '192.0.2.1', port: 51820, 'public-key': pub, 'pre-shared-key': psk, 'allowed-ips': ['10.0.0.0/8'] }, { server: '2001:db8::1', port: 51821, 'public-key': key, 'allowed-ips': ['2001:db8::/32'] }] }],
    ['tuic-v5', { type: 'tuic', name: 'tuic-v5', server: '192.0.2.1', port: 443, uuid: '00000000-0000-4000-8000-000000000001', password: 'a:b@中文/#%', 'reduce-rtt': false, 'heartbeat-interval': 15000, 'request-timeout': 8000 }],
    ['tuic-v4', { type: 'tuic', name: 'tuic-v4', server: '192.0.2.1', port: 443, token: 'test-only' }],
    ['anytls', { type: 'anytls', name: 'anytls', server: '192.0.2.1', port: 443, password: 'a:b@中文/#%', 'client-fingerprint': 'chrome', 'idle-session-check-interval': 60, 'idle-session-timeout': 90, 'min-idle-session': 0, 'skip-cert-verify': false }]
];
clientExportFixtures.push(...cases.map(([name, proxy]) => ({ ...proxy, name })));
}

{
const ss = { type: 'ss', server: '2001:db8::1', port: 443, cipher: 'aes-128-gcm', password: 'test' };
const ssl = [
    { ...ss, name: 'ss-v2ray', plugin: 'v2ray-plugin', 'plugin-opts': { mode: 'websocket', host: 'cover.example', path: '/literal%2F;=\\end', tls: true, mux: false, 'skip-cert-verify': false, headers: { 'X-Test': 'value%25;=' } } },
    { ...ss, name: 'ss-gost', plugin: 'gost-plugin', 'plugin-opts': { mode: 'websocket', host: 'cover.example', tls: true, mux: false, headers: { 'X-Test': 'value' } } },
    { ...ss, name: 'ss-shadowtls', plugin: 'shadow-tls', 'plugin-opts': { host: 'cover.example', password: 'test', version: 3 } },
    { ...ss, name: 'ss-restls', plugin: 'restls', 'plugin-opts': { host: 'cover.example', password: 'test', 'version-hint': 'tls13', 'restls-script': '250?100<2,200~20,150,100~200' } },
    { ...ss, name: 'ss2022', cipher: '2022-blake3-aes-256-gcm', password: Buffer.alloc(32, 255).toString('base64') + ':' + Buffer.alloc(32, 250).toString('base64'), 'udp-over-tcp': true, 'udp-over-tcp-version': 2 },
    { ...ss, name: 'ss-utf8', password: '中文@%#:/???' },
    { type: 'hysteria2', name: 'hy2-range', server: '2001:db8::1', port: 20000, ports: '20000-30000,35000', password: 'p@ss%23', sni: 'cover.example', 'hop-interval': 15, 'skip-cert-verify': false },
    { type: 'hysteria2', name: 'hy2-interval-range', server: '2001:db8::1', port: 20000, ports: '20000-30000', password: 'test', 'hop-interval': '15-30' },
    { type: 'hysteria2', name: 'hy2-interval-zero', server: '192.0.2.1', port: 443, ports: '443,5000-6000', password: 'test', 'hop-interval': 0 },
    { type: 'socks5', name: 'socks-tls', server: '2001:db8::1', port: 443, username: 'user', password: 'test%25', tls: true, udp: true, sni: 'cover.example', 'skip-cert-verify': false },
    { type: 'socks5', name: 'socks-noauth', server: '192.0.2.1', port: 1080 }
];
clientExportFixtures.push(...ssl);
}
