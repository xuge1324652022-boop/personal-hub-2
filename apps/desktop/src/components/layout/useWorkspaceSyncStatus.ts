/** 聚合当前账号的待办和课表同步状态，并通过对应业务 Store 发起重试。 */

import { useAuthStore } from '@/features/auth/authStore';
import { useScheduleStore } from '@/features/schedule/scheduleStore';
import { useTaskStore } from '@/features/tasks/taskStore';

export function useWorkspaceSyncStatus() {
  const userId = useAuthStore((state) => state.user?.id);
  const taskSyncing = useTaskStore((state) => state.currentUserId === userId && state.isSyncing);
  const taskError = useTaskStore((state) => state.currentUserId === userId ? state.lastSyncError : null);
  const scheduleSyncing = useScheduleStore((state) => state.activeUserId === userId && (
    state.isCloudRefreshing || state.isSyncing
  ));
  const scheduleError = useScheduleStore((state) =>
    state.activeUserId === userId ? state.lastSyncError : null
  );
  const lastSyncError = [
    taskError ? `待办：${taskError}` : '',
    scheduleError ? `课表：${scheduleError}` : '',
  ].filter(Boolean).join(' · ');
  return { isSyncing: taskSyncing || scheduleSyncing, lastSyncError };
}

export async function retryWorkspaceSync(userId: string): Promise<void> {
  if (useAuthStore.getState().user?.id !== userId) return;
  const syncSchedule = async () => {
    const schedule = useScheduleStore.getState();
    if (schedule.activeUserId === userId && schedule.draftCourses.length > 0) {
      const pushed = await schedule.submitDraftsToCloud();
      if (!pushed) return;
    }
    await useScheduleStore.getState().initializeForUser(userId);
  };
  await Promise.all([
    useTaskStore.getState().syncWithCloud(),
    syncSchedule(),
  ]);
}
