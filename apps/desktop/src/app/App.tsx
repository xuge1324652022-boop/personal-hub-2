/** 从功能清单组装工作区路由，统一接入页面懒加载、模块启用检查和路由兜底。 */

import React, { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppLayout } from '@/components/layout/AppLayout';
import { ALL_FEATURE_MODULES, ModuleRouteGuard } from '@/modules';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5,
      retry: 1,
    },
  },
});

export const App: React.FC = () => {
  // 启用 WebView2 DOM 拖拽时，阻止拖放到非放置区导致浏览器打开本地文件
  useEffect(() => {
    const preventFileNav = (e: DragEvent) => {
      e.preventDefault();
    };
    window.addEventListener('dragover', preventFileNav);
    window.addEventListener('drop', preventFileNav);
    return () => {
      window.removeEventListener('dragover', preventFileNav);
      window.removeEventListener('drop', preventFileNav);
    };
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<AppLayout />}>
            {ALL_FEATURE_MODULES.map((mod) =>
              mod.path === '/' ? (
                <Route
                  key={mod.id}
                  index
                  element={<ModuleRouteGuard manifest={mod} />}
                />
              ) : (
                <Route
                  key={mod.id}
                  path={mod.path.replace(/^\//, '')}
                  element={<ModuleRouteGuard manifest={mod} />}
                />
              )
            )}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  );
};
