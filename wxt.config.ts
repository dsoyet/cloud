import { defineConfig } from 'wxt';
import { cloud115Runner } from './scripts/runner';

export default defineConfig({
  modules: ['@wxt-dev/module-solid', '@wxt-dev/unocss'],
  manifestVersion: 3,
  // Two dev servers would overwrite the same unpacked extension directory.
  dev: { server: { port: 3000, strictPort: true } },
  manifest: {
    name: 'Cloud115',
    minimum_chrome_version: '125',
    permissions: ['storage', 'alarms'],
    host_permissions: [
      'https://webapi.115.com/*',
      'https://cdnimg.115.com/*',
      'https://cdnuni.115.com/*',
      'https://cdnfhnfdfs.115.com/*',
      'https://cdnfhnfile.115.com/*',
      'https://cdnfhnfile.115cdn.net/*',
      'https://clouddownload.115.com/*',
      'https://my.115.com/*',
      'https://uplb.115.com/*',
      'https://fhnfile.oss-cn-shenzhen.aliyuncs.com/*',
    ],
  },
  vite: () => ({ build: { target: 'chrome125' } }),
  hooks: {
    'config:resolved'(wxt) {
      const browser = process.env.CLOUD115_BROWSER;
      const profile = process.env.CLOUD115_DEV_PROFILE;
      if (wxt.config.command === 'serve' && browser && profile) {
        wxt.runner = cloud115Runner(
          browser,
          profile,
          wxt.config.outDir,
          Number(process.env.CLOUD115_CDP_PORT || 9335),
          true,
        );
      }
    },
  },
});
