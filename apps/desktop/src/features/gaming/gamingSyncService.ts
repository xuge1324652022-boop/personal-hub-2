/** 在本机游戏仓库与云端表之间转换并同步记录。 */

import { getSupabase, isSupabaseConfigured } from '../auth/supabaseClient';
import { getGamingRepository } from './gamingRepository';
import type {
  GamingCloudSyncSettings,
  GamingCloudConnectedAccount,
  GamingCloudEntry,
  GamingCloudSession,
  GamingCloudSyncBundle,
  GamingCloudSyncResult,
} from '@personal-hub/contracts';
import {
  GamingCloudSyncSettingsSchema,
  GamingCloudSyncBundleSchema,
} from '@personal-hub/contracts';

export class GamingCloudSyncService {
  /**
   * 获取用户云同步开关设置
   * 默认严格关闭（enabled: false）
   */
  async getSettings(userId: string): Promise<GamingCloudSyncSettings> {
    const defaultSettings: GamingCloudSyncSettings = {
      userId,
      enabled: false,
      lastSyncedAt: null,
    };

    if (!isSupabaseConfigured) {
      return defaultSettings;
    }

    const supabase = getSupabase();
    if (!supabase) {
      return defaultSettings;
    }

    try {
      const { data, error } = await supabase
        .from('gaming_cloud_sync_settings')
        .select('user_id, enabled, last_synced_at')
        .eq('user_id', userId)
        .maybeSingle();

      if (error || !data) {
        return defaultSettings;
      }

      const parsed = GamingCloudSyncSettingsSchema.safeParse({
        userId: data.user_id,
        enabled: Boolean(data.enabled),
        lastSyncedAt: data.last_synced_at ?? null,
      });

      return parsed.success ? parsed.data : defaultSettings;
    } catch {
      return defaultSettings;
    }
  }

  /**
   * 更新用户云同步开关设置
   */
  async updateSettings(userId: string, enabled: boolean): Promise<GamingCloudSyncSettings> {
    const supabase = getSupabase();
    if (!supabase) {
      throw new Error('云端服务未连接，无法更新云同步设置');
    }

    const payload = {
      user_id: userId,
      enabled,
      updated_at: new Date().toISOString(),
    };

    const { data, error } = await supabase
      .from('gaming_cloud_sync_settings')
      .upsert(payload, { onConflict: 'user_id' })
      .select('user_id, enabled, last_synced_at')
      .single();

    if (error) {
      throw new Error(`保存云同步设置失败: ${error.message}`);
    }

    return {
      userId: data.user_id,
      enabled: Boolean(data.enabled),
      lastSyncedAt: data.last_synced_at ?? null,
    };
  }

  /**
   * 将本地游戏库条目、账号公开绑定与游玩会话推送到云端 (幂等 Upsert)
   * 安全红线：严格过滤任何 API Key 或敏感私密凭据，绝不上云！
   */
  async pushToCloud(userId: string): Promise<{ pushedEntries: number; pushedAccounts: number; pushedSessions: number }> {
    const settings = await this.getSettings(userId);
    if (!settings.enabled) {
      throw new Error('游戏生涯云同步已关闭，无法执行数据推送');
    }

    const supabase = getSupabase();
    if (!supabase) {
      throw new Error('云端服务未连接，无法执行数据推送');
    }

    const repo = getGamingRepository();
    if (!repo.exportCloudBundle) {
      throw new Error('当前环境未实现云同步导出功能');
    }
    const bundle = await repo.exportCloudBundle(userId);

    // 1. 安全过滤检查：绝不上传任何 API Key
    for (const acc of bundle.accounts) {
      if (acc.externalId.toLowerCase().includes('key') || acc.externalId.toLowerCase().includes('secret')) {
        throw new Error('检测到异常凭据字段，拒绝上传以保护本地密钥安全');
      }
    }

    // 2. 账号公开绑定批量推送
    if (bundle.accounts.length > 0) {
      const accountRows = bundle.accounts.map((acc) => ({
        user_id: userId,
        platform_id: acc.platformId,
        external_id: acc.externalId,
        disconnected_at: acc.disconnectedAt ? new Date(acc.disconnectedAt).toISOString() : null,
        updated_at: new Date().toISOString(),
      }));

      const { error: accError } = await supabase
        .from('gaming_connected_accounts')
        .upsert(accountRows, { onConflict: 'user_id,platform_id,external_id' });

      if (accError) {
        throw new Error(`同步平台绑定信息失败: ${accError.message}`);
      }
    }

    // 3. 游戏条目与累计时长快照批量推送 (以 user_id, platform_id, external_game_id 作为唯一键)
    if (bundle.entries.length > 0) {
      const entryRows = bundle.entries.map((entry) => ({
        user_id: userId,
        platform_id: entry.platformId,
        external_game_id: entry.externalGameId,
        game_title: entry.gameTitle,
        ownership_status: entry.ownershipStatus,
        library_source: entry.librarySource,
        cover_url: entry.coverUrl ?? null,
        playtime_known: entry.playtimeKnown,
        lifetime_seconds: entry.lifetimeSeconds,
        recent_14d_seconds: entry.recent14dSeconds ?? null,
        last_played_at: entry.lastPlayedAt ?? null,
        category: entry.category,
        excluded: entry.excluded,
        install_dir: entry.installDir ?? null,
        executable_path: entry.executablePath ?? null,
        last_synced_at: entry.lastSyncedAt ?? null,
        updated_at: new Date().toISOString(),
      }));

      const { error: entryError } = await supabase
        .from('gaming_library_entries')
        .upsert(entryRows, { onConflict: 'user_id,platform_id,external_game_id' });

      if (entryError) {
        throw new Error(`同步游戏库条目失败: ${entryError.message}`);
      }
    }

    // 4. 游玩会话批量推送
    if (bundle.sessions.length > 0) {
      const sessionRows = bundle.sessions.map((sess) => ({
        user_id: userId,
        platform_id: sess.platformId,
        external_game_id: sess.externalGameId,
        source: sess.source,
        source_session_id: sess.sourceSessionId,
        started_at: sess.startedAt,
        ended_at: sess.endedAt,
        duration_seconds: sess.durationSeconds,
        precision: sess.precision,
      }));

      const { error: sessError } = await supabase
        .from('gaming_play_sessions')
        .upsert(sessionRows, { onConflict: 'user_id,platform_id,external_game_id,source,source_session_id' });

      if (sessError) {
        throw new Error(`同步游玩会话记录失败: ${sessError.message}`);
      }
    }

    return {
      pushedEntries: bundle.entries.length,
      pushedAccounts: bundle.accounts.length,
      pushedSessions: bundle.sessions.length,
    };
  }

  /**
   * 从云端拉取游戏库数据并还原入库（空白设备恢复与幂等更新核心链路）
   */
  async pullFromCloud(userId: string): Promise<{
    restoredEntries: number;
    restoredAccounts: number;
    updatedEntries: number;
    restoredSessions: number;
  }> {
    const settings = await this.getSettings(userId);
    if (!settings.enabled) {
      throw new Error('游戏生涯云同步已关闭，无法从云端拉取数据');
    }

    const supabase = getSupabase();
    if (!supabase) {
      throw new Error('云端服务未连接，无法从云端拉取数据');
    }

    // 1. 查询云端公开账号绑定
    const { data: accountsData, error: accError } = await supabase
      .from('gaming_connected_accounts')
      .select('id, user_id, platform_id, external_id, disconnected_at')
      .eq('user_id', userId);

    if (accError) {
      throw new Error(`读取云端账号绑定失败: ${accError.message}`);
    }

    // 2. 查询云端游戏库条目与时长快照
    const { data: entriesData, error: entriesError } = await supabase
      .from('gaming_library_entries')
      .select(
        'id, user_id, platform_id, external_game_id, game_title, ownership_status, library_source, cover_url, playtime_known, lifetime_seconds, recent_14d_seconds, last_played_at, category, excluded, install_dir, executable_path, last_synced_at'
      )
      .eq('user_id', userId);

    if (entriesError) {
      throw new Error(`读取云端游戏库失败: ${entriesError.message}`);
    }

    // 3. 查询云端游玩会话
    const { data: sessionsData, error: sessionsError } = await supabase
      .from('gaming_play_sessions')
      .select('id, user_id, platform_id, external_game_id, source, source_session_id, started_at, ended_at, duration_seconds, precision')
      .eq('user_id', userId);

    if (sessionsError) {
      throw new Error(`读取云端游玩会话失败: ${sessionsError.message}`);
    }

    // 4. 组装并验证 Bundle
    const accounts: GamingCloudConnectedAccount[] = (accountsData ?? []).map((row) => ({
      id: row.id,
      userId: row.user_id,
      platformId: row.platform_id,
      externalId: row.external_id,
      disconnectedAt: row.disconnected_at ?? null,
    }));

    const entries: GamingCloudEntry[] = (entriesData ?? []).map((row) => ({
      id: row.id,
      userId: row.user_id,
      platformId: row.platform_id,
      externalGameId: row.external_game_id,
      gameTitle: row.game_title,
      ownershipStatus: row.ownership_status,
      librarySource: row.library_source,
      coverUrl: row.cover_url ?? null,
      playtimeKnown: Boolean(row.playtime_known),
      lifetimeSeconds: Number(row.lifetime_seconds ?? 0),
      recent14dSeconds: row.recent_14d_seconds !== null ? Number(row.recent_14d_seconds) : null,
      lastPlayedAt: row.last_played_at !== null ? Number(row.last_played_at) : null,
      category: row.category,
      excluded: Boolean(row.excluded),
      installDir: row.install_dir ?? null,
      executablePath: row.executable_path ?? null,
      lastSyncedAt: row.last_synced_at !== null ? Number(row.last_synced_at) : null,
    }));

    const sessions: GamingCloudSession[] = (sessionsData ?? []).map((row) => ({
      id: row.id,
      userId: row.user_id,
      platformId: row.platform_id,
      externalGameId: row.external_game_id,
      source: row.source,
      sourceSessionId: row.source_session_id,
      startedAt: Number(row.started_at),
      endedAt: Number(row.ended_at),
      durationSeconds: Number(row.duration_seconds),
      precision: row.precision,
    }));

    const bundle: GamingCloudSyncBundle = {
      entries,
      accounts,
      sessions,
    };

    const validated = GamingCloudSyncBundleSchema.safeParse(bundle);
    if (!validated.success) {
      throw new Error(`云端数据校验失败: ${validated.error.message}`);
    }

    // 5. 还原至本地 SQLite (空白设备恢复或幂等更新)
    const repo = getGamingRepository();
    if (!repo.restoreCloudBundle) {
      throw new Error('当前环境未实现云同步恢复功能');
    }
    const restoreResult = await repo.restoreCloudBundle(userId, validated.data);

    return {
      restoredEntries: restoreResult.restoredEntries,
      restoredAccounts: restoreResult.restoredAccounts,
      updatedEntries: restoreResult.updatedEntries,
      restoredSessions: restoreResult.restoredSessions,
    };
  }

  /**
   * 触发双向完整同步：先从云端拉取合并，再将本地最新增量推送到云端
   */
  async sync(userId: string): Promise<GamingCloudSyncResult> {
    const settings = await this.getSettings(userId);
    if (!settings.enabled) {
      return {
        synced: false,
        pushedCount: 0,
        pulledCount: 0,
        lastSyncedAt: 0,
        error: '游戏生涯云同步已关闭，请先开启云同步',
      };
    }

    try {
      // 1. 先从云端拉取，还原空白设备或合并云端已有条目
      const pullResult = await this.pullFromCloud(userId);

      // 2. 将本地最新的游戏库与时长快照推送到云端
      const pushResult = await this.pushToCloud(userId);

      // 3. 记录最新同步时间
      const nowIso = new Date().toISOString();
      const supabase = getSupabase();
      if (supabase) {
        await supabase
          .from('gaming_cloud_sync_settings')
          .update({ last_synced_at: nowIso, updated_at: nowIso })
          .eq('user_id', userId);
      }

      return {
        synced: true,
        pushedCount: pushResult.pushedEntries,
        pulledCount: pullResult.restoredEntries + pullResult.updatedEntries,
        lastSyncedAt: Math.floor(Date.now() / 1000),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        synced: false,
        pushedCount: 0,
        pulledCount: 0,
        lastSyncedAt: 0,
        error: message,
      };
    }
  }
}

export const gamingCloudSyncService = new GamingCloudSyncService();
