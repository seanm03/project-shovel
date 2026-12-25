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
    proxy: {
      '/api': {
        target: process.env.SHOVEL_API_PROXY_TARGET || 'http://127.0.0.1:3000',
        changeOrigin: false,
      },
    },
  },
  preview: {
    proxy: {
      '/api': {
        target: process.env.SHOVEL_API_PROXY_TARGET || 'http://127.0.0.1:3000',
        changeOrigin: false,
      },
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
