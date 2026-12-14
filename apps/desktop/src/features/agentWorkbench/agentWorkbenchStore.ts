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

// 切号立即清空统计，防止上一个账号的异步结果覆盖当前视图。
function initialUsage(activeProfileId: string, contextEpoch: number) {
  return {
    activeProfileId, contextEpoch, usageSync: null, usageSyncError: null,
    isSyncingUsage: false, tokenStats: null, tokenRecords: [], tokenFilter: {}, isLoadingStats: false,
  };
}

export const useAgentWorkbenchStore = create<AgentWorkbenchState>((set, get) => ({
  ...initialUsage('user:current', 0),
  agents: [],
  syncAuthProfile: (profileId) => {
    if (get().activeProfileId !== profileId) set(initialUsage(profileId, get().contextEpoch + 1));
  },
  syncUsage: async (refreshAccount = false) => {
    if (get().isSyncingUsage) return;
    const profileId = get().activeProfileId;
    const epoch = get().contextEpoch;
    set({ isSyncingUsage: true });
    try {
      const usageSync = await agentWorkbenchRepository.syncUsage(profileId, refreshAccount);
      if (get().contextEpoch !== epoch || get().activeProfileId !== profileId) return;
      set({ usageSync, usageSyncError: null });
      await get().loadTokenStats();
    } catch (err) {
      if (get().contextEpoch !== epoch) return;
      set({ usageSyncError: String(err) });
    } finally { if (get().contextEpoch === epoch) set({ isSyncingUsage: false }); }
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
