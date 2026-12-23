import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { playwright } from '@vitest/browser-playwright';
import type { Plugin } from 'vite';
import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

const wasmDir = resolve(import.meta.dirname, 'public/wasm');
const wasmModule = resolve(wasmDir, 'toolboxd_wasm.js');
if (!existsSync(wasmModule)) {
  throw new Error(
    'web/public/wasm/toolboxd_wasm.js is missing. Build crates/wasm with wasm-pack (CI) or download the wasm-pkg artifact before running test:wasm.',
  );
}

function serveWasmPublic(): Plugin {
  return {
    name: 'serve-wasm-public',
    enforce: 'pre',
    resolveId(id) {
      if (id.startsWith('/wasm/')) {
        const file = resolve(wasmDir, id.slice('/wasm/'.length));
        return existsSync(file) ? file : null;
      }
      return null;
    },
  };
}

export default mergeConfig(
  viteConfig,
  defineConfig({
    base: '/test-base/',
    publicDir: false,
    plugins: [serveWasmPublic()],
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
