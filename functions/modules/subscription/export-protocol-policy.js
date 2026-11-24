// Keep the input parsers and stored nodes intact. Enforce protocol policy only
// at the subscription boundary, including when serving a pre-existing cache.
// Here HTTP(S) lines are proxy nodes, not the upstream subscription URLs.
const RETIRED_SCHEME = /^(?:https?|ssr|hysteria|snell|naive(?:\+(?:https?|quic))?):\/\//i;

export function filterSubscriptionExportProtocols(nodeList) {
    return nodeList.split('\n').filter(line => !RETIRED_SCHEME.test(line.trim())).join('\n');
}
