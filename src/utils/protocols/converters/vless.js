import { convertV2rayProxyToUrl } from '../../../shared/v2ray-transport.js';

export function convertVlessToUrl(proxy) {
    return convertV2rayProxyToUrl({ ...proxy, type: 'vless' });
}
