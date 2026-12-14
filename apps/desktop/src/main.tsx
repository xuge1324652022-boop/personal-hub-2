/** 启动桌面 React 应用，应用初始主题并按构建环境挂载测试入口。 */

import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './app/App';
import './styles/index.css';
import './styles/desktop-appearance.css';
import './styles/apple-sequoia.css';
import './pages/ChatPage.css';

async function bootstrap() {
  if (import.meta.env.VITE_PH_E2E === '1' && typeof window !== 'undefined') {
    try {
      const [
        { useAuthStore },
        { useScheduleStore },
        { useChatSessionStore },
        { useTaskStore },
        { useHealthStore },
        { useAiConfigStore },
        { useSettingsStore },
        { useAutomationStore },
        { useModuleRegistryStore },
      ] = await Promise.all([
        import('@/features/auth/authStore'),
        import('@/features/schedule/scheduleStore'),
        import('@/features/assistant/chatSessionStore'),
        import('@/features/tasks/taskStore'),
        import('@/features/health/healthStore'),
        import('@/features/assistant/aiConfigStore'),
        import('@/features/settings/settingsStore'),
        import('@/features/automation/automationStore'),
        import('@/modules'),
      ]);
      const win = window as unknown as Record<string, unknown>;
      win.useAuthStore = useAuthStore;
      win.__AUTH_STORE__ = useAuthStore;
      win.useScheduleStore = useScheduleStore;
      win.__SCHEDULE_STORE__ = useScheduleStore;
      win.useChatSessionStore = useChatSessionStore;
      win.__CHAT_SESSION_STORE__ = useChatSessionStore;
      win.useTaskStore = useTaskStore;
      win.__TASK_STORE__ = useTaskStore;
      win.useHealthStore = useHealthStore;
      win.__HEALTH_STORE__ = useHealthStore;
      win.useAiConfigStore = useAiConfigStore;
      win.__AI_CONFIG_STORE__ = useAiConfigStore;
      win.useSettingsStore = useSettingsStore;
      win.__SETTINGS_STORE__ = useSettingsStore;
      win.useAutomationStore = useAutomationStore;
      win.__AUTOMATION_STORE__ = useAutomationStore;
      win.useModuleRegistryStore = useModuleRegistryStore;
    } catch (err) {
      console.error('[bootstrap] E2E store 挂载失败:', err);
    }
  }

  ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}

void bootstrap();
