import { defineConfig, devices } from '@playwright/test';

const fakeMode = process.env.VITE_CORE_MODE === 'fake';
const basePath = process.env.VITE_BASE_PATH || '/';
const baseURL = `http://127.0.0.1:4173${basePath}`;

export default defineConfig({
  testDir: './tests/e2e',
  reporter: 'list',
  use: {
    baseURL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'mobile-chromium',
      use: {
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: {
    command: fakeMode
      ? 'npm run build && npm run preview -- --port 4173 --strictPort --host 127.0.0.1'
      : 'npm run preview -- --port 4173 --strictPort --host 127.0.0.1',
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      VITE_CORE_MODE: fakeMode ? 'fake' : 'wasm',
      VITE_BASE_PATH: basePath,
    },
  },
});
