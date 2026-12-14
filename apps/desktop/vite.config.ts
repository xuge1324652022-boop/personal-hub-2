/** 配置桌面前端入口、源码别名、环境加载和依赖拆包。 */

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// https://vitejs.dev/config/
export default defineConfig({
  envDir: path.resolve(__dirname, '../../'),
  plugins: [react()],
  resolve: {
    extensions: ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.json'],
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    target: 'esnext',
    // 发布产物启用压缩混淆：桌面安装包内的 JS 不应保留可直读的业务逻辑
    minify: 'esbuild',
    // 严禁生成 sourcemap（会把源码随安装包一起发布）
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return 'vendor-react';
          if (/[\\/]node_modules[\\/]@supabase[\\/]/.test(id)) return 'vendor-supabase';
          if (/[\\/]node_modules[\\/]react-router(-dom)?[\\/]/.test(id)) return 'vendor-router';
          if (/[\\/]node_modules[\\/]@tanstack[\\/]react-query/.test(id)) return 'vendor-query';
          if (/[\\/]node_modules[\\/]zod[\\/]/.test(id)) return 'vendor-validation';
          if (/[\\/]node_modules[\\/](gsap|@gsap)[\\/]/.test(id)) return 'vendor-motion';
          if (/[\\/]node_modules[\\/]@tauri-apps[\\/]/.test(id)) return 'vendor-tauri';
          if (/[\\/]node_modules[\\/]lucide-react[\\/]/.test(id)) return 'vendor-icons';
          return undefined;
        },
      },
    },
  },
  clearScreen: false,
});
