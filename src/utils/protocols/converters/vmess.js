import { convertV2rayProxyToUrl } from '../../../shared/v2ray-transport.js';

export function convertVmessToUrl(proxy) {
    return convertV2rayProxyToUrl({ ...proxy, type: 'vmess' });
}
