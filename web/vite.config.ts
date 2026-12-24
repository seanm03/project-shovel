import { resolve } from 'node:path';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/',
  plugins: [svelte()],
  server: {
    fs: {
      allow: ['..'],
    },
  },
  worker: {
    format: 'es',
  },
  build: {
    assetsInlineLimit: 0,
    sourcemap: false,
    minify: 'terser',
    terserOptions: {
      compress: {
        pure_funcs: ['console.log', 'console.debug', 'console.info'],
      },
    },
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        random: resolve(import.meta.dirname, 'random/index.html'),
        group: resolve(import.meta.dirname, 'group/index.html'),
        notFound: resolve(import.meta.dirname, '404.html'),
      },
    },
  },
});
