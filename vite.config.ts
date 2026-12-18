import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// 纯前端静态部署：无后端依赖。public/ 下的 tesseract 资源会原样复制到 dist。
export default defineConfig({
  plugins: [react()],
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
  },
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 1600,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    testTimeout: 20000,
  },
});
