import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

const wasmModule = resolve(import.meta.dirname, 'public/wasm/toolboxd_wasm.js');
if (!existsSync(wasmModule)) {
  throw new Error(
    'web/public/wasm/toolboxd_wasm.js is missing. Build crates/wasm with wasm-pack (CI) or download the wasm-pkg artifact before running test:wasm.',
  );
}

export default mergeConfig(
  viteConfig,
  defineConfig({
    base: '/test-base/',
    test: {
      env: {
        VITE_CORE_MODE: 'wasm',
      },
      include: ['tests/wasm/**/*.test.ts'],
      browser: {
        enabled: true,
        headless: true,
        provider: playwright(),
        instances: [{ browser: 'chromium' }],
      },
    },
  }),
);
