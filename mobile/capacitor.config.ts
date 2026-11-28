import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'io.github.stuayu.epgstation',
  appName: 'EPGStation',
  webDir: '../client/dist',
  ios: {
    // Web UI は safe area (env(safe-area-inset-*)) を扱っていないため、WebView 側で
    // ステータスバー・ホームインジケータの内側へ収める (Web UI を変更しない)
    contentInset: 'always',
  },
};

export default config;
