// Vite 构建配置：统一 /quiz/ 基址，产物直接输出到 _部署\quiz，交给发布脚本整体镜像。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import AutoImport from 'unplugin-auto-import/vite';
import Components from 'unplugin-vue-components/vite';
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DEPLOY_QUIZ = path.resolve(ROOT, '..', '..', '_部署', 'quiz');

export default defineConfig({
  base: '/quiz/',
  plugins: [
    vue(),
    // Element Plus 按需引入：模板里用到的组件与 API 自动导入，避免整包进首屏。
    AutoImport({ resolvers: [ElementPlusResolver()], dts: false }),
    Components({ resolvers: [ElementPlusResolver()], dts: false }),
  ],
  resolve: {
    alias: {
      '@': ROOT,
    },
  },
  build: {
    outDir: DEPLOY_QUIZ,
    emptyOutDir: true,
    cssCodeSplit: true,
    sourcemap: false,
    // 仅拆分 Vue/Pinia/Router 为独立 chunk：保持 Element Plus 原生 tree-shaking，同时确保单 chunk <1 MiB 避开 Windows esbuild 临时文件删除报错。
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/vue') || id.includes('node_modules/@vue') || id.includes('node_modules/pinia')) {
            return 'vendor-vue';
          }
          return undefined;
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['tests/**/*.spec.js'],
    setupFiles: ['tests/setup.js'],
    // Element Plus 按需引入会在测试里带入组件样式，内联给 Vite 处理避免 Node 直接加载 .css 报错。
    server: { deps: { inline: ['element-plus'] } },
  },
});
