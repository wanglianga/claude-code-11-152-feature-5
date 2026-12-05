import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 容器内与本地均可运行；测试与构建共用同一份配置。
export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
  },
});
