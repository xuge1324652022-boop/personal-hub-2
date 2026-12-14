/** 通过原生命令访问密码库，负责解锁、凭据读写及错误适配。 */

import { invoke } from '@tauri-apps/api/core';
import { isTauriEnvironment } from '../../shared/tauriEnvironment';

/**
 * 密码库前端服务接口 (Password Vault Service Adapter)
 * 封装与 Rust 后端 Windows 安全凭据交互及锁定状态机
 */

export type VaultCategory = 'all' | 'favorites' | 'web' | 'app' | 'dev' | 'finance' | 'other';
export type VaultItemCategory = Exclude<VaultCategory, 'all' | 'favorites'>;

export interface VaultItemSummary {
  id: string;
  profile_id: string;
  title: string;
  url: string;
  username: string;
  notes: string;
  category: string;
  is_favorite: boolean;
  created_at: number;
  updated_at: number;
}

export interface VaultSecurityIssue {
  item_id: string;
  title: string;
  issue_type: 'weak' | 'reused' | 'stale';
  description: string;
}

export interface VaultSecurityAudit {
  total_items: number;
  weak_password_count: number;
  reused_password_count: number;
  stale_password_count: number;
  health_score: number;
  health_grade: 'A' | 'B' | 'C' | 'D';
  issues: VaultSecurityIssue[];
}

export interface VaultStatus {
  is_locked: boolean;
  has_master_password: boolean;
  uses_email_verification: boolean;
  item_count: number;
  active_profile_id: string;
  auto_lock_timeout_secs: number;
}

export interface SaveVaultItemRequest {
  id?: string;
  title: string;
  url?: string;
  username: string;
  password: string;
  notes?: string;
  category?: string;
  is_favorite?: boolean;
}

export interface VaultImportResult {
  added: number;
  skipped: number;
  failed_rows: number[];
}

// 模拟状态（用于非 Tauri / Web 测试环境）
const mockState = {
  is_locked: true,
  has_master_password: false,
  master_password: '',
  items: new Map<string, VaultItemSummary>(),
  passwords: new Map<string, string>(),
  active_profile: 'default',
};

async function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (error) {
    throw typeof error === 'string' ? new Error(error) : error;
  }
}

export const passwordVaultService = {
  async requestEmailCode(accessToken: string) {
    return invokeTauri<{ challenge_id: string; masked_email: string }>('vault_request_email_code', { accessToken });
  },

  async verifyEmailCode(challengeId: string, code: string): Promise<void> {
    return invokeTauri<void>('vault_verify_email_code', { challengeId, code });
  },

  async getStatus(): Promise<VaultStatus> {
    if (isTauriEnvironment()) {
      return invokeTauri<VaultStatus>('vault_get_status');
    }
    return {
      is_locked: mockState.is_locked,
      has_master_password: mockState.has_master_password,
      uses_email_verification: false,
      item_count: mockState.items.size,
      active_profile_id: mockState.active_profile,
      auto_lock_timeout_secs: 300,
    };
  },

  async restoreEmailSession(profileId: string, accessToken: string): Promise<VaultStatus> {
    return invokeTauri<VaultStatus>('vault_restore_email_session', { profileId, accessToken });
  },

  async setupMasterPassword(password: string): Promise<boolean> {
    if (isTauriEnvironment()) {
      return invokeTauri<boolean>('vault_setup_master_password', { password });
    }
    mockState.has_master_password = true;
    mockState.master_password = password;
    mockState.is_locked = false;
    return true;
  },

  async unlock(password: string): Promise<boolean> {
    if (isTauriEnvironment()) {
      return invokeTauri<boolean>('vault_unlock', { password });
    }
    if (password === mockState.master_password) {
      mockState.is_locked = false;
      return true;
    }
    throw new Error('主密码校验失败，请重试');
  },

  async lock(): Promise<boolean> {
    if (isTauriEnvironment()) {
      return invokeTauri<boolean>('vault_lock');
    }
    mockState.is_locked = true;
    return true;
  },

  async heartbeat(): Promise<boolean> {
    if (isTauriEnvironment()) {
      return invokeTauri<boolean>('vault_heartbeat');
    }
    return true;
  },

  async setActiveProfile(profileId: string): Promise<VaultStatus> {
    if (isTauriEnvironment()) {
      return invokeTauri<VaultStatus>('vault_set_active_profile', { profileId });
    }
    mockState.active_profile = profileId;
    mockState.is_locked = true;
    return this.getStatus();
  },

  async getItems(query?: string): Promise<VaultItemSummary[]> {
    if (isTauriEnvironment()) {
      return invokeTauri<VaultItemSummary[]>('vault_get_items', { query: query || null });
    }
    if (mockState.is_locked) {
      throw new Error('密码库已锁定，请先解锁');
    }
    let list = Array.from(mockState.items.values());
    if (query?.trim()) {
      const q = query.trim().toLowerCase();
      list = list.filter(
        (i) =>
          i.title.toLowerCase().includes(q) ||
          i.username.toLowerCase().includes(q) ||
          i.url.toLowerCase().includes(q) ||
          i.notes.toLowerCase().includes(q) ||
          i.category.toLowerCase().includes(q)
      );
    }
    return list.sort((a, b) => Number(b.is_favorite) - Number(a.is_favorite) || b.updated_at - a.updated_at);
  },

  async toggleFavorite(itemId: string): Promise<boolean> {
    if (isTauriEnvironment()) {
      return invokeTauri<boolean>('vault_toggle_favorite', { itemId });
    }
    const item = mockState.items.get(itemId);
    if (!item) throw new Error('未找到条目');
    item.is_favorite = !item.is_favorite;
    return item.is_favorite;
  },

  async getSecurityAudit(): Promise<VaultSecurityAudit> {
    if (isTauriEnvironment()) {
      return invokeTauri<VaultSecurityAudit>('vault_get_security_audit');
    }
    const total = mockState.items.size;
    return {
      total_items: total,
      weak_password_count: 0,
      reused_password_count: 0,
      stale_password_count: 0,
      health_score: 95,
      health_grade: 'A',
      issues: [],
    };
  },

  async getPassword(itemId: string): Promise<string> {
    if (isTauriEnvironment()) {
      return invokeTauri<string>('vault_get_password', { itemId });
    }
    if (mockState.is_locked) {
      throw new Error('密码库已锁定，必须先解锁方可读取密码');
    }
    const pwd = mockState.passwords.get(itemId);
    if (!pwd) throw new Error('未找到该条目密码');
    return pwd;
  },

  async copyPassword(itemId: string): Promise<void> {
    if (!isTauriEnvironment()) {
      const pwd = await this.getPassword(itemId);
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(pwd);
      }
      return;
    }
    await invokeTauri<void>('vault_copy_password', { itemId });
  },

  async saveItem(request: SaveVaultItemRequest): Promise<VaultItemSummary> {
    if (isTauriEnvironment()) {
      return invokeTauri<VaultItemSummary>('vault_save_item', { request });
    }
    if (mockState.is_locked) {
      throw new Error('密码库已锁定，必须先解锁方可保存密码');
    }
    const id = request.id || `mock_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const now = Date.now();
    const item: VaultItemSummary = {
      id,
      profile_id: mockState.active_profile,
      title: request.title.trim(),
      url: request.url?.trim() || '',
      username: request.username.trim(),
      notes: request.notes?.trim() || '',
      category: request.category || 'web',
      is_favorite: request.is_favorite ?? false,
      created_at: mockState.items.get(id)?.created_at || now,
      updated_at: now,
    };
    mockState.passwords.set(id, request.password);
    mockState.items.set(id, item);
    return item;
  },

  async importItems(profileId: string, requests: SaveVaultItemRequest[]): Promise<VaultImportResult> {
    if (isTauriEnvironment()) {
      return invokeTauri<VaultImportResult>('vault_import_items', { profileId, requests });
    }
    throw new Error('请在 Personal Hub 桌面版导入密码');
  },

  async deleteItem(itemId: string): Promise<boolean> {
    if (isTauriEnvironment()) {
      return invokeTauri<boolean>('vault_delete_item', { itemId });
    }
    if (mockState.is_locked) {
      throw new Error('密码库已锁定，必须先解锁方可删除条目');
    }
    mockState.passwords.delete(itemId);
    mockState.items.delete(itemId);
    return true;
  },
};
