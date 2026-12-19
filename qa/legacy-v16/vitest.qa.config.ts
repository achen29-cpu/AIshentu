import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

const here = path.dirname(fileURLToPath(import.meta.url));

// QA 独立测试配置：只跑 qa/ 下的 *.qa.test.ts，不修改工程内的 vite.config.ts
export default defineConfig({
  root: path.resolve(here, '..'),
  test: {
    environment: 'node',
    include: ['qa/*.qa.test.ts'],
    testTimeout: 20000,
  },
});
