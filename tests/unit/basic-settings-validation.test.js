import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount } from '@vue/test-utils';
import BasicSettings from '../../src/components/settings/sections/BasicSettings.vue';

const showToast = vi.fn();

vi.mock('../../src/stores/toast', () => ({
  useToastStore: () => ({ showToast })
}));

describe('BasicSettings validation feedback', () => {
  beforeEach(() => {
    showToast.mockReset();
  });

  it('keeps both reserved subscription tokens in the fields until they are corrected', async () => {
    const settings = {
      FileName: '',
      mytoken: '/Settings/path',
      profileToken: '/API',
      customLoginPath: 'private-login'
    };
    const wrapper = mount(BasicSettings, { props: { settings } });

    expect(settings.mytoken).toBe('/Settings/path');
    expect(settings.profileToken).toBe('/API');
    expect(wrapper.text()).toContain('系统保留路径不可用作自定义订阅 Token');
    expect(wrapper.text()).toContain('系统保留路径不可用作订阅组分享 Token');

    const [_, mainToken, profileToken] = wrapper.findAll('input');
    await mainToken.setValue('main-feed');
    await profileToken.setValue('profile-feed');

    expect(settings.mytoken).toBe('main-feed');
    expect(settings.profileToken).toBe('profile-feed');
    expect(wrapper.text()).not.toContain('系统保留路径');
    expect(settings.customLoginPath).toBe('private-login');
  });
});
