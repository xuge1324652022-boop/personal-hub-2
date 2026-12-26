/** 管理本机 Agent 列表和账号分区的用量数据。 */

import { create } from 'zustand';
import type {
  AgentInfo,
  AgentTokenRecord,
  AgentTokenStats,
  AgentTokenFilter,
} from '@personal-hub/contracts';
import {
  agentWorkbenchRepository,
  type AgentUsageSyncResult,
} from './agentWorkbenchRepository';

export interface AgentWorkbenchState {
  agents: AgentInfo[];
  usageSync: AgentUsageSyncResult | null;
  usageSyncError: string | null;
  isSyncingUsage: boolean;
  /** 仅用户手动触发同步时为 true，避免后台静默轮询持续锁死同步按钮 */
  isManualSyncingUsage: boolean;
  /** 用量数据发生实际变动（首次同步、有新增/更新、账号累计变更或手动同步）时递增 */
  usageRevision: number;
  syncUsage: (refreshAccount?: boolean) => Promise<void>;
  // 当前工作台归属账号：登录用户 id，未登录时回退 'user:current'（游客）
  activeProfileId: string;
  /** 账号/会话上下文版本；每次切号或退出立即递增，旧上下文的异步回执一律丢弃 */
  contextEpoch: number;
  tokenStats: AgentTokenStats | null;
  tokenRecords: AgentTokenRecord[];
  tokenFilter: AgentTokenFilter;
  isLoadingStats: boolean;
  loadAgents: () => Promise<void>;
  loadTokenStats: () => Promise<void>;
  loadTokenRecords: () => Promise<void>;
  setTokenFilter: (filter: Partial<AgentTokenFilter>) => void;
  importCodexHistory: (customDir?: string) => Promise<{
    importedCount: number;
    skippedCount: number;
    totalFilesScanned: number;
    totalTokens: number;
  }>;

  syncAuthProfile: (profileId: string) => void;
}

function accountUsageSignature(sync: AgentUsageSyncResult | null): string {
  if (!sync) return '';
  return sync.accountUsage
    .map((item) => `${item.agentId}:${item.lifetimeTokens}:${item.observedAt}`)
    .sort()
    .join('|');
}

// 切号立即清空统计，防止上一个账号的异步结果覆盖当前视图。
function initialUsage(activeProfileId: string, contextEpoch: number) {
  return {
    activeProfileId, contextEpoch, usageSync: null, usageSyncError: null,
    isSyncingUsage: false, isManualSyncingUsage: false, usageRevision: 0,
    tokenStats: null, tokenRecords: [], tokenFilter: {}, isLoadingStats: false,
  };
}

let pendingManualSync: { epoch: number; promise: Promise<void>; resolve: () => void } | null = null;

export const useAgentWorkbenchStore = create<AgentWorkbenchState>((set, get) => ({
  ...initialUsage('user:current', 0),
  agents: [],
  syncAuthProfile: (profileId) => {
    if (get().activeProfileId !== profileId) {
      if (pendingManualSync) {
        pendingManualSync.resolve();
        pendingManualSync = null;
      }
      set(initialUsage(profileId, get().contextEpoch + 1));
    }
  },
  syncUsage: async (refreshAccount = false) => {
    if (get().isSyncingUsage) {
      // 后台轮询发现已有同步在运行则直接跳过；手动点击时排队等当前同步结束后立即接力，不丢点击。
      if (!refreshAccount) return;
      const epoch = get().contextEpoch;
      if (pendingManualSync && pendingManualSync.epoch === epoch) {
        return pendingManualSync.promise;
      }
      if (get().isManualSyncingUsage) return;
      let resolve!: () => void;
      const promise = new Promise<void>((res) => { resolve = res; });
      pendingManualSync = { epoch, promise, resolve };
      set({ isManualSyncingUsage: true });
      return promise;
    }
    const profileId = get().activeProfileId;
    const epoch = get().contextEpoch;
    const previousSync = get().usageSync;
    const previousStats = get().tokenStats;
    set({
      isSyncingUsage: true,
      ...(refreshAccount ? { isManualSyncingUsage: true } : {}),
    });
    try {
      const usageSync = await agentWorkbenchRepository.syncUsage(profileId, refreshAccount);
      if (get().contextEpoch !== epoch || get().activeProfileId !== profileId) return;
      const changed =
        refreshAccount ||
        previousSync === null ||
        previousStats === null ||
        usageSync.importedCount > 0 ||
        usageSync.updatedCount > 0 ||
        accountUsageSignature(usageSync) !== accountUsageSignature(previousSync);
      set((state) => ({
        usageSync,
        usageSyncError: null,
        usageRevision: changed ? state.usageRevision + 1 : state.usageRevision,
      }));
      if (changed) {
        await get().loadTokenStats();
      }
    } catch (err) {
      if (get().contextEpoch !== epoch) return;
      set({ usageSyncError: String(err) });
    } finally {
      if (get().contextEpoch === epoch) {
        const queued = pendingManualSync && pendingManualSync.epoch === epoch ? pendingManualSync : null;
        if (queued) {
          pendingManualSync = null;
          set({ isSyncingUsage: false, isManualSyncingUsage: false });
          try {
            await get().syncUsage(true);
          } finally {
            queued.resolve();
          }
        } else {
          set({ isSyncingUsage: false, isManualSyncingUsage: false });
        }
      }
    }
  },
  loadAgents: async () => {
    const profileId = get().activeProfileId;
    const epoch = get().contextEpoch;
    try {
      const agents = await agentWorkbenchRepository.getAgents();
      if (get().contextEpoch !== epoch || get().activeProfileId !== profileId) return;
      set({ agents });
    } catch (err) {
      console.error('加载 Agent 列表失败:', err);
    }
  },

  loadTokenStats: async () => {
    const profileId = get().activeProfileId;
    const epoch = get().contextEpoch;
    set({ isLoadingStats: true });
    try {
      const stats = await agentWorkbenchRepository.getTokenStats(profileId, get().tokenFilter);
      if (get().contextEpoch !== epoch || get().activeProfileId !== profileId) return;
      set({ tokenStats: stats, isLoadingStats: false });
    } catch (err) {
      console.error('加载 Token 统计失败:', err);
      if (get().contextEpoch === epoch) set({ isLoadingStats: false });
    }
  },

  loadTokenRecords: async () => {
    const profileId = get().activeProfileId;
    const epoch = get().contextEpoch;
    try {
      const records = await agentWorkbenchRepository.getTokenRecords(
        profileId,
        get().tokenFilter,
        50,
        0
      );
      if (get().contextEpoch !== epoch || get().activeProfileId !== profileId) return;
      set({ tokenRecords: records });
    } catch (err) {
      console.error('加载 Token 记录明细失败:', err);
    }
  },

  setTokenFilter: (filter: Partial<AgentTokenFilter>) => {
    set((state) => ({
      tokenFilter: {
        ...state.tokenFilter,
        ...filter,
      },
    }));
    get().loadTokenStats();
    get().loadTokenRecords();
  },

  importCodexHistory: async (customDir?: string) => {
    const res = await agentWorkbenchRepository.importCodexHistory(get().activeProfileId, customDir);
    await get().loadTokenStats();
    await get().loadTokenRecords();
    return res;
  },
}));
