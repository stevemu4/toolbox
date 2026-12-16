const {defineConfig} = require('@playwright/test');
const baseURL = 'http://127.0.0.1:8765';
module.exports = defineConfig({
  testDir: './e2e', workers: 1, timeout: 45000,
  webServer: { command: 'node scripts/dev.mjs', url: baseURL, reuseExistingServer: false },
  use: {
    baseURL, browserName: 'chromium', locale: 'zh-CN', reducedMotion: 'reduce',
    serviceWorkers: 'block', launchOptions: { executablePath: process.env.CHROMIUM || undefined }
  }
});
