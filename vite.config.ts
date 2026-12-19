import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// 纯前端静态部署：无后端依赖。AI 请求为跨域调用（DeepSeek 需放行 CORS 或自建代理）。
// 端口优先取环境变量 PORT（云端发布沙箱通过 PORT 注入单端口），本地缺省 dev=5173 / preview=4173。
// 项目未引入 @types/node，这里用 globalThis 读取，避免为构建配置额外增加 Node 类型依赖。
const rawPort = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.PORT;
const envPort = Number(rawPort);
const hasEnvPort = Number.isFinite(envPort) && envPort > 0;
const devPort = hasEnvPort ? envPort : 5173;
const previewPort = hasEnvPort ? envPort : 4173;

export default defineConfig({
  plugins: [react()],
  base: './',
  server: {
    host: '0.0.0.0',
    port: devPort,
    allowedHosts: true,
  },
  preview: {
    host: '0.0.0.0',
    port: previewPort,
    allowedHosts: true,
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
