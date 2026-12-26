/** 转换代理工作台领域请求，通过 Tauri 命令访问本机工作台。 */

import { isTauriEnvironment } from '@/shared/tauriEnvironment';
import { invoke } from '@tauri-apps/api/core';
import type {
  AgentId,
  AgentUsageId,
  AgentInfo,
  AgentTokenRecord,
  AgentTokenStats,
  AgentPlatformTokenStats,
  AgentTokenFilter,
} from '@personal-hub/contracts';

export interface AgentUsageCoverage { agentId: AgentId; status: 'synced' | 'partial' | 'unavailable' | 'error'; detail: string; records: number; syncedAt: number; }
export interface AgentDailyUsage { agentId: AgentId; day: string; totalTokens: number; }
export interface AgentAccountUsage {
  agentId: AgentId;
  lifetimeTokens: number;
  dailyBuckets: Record<string, number>;
  observedAt: number;
}
export interface AgentUsageSyncResult {
  importedCount: number;
  updatedCount: number;
  coverage: AgentUsageCoverage[];
  accountUsage: AgentAccountUsage[];
  localDailyUsage: Record<string, Record<string, number>>;
  syncedAt: number;
}

export interface DeepSeekBillingImportResult { days: number; changedDays: number; toolTotal: number; }

class TauriAgentWorkbenchRepository {
  private isTauriAvailable(): boolean {
    return isTauriEnvironment();
  }

  async syncUsage(profileId: string, refreshAccount = false): Promise<AgentUsageSyncResult> {
    if (!this.isTauriAvailable()) return { importedCount: 0, updatedCount: 0, coverage: [], accountUsage: [], localDailyUsage: {}, syncedAt: Date.now() };
    return invoke<AgentUsageSyncResult>('agent_workbench_sync_usage', { profileId, refreshAccount });
  }


  async getAgents(): Promise<AgentInfo[]> {
    return this.isTauriAvailable() ? invoke<AgentInfo[]>('agent_workbench_get_agents') : [];
  }

  async getCreditUsage(profileId: string, includeDownload = false): Promise<CreditUsagePayload> {
    return invoke('agent_credit_usage', { profileId, includeDownload });
  }

  async syncCreditUsage(profileId: string): Promise<CreditUsagePayload> {
    return invoke('agent_credit_sync', { profileId });
  }

  async importTraeCsv(profileId: string, bytes: Uint8Array): Promise<CreditSyncPayload> {
    return invoke('agent_credit_import_trae_csv', { profileId, bytes: Array.from(bytes) });
  }

  async setTraeBalance(profileId: string, availableMinor: number): Promise<CreditUsagePayload> {
    return invoke('agent_credit_set_trae_balance', { profileId, availableMinor });
  }

  async launchApp(agentId: AgentUsageId): Promise<string> {
    if (!this.isTauriAvailable()) return `已模拟启动 ${agentId}`;
    return invoke<string>('agent_workbench_launch_app', { agentId });
  }

  async getTokenStats(profileId: string, filter?: AgentTokenFilter): Promise<AgentTokenStats> {
    if (!this.isTauriAvailable()) {
      return {
        totalInputTokens: 0,
        totalCachedTokens: 0,
        totalOutputTokens: 0,
        totalReasoningTokens: 0,
        totalTokens: 0,
        recordsCount: 0,
        estimatedCount: 0,
        unknownUsageCount: 0,
      };
    }
    return invoke<AgentTokenStats>('agent_workbench_get_token_stats', {
      profileId,
      filter: filter ?? {},
    });
  }

  async getPlatformTokenStats(profileId: string): Promise<AgentPlatformTokenStats[]> {
    if (!this.isTauriAvailable()) return [];
    return invoke<AgentPlatformTokenStats[]>('agent_workbench_get_platform_token_stats', {
      profileId,
    });
  }

  async importDeepSeekBilling(profileId: string, data: Uint8Array): Promise<DeepSeekBillingImportResult> {
    if (!this.isTauriAvailable()) throw new Error('请在 Personal Hub 桌面端导入账单');
    return invoke<DeepSeekBillingImportResult>('agent_workbench_import_deepseek_billing', {
      profileId,
      data: Array.from(data),
    });
  }

  async getDailyUsage(profileId: string): Promise<AgentDailyUsage[]> {
    if (!this.isTauriAvailable()) return [];
    return invoke<AgentDailyUsage[]>('agent_workbench_get_daily_usage', { profileId });
  }

  async getTokenRecords(
    profileId: string,
    filter?: AgentTokenFilter,
    limit?: number,
    offset?: number
  ): Promise<AgentTokenRecord[]> {
    if (!this.isTauriAvailable()) return [];
    return invoke<AgentTokenRecord[]>('agent_workbench_get_token_records', {
      profileId,
      filter: filter ?? {},
      limit: limit ?? 50,
      offset: offset ?? 0,
    });
  }

  async importCodexHistory(
    profileId: string,
    customDir?: string
  ): Promise<{
    importedCount: number;
    skippedCount: number;
    totalFilesScanned: number;
    totalTokens: number;
  }> {
    if (!this.isTauriAvailable()) {
      return { importedCount: 0, skippedCount: 0, totalFilesScanned: 0, totalTokens: 0 };
    }
    return invoke('agent_workbench_import_codex_history', {
      profileId,
      customDir: customDir ?? null,
    });
  }

}

export interface TraeBalancePayload {
  availableMinor: number;
  observedAt: number;
  source: string;
}

export type PlatformSyncPhase =
  | 'updated'
  | 'unchanged'
  | 'stale'
  | 'already_running'
  | 'missing'
  | 'error';

export interface PlatformCreditSyncStatus {
  status: PlatformSyncPhase;
  sourceObservedAt: number | null;
  checkedAt: number;
  detail: string;
  hint: string | null;
}

export interface MiniMaxExpiryPayload {
  expiresAt: number;
  remainingMinor: number;
}

export interface CreditUsagePayload {
  traeSyncError: boolean;
  checkedAt?: number;
  platforms?: {
    trae: PlatformCreditSyncStatus;
    qoder: PlatformCreditSyncStatus;
    minimax: PlatformCreditSyncStatus;
  };
  trae: {
    usedMinor: number;
    records: number;
    firstDay: string | null;
    lastDay: string | null;
    balance: TraeBalancePayload | null;
    lastSyncedAt: number | null;
    recent7dUsedMinor?: number;
    recent30dUsedMinor?: number;
  };
  minimaxUsedMinor?: number | null;
  minimaxGrantedMinor?: number | null;
  minimaxRemainingMinor?: number | null;
  minimaxNextExpiry?: MiniMaxExpiryPayload | null;
  minimaxUpdatedAt?: number | null;
  minimaxObservedAt?: number | null;
  qoder: { used: number; total: number; remaining: number; observedAt: number; planInactive?: boolean } | null;
}

export interface CreditSyncPayload {
  imported: number;
  balanceUpdated: boolean;
  message: string | null;
  usage: CreditUsagePayload;
}

export const agentWorkbenchRepository = new TauriAgentWorkbenchRepository();
