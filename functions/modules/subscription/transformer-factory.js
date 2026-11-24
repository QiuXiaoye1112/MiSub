import { generateBuiltinClashConfig } from './builtin-clash-generator.js';

export function transformBuiltinSubscription(nodeList, targetFormat, options = {}) {
    return (targetFormat || '').toLowerCase() === 'clash'
        ? generateBuiltinClashConfig(nodeList, options)
        : null;
}
