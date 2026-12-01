import { convertV2rayProxyToUrl } from '../../../shared/v2ray-transport.js';

export function convertTrojanToUrl(proxy) {
    return convertV2rayProxyToUrl({ ...proxy, type: 'trojan' });
}
