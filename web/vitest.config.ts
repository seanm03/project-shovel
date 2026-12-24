import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config.ts';

export default mergeConfig(
  viteConfig,
  defineConfig({
    resolve: {
      conditions: ['browser'],
    },
    test: {
      environment: 'jsdom',
      include: ['tests/unit/**/*.test.ts'],
      exclude: ['tests/wasm/**', 'tests/e2e/**', 'node_modules/**'],
      env: {
        VITE_CORE_MODE: 'fake',
      },
      setupFiles: ['tests/unit/setup.ts'],
    },
  }),
);
