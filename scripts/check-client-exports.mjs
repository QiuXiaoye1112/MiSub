// Offline core acceptance check. Download an official Mihomo release separately
// and run MIHOMO_BIN=/absolute/path/to/mihomo npm run test:core.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import yaml from 'js-yaml';
import { clientExportFixtures } from '../tests/fixtures/client-exports.js';
import { parseNodeList } from '../functions/modules/utils/node-parser.js';
import { generateBuiltinClashConfig } from '../functions/modules/subscription/builtin-clash-generator.js';
import { renderClashFromTemplateModel } from '../functions/modules/subscription/template-renderers/render-clash.js';

if (!process.env.MIHOMO_BIN) {
    throw new Error('Set MIHOMO_BIN to an official Mihomo executable (validated with v1.19.34).');
}
const binary = resolve(process.env.MIHOMO_BIN);
const version = spawnSync(binary, ['-v'], { encoding: 'utf8', timeout: 10000 });
assert.equal(version.status, 0, version.error?.message || version.stderr);
console.log(version.stdout.trim());

const directory = mkdtempSync(join(tmpdir(), 'misub-core-check-'));
function check(name, content) {
    const config = join(directory, `${name}.yaml`);
    const data = join(directory, name);
    mkdirSync(data);
    writeFileSync(config, content);
    // -t only parses configuration. No listener, provider download or outbound
    // connection is needed by these fixtures; never use production credentials.
    const result = spawnSync(binary, ['-t', '-f', config, '-d', data], {
        encoding: 'utf8', timeout: 20000
    });
    assert.equal(result.status, 0, `${name}: ${result.error?.message || ''}\n${result.stdout}\n${result.stderr}`);
    console.log(`PASS ${name}`);
}

try {
    const nodes = parseNodeList(yaml.dump({ proxies: clientExportFixtures }));
    assert.equal(nodes.length, clientExportFixtures.length, 'Source intake lost a fixture');
    const proxyContent = generateBuiltinClashConfig(nodes.map(node => node.url).join('\n'), { addFlagEmoji: false, isMeta: true });
    const proxies = yaml.load(proxyContent).proxies;
    assert.equal(proxies.length, clientExportFixtures.length, 'Mihomo conversion lost a fixture');
    // A core may ignore unknown options; assert important semantic mappings as
    // well as accepting the final schema, to catch silent TCP/default fallback.
    for (const source of clientExportFixtures) {
        const proxy = proxies.find(item => item.name === source.name);
        assert.ok(proxy, `Missing ${source.name}`);
        if (source['ws-opts']?.['v2ray-http-upgrade']) {
            assert.equal(proxy.network, 'ws');
            assert.equal(proxy['ws-opts']['v2ray-http-upgrade'], true);
        }
        if (source.network === 'grpc') assert.equal(proxy['grpc-opts']['grpc-service-name'], source['grpc-opts']['grpc-service-name']);
        if (source.ports) assert.equal(proxy.ports, source.ports);
        if (source['hop-interval'] !== undefined) assert.equal(String(proxy['hop-interval']), String(source['hop-interval']));
        if (source.peers?.length > 1) assert.deepEqual(proxy.peers, source.peers);
        if (source.plugin) assert.equal(proxy.plugin, source.plugin);
        if (source['pre-shared-key']) assert.equal(proxy['pre-shared-key'], source['pre-shared-key']);
    }
    check('all-protocols', yaml.dump({
        mode: 'rule', 'log-level': 'error', dns: { enable: false }, proxies,
        'proxy-groups': [{ name: 'CHECK', type: 'select', proxies: proxies.map(proxy => proxy.name) }],
        rules: ['MATCH,DIRECT']
    }, { lineWidth: -1, noRefs: true }));
    check('template-output', renderClashFromTemplateModel({
        proxies, rules: [{ type: 'MATCH', policy: 'DIRECT' }]
    }));
    console.log(`Accepted ${proxies.length} generated proxy scenarios in both normal and template YAML.`);
} finally {
    rmSync(directory, { recursive: true, force: true });
}
