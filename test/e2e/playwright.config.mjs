import { defineConfig, devices } from '@playwright/test';

const baseURL = 'http://127.0.0.1:41739';
const iPhone = devices['iPhone SE'];
const iPad = devices['iPad Mini'];

export default defineConfig({
    testDir: '.',
    fullyParallel: true,
    forbidOnly: Boolean(process.env.CI),
    updateSnapshots: 'none',
    workers: process.env.CI ? 2 : 4,
    reporter: [['list'], ['html', { open: 'never' }]],
    snapshotPathTemplate: '../visual/{testFileName}/{arg}-{projectName}{ext}',
    use: {
        baseURL,
        locale: 'ja-JP',
        timezoneId: 'Asia/Tokyo',
        serviceWorkers: 'block',
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
    },
    projects: [
        {
            name: 'chromium',
            testMatch: /\.spec\.mjs$/,
            testIgnore: /visual\.spec\.mjs$/,
            use: {
                browserName: 'chromium',
                // Explicit headless diagnostic only. Do not disable the normal audio output path by default.
                ...(process.env.EPG_E2E_FAKE_AUDIO === '1' ? { launchOptions: { args: ['--disable-audio-output'] } } : {}),
            },
        },
        {
            name: 'webkit-iphone-se',
            testMatch: /(?:mobile|dtcp-source-settings|download-share-load|encode-restore)\.spec\.mjs$/,
            use: { ...iPhone, viewport: { width: 320, height: 568 } },
        },
        { name: 'webkit-iphone-14-pro', testMatch: /mobile\.spec\.mjs$/, use: { ...devices['iPhone 14 Pro'] } },
        { name: 'webkit-ipad', testMatch: /mobile\.spec\.mjs$/, use: { ...iPad } },
        { name: 'chromium-visual', testMatch: /visual\.spec\.mjs$/, use: { browserName: 'chromium' } },
    ],
    webServer: {
        command: 'node serve-build.mjs',
        url: baseURL,
        reuseExistingServer: false,
    },
});
