/** 提供按档案划分的旅行和证件数据访问，桥接桌面与浏览器存储。 */

import { isTauriEnvironment } from '@/shared/tauriEnvironment';
import { readStorageJson, writeStorageJsonStrict } from '@/shared/safeStorage';
import { nowIso } from '../../shared/dateTime';
import { invoke } from '@tauri-apps/api/core';
import type {
  ChinaCityCheckin,
  PassportRecord,
  SavePassportInput,
  SaveVisaInput,
  TravelSessionBinding,
  TravelWorkspaceSnapshot,
  UpsertChinaCityCheckinInput,
  UpsertWorldCountryCheckinInput,
  VisaRecord,
  WorldCountryCheckin,
} from '@personal-hub/contracts';

const LOCAL_STORAGE_PREFIX = 'personal-hub:travel-checkins:v2:';

type TravelAccessTokenProvider = () => string | null;
let accessTokenProvider: TravelAccessTokenProvider = () => null;
let clientSessionEpoch = 1;
const sessionListeners = new Set<() => void>();
let desktopBinding: TravelSessionBinding | null = null;
let sessionTransition: { token: string | null; promise: Promise<TravelSessionBinding> } | null = null;

export function subscribeTravelClientSession(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => { sessionListeners.delete(listener); };
}

/**
 * 注册当前登录态 access_token 读取器（由 authStore 注册，避免仓库层循环依赖）
 */
export function registerTravelAccessTokenProvider(provider: TravelAccessTokenProvider): void {
  accessTokenProvider = provider;
}

/** 获取前端单调递增的旅行会话世代号，用于丢弃切号/退出后迟到的异步解密或复制结果 */
export function getTravelClientSessionEpoch(): number {
  return clientSessionEpoch;
}

export function bumpTravelClientSessionEpoch(): number {
  clientSessionEpoch += 1;
  for (const listener of sessionListeners) listener();
  return clientSessionEpoch;
}

function resolveAccessToken(explicitToken?: string | null): string | null {
  const candidate = explicitToken !== undefined ? explicitToken : accessTokenProvider();
  const trimmed = (candidate ?? '').trim();
  return trimmed || null;
}

function transitionDesktopSession(token: string | null): Promise<TravelSessionBinding> {
  if (sessionTransition?.token === token) return sessionTransition.promise;
  desktopBinding = null;
  const epoch = clientSessionEpoch + 1;
  const request = token
    ? invoke<TravelSessionBinding>('travel_bind_session', { accessToken: token })
    : invoke<TravelSessionBinding>('travel_revoke_session');
  const promise = request.then((binding) => {
    if (epoch !== clientSessionEpoch) throw new Error('旅行会话已切换');
    desktopBinding = binding;
    return binding;
  }).finally(() => {
    if (sessionTransition?.promise === promise) sessionTransition = null;
  });
  sessionTransition = { token, promise };
  bumpTravelClientSessionEpoch();
  return promise;
}

async function desktopSessionArgs(expectedProfileId: string, explicitToken?: string | null) {
  const epoch = clientSessionEpoch;
  const accessToken = resolveAccessToken(explicitToken);
  await sessionTransition?.promise;
  if (epoch !== clientSessionEpoch) throw new Error('旅行会话已切换，请重试');
  const binding = desktopBinding;
  if (expectedProfileId !== (binding?.activeProfileId ?? 'local') ||
      Boolean(accessToken) !== (binding?.authMode === 'verified_account')) {
    throw new Error('旅行会话尚未绑定，请刷新登录状态');
  }
  return { expectedProfileId, accessToken, expectedSessionEpoch: binding?.sessionEpoch ?? null };
}

/** 用户确认后可选导入的常见足迹参考模板（绝不在初始化时静默写入） */
export const SUGGESTED_CHINA_FOOTPRINT_TEMPLATE: ReadonlyArray<UpsertChinaCityCheckinInput> = [];

export function normalizeTravelProfileId(profileId?: string | null): string {
  const trimmed = (profileId ?? '').trim();
  return trimmed || 'local';
}

interface BrowserCheckinStore {
  chinaCheckins: ChinaCityCheckin[];
  worldCheckins: WorldCountryCheckin[];
}

function browserStorageKey(profileId: string): string {
  return `${LOCAL_STORAGE_PREFIX}${profileId}`;
}

function loadBrowserCheckins(profileId: string): BrowserCheckinStore {
  const parsed = readStorageJson<Partial<BrowserCheckinStore> | null>(
    browserStorageKey(profileId),
    null
  );
  if (parsed && typeof parsed === 'object') {
    return {
      chinaCheckins: Array.isArray(parsed.chinaCheckins) ? parsed.chinaCheckins : [],
      worldCheckins: Array.isArray(parsed.worldCheckins) ? parsed.worldCheckins : [],
    };
  }
  return { chinaCheckins: [], worldCheckins: [] };
}

function saveBrowserCheckins(profileId: string, data: BrowserCheckinStore): void {
  writeStorageJsonStrict(browserStorageKey(profileId), data);
}

const BROWSER_DOC_BLOCKED_MSG =
  '安全策略限制：浏览器预览模式不支持明文保存护照与签证号码，请在 Personal Hub 桌面客户端（系统级 DPAPI 加密）中录入和管理证件。';

export const travelRepository = {
  /**
   * 退出或切号前立即递增世代并撤销后端会话，使所有在途异步验签与解密结果立即作废
   */
  async revokeSession(): Promise<TravelSessionBinding> {
    if (isTauriEnvironment('internal-marker')) return transitionDesktopSession(null);
    const nextEpoch = bumpTravelClientSessionEpoch();
    return {
      activeProfileId: 'local',
      authMode: 'browser_preview',
      sessionEpoch: nextEpoch,
      verifiedAt: null,
    };
  },

  /**
   * 同步当前账号会话到 Rust 后端：
   * - 传入 Supabase access_token 时由后端独立向受信任项目 `/auth/v1/user` 验签并绑定权威 `user.id`；
   * - 传入 null 时立即递增世代并撤销云端认证态，回到本地离线分区 (`local`)。
   */
  async bindSession(accessToken?: string | null): Promise<TravelSessionBinding> {
    const token = resolveAccessToken(accessToken);
    if (!token) {
      return this.revokeSession();
    }
    if (isTauriEnvironment('internal-marker')) return transitionDesktopSession(token);
    const nextEpoch = bumpTravelClientSessionEpoch();
    return {
      activeProfileId: 'local',
      authMode: 'browser_preview',
      sessionEpoch: nextEpoch,
      verifiedAt: null,
    };
  },

  async getWorkspace(
    expectedProfileId?: string | null,
    accessToken?: string | null
  ): Promise<TravelWorkspaceSnapshot> {
    const pid = normalizeTravelProfileId(expectedProfileId);
    if (isTauriEnvironment('internal-marker')) {
      return invoke<TravelWorkspaceSnapshot>('travel_get_workspace', {
        ...await desktopSessionArgs(pid, accessToken),
      });
    }
    // 浏览器预览模式仅提供按账号隔离的足迹打卡，严禁将护照/签证存入 localStorage
    const checkins = loadBrowserCheckins(pid);
    return {
      profileId: pid,
      authMode: 'browser_preview',
      sessionEpoch: clientSessionEpoch,
      chinaCheckins: checkins.chinaCheckins,
      worldCheckins: checkins.worldCheckins,
      passports: [],
      visas: [],
      encryptionProvider: 'unavailable',
      documentsWritable: false,
      legacyScrubPending: false,
      legacyScrubError: null,
      scrubVerifiedVersion: null,
      legacyBackupScanStatus: 'none_found',
      legacyBackupScanMessage: null,
      legacyBackups: [],
    };
  },

  async retryLegacyScrub(
    expectedProfileId?: string | null,
    accessToken?: string | null
  ): Promise<TravelWorkspaceSnapshot> {
    if (!isTauriEnvironment('internal-marker')) {
      throw new Error(BROWSER_DOC_BLOCKED_MSG);
    }
    const pid = normalizeTravelProfileId(expectedProfileId);
    return invoke<TravelWorkspaceSnapshot>('travel_retry_legacy_scrub', {
      ...await desktopSessionArgs(pid, accessToken),
    });
  },

  async shredLegacyBackup(
    fileName: string,
    expectedSha256: string,
    expectedProfileId?: string | null,
    accessToken?: string | null
  ): Promise<boolean> {
    if (!isTauriEnvironment('internal-marker')) {
      throw new Error(BROWSER_DOC_BLOCKED_MSG);
    }
    const pid = normalizeTravelProfileId(expectedProfileId);
    return invoke<boolean>('travel_shred_legacy_backup', {
      fileName,
      expectedSha256,
      ...await desktopSessionArgs(pid, accessToken),
    });
  },

  async upsertChinaCheckin(
    expectedProfileId: string | null | undefined,
    input: UpsertChinaCityCheckinInput
  ): Promise<ChinaCityCheckin> {
    const pid = normalizeTravelProfileId(expectedProfileId);
    if (isTauriEnvironment('internal-marker')) {
      return invoke<ChinaCityCheckin>('travel_upsert_china_checkin', {
        ...await desktopSessionArgs(pid),
        input,
      });
    }
    const store = loadBrowserCheckins(pid);
    const now = nowIso();
    const existing = store.chinaCheckins.find((c) => c.adcode === input.adcode);
    const next: ChinaCityCheckin = {
      adcode: input.adcode.trim(),
      cityName: input.cityName.trim(),
      provinceCode: input.provinceCode.trim(),
      provinceName: input.provinceName.trim(),
      status: input.status,
      visitCount: Math.max(1, input.visitCount ?? 1),
      firstVisitedOn: input.firstVisitedOn?.trim() || null,
      lastVisitedOn: input.lastVisitedOn?.trim() || input.firstVisitedOn?.trim() || null,
      notes: input.notes?.trim() || null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    store.chinaCheckins = [next, ...store.chinaCheckins.filter((c) => c.adcode !== next.adcode)];
    saveBrowserCheckins(pid, store);
    return next;
  },

  async batchImportChinaCheckins(
    expectedProfileId: string | null | undefined,
    items: UpsertChinaCityCheckinInput[],
    alsoLightChinaWorld = true
  ): Promise<number> {
    const pid = normalizeTravelProfileId(expectedProfileId);
    if (isTauriEnvironment('internal-marker')) {
      return invoke<number>('travel_batch_import_china_checkins', {
        ...await desktopSessionArgs(pid),
        items,
        alsoLightChinaWorld,
      });
    }
    const store = loadBrowserCheckins(pid);
    const existingAdcodes = new Set(store.chinaCheckins.map((c) => c.adcode));
    const insertedCities: string[] = [];
    const now = nowIso();
    let insertedCount = 0;

    // 仅新增缺失城市，保留已有城市的手填次数、日期、状态与备注
    for (const item of items) {
      const adcode = item.adcode.trim();
      const cityName = item.cityName.trim();
      if (!adcode || !cityName || existingAdcodes.has(adcode)) {
        continue;
      }
      existingAdcodes.add(adcode);
      const next: ChinaCityCheckin = {
        adcode,
        cityName,
        provinceCode: item.provinceCode.trim(),
        provinceName: item.provinceName.trim(),
        status: item.status,
        visitCount: Math.max(1, item.visitCount ?? 1),
        firstVisitedOn: item.firstVisitedOn?.trim() || null,
        lastVisitedOn: item.lastVisitedOn?.trim() || item.firstVisitedOn?.trim() || null,
        notes: item.notes?.trim() || null,
        createdAt: now,
        updatedAt: now,
      };
      store.chinaCheckins = [next, ...store.chinaCheckins];
      insertedCities.push(cityName);
      insertedCount += 1;
    }

    if (alsoLightChinaWorld && items.length > 0) {
      const existingChina = store.worldCheckins.find((c) => c.isoCode.toUpperCase() === 'CN');
      if (existingChina) {
        // 已有中国记录只更新点亮状态，绝不重写用户手填的次数、日期、城市名单与备注
        if (existingChina.status !== 'visited') {
          const updatedChina: WorldCountryCheckin = {
            ...existingChina,
            status: 'visited',
            updatedAt: now,
          };
          store.worldCheckins = [
            updatedChina,
            ...store.worldCheckins.filter((c) => c.isoCode.toUpperCase() !== 'CN'),
          ];
        }
      } else {
        const createdChina: WorldCountryCheckin = {
          isoCode: 'CN',
          nameZh: '中国',
          nameEn: 'CN',
          continent: '亚洲',
          status: 'visited',
          visitCount: Math.max(1, insertedCount),
          visitedCities: insertedCities.length > 0 ? insertedCities.join('、') : null,
          firstVisitedOn: null,
          lastVisitedOn: null,
          notes: '由用户确认导入的国内足迹',
          createdAt: now,
          updatedAt: now,
        };
        store.worldCheckins = [createdChina, ...store.worldCheckins];
      }
    }

    saveBrowserCheckins(pid, store);
    return insertedCount;
  },

  async deleteChinaCheckin(
    expectedProfileId: string | null | undefined,
    adcode: string
  ): Promise<boolean> {
    const pid = normalizeTravelProfileId(expectedProfileId);
    if (isTauriEnvironment('internal-marker')) {
      return invoke<boolean>('travel_delete_china_checkin', {
        ...await desktopSessionArgs(pid),
        adcode,
      });
    }
    const store = loadBrowserCheckins(pid);
    const before = store.chinaCheckins.length;
    store.chinaCheckins = store.chinaCheckins.filter((c) => c.adcode !== adcode);
    saveBrowserCheckins(pid, store);
    return store.chinaCheckins.length < before;
  },

  async upsertWorldCheckin(
    expectedProfileId: string | null | undefined,
    input: UpsertWorldCountryCheckinInput
  ): Promise<WorldCountryCheckin> {
    const pid = normalizeTravelProfileId(expectedProfileId);
    if (isTauriEnvironment('internal-marker')) {
      return invoke<WorldCountryCheckin>('travel_upsert_world_checkin', {
        ...await desktopSessionArgs(pid),
        input,
      });
    }
    const store = loadBrowserCheckins(pid);
    const now = nowIso();
    const isoCode = input.isoCode.trim().toUpperCase();
    const existing = store.worldCheckins.find((c) => c.isoCode === isoCode);
    const next: WorldCountryCheckin = {
      isoCode,
      nameZh: input.nameZh.trim(),
      nameEn: input.nameEn.trim(),
      continent: input.continent.trim(),
      status: input.status,
      visitCount: Math.max(1, input.visitCount ?? 1),
      visitedCities: input.visitedCities?.trim() || null,
      firstVisitedOn: input.firstVisitedOn?.trim() || null,
      lastVisitedOn: input.lastVisitedOn?.trim() || input.firstVisitedOn?.trim() || null,
      notes: input.notes?.trim() || null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    store.worldCheckins = [next, ...store.worldCheckins.filter((c) => c.isoCode !== isoCode)];
    saveBrowserCheckins(pid, store);
    return next;
  },

  async deleteWorldCheckin(
    expectedProfileId: string | null | undefined,
    isoCode: string
  ): Promise<boolean> {
    const pid = normalizeTravelProfileId(expectedProfileId);
    if (isTauriEnvironment('internal-marker')) {
      return invoke<boolean>('travel_delete_world_checkin', {
        ...await desktopSessionArgs(pid),
        isoCode,
      });
    }
    const store = loadBrowserCheckins(pid);
    const upper = isoCode.trim().toUpperCase();
    const before = store.worldCheckins.length;
    store.worldCheckins = store.worldCheckins.filter((c) => c.isoCode !== upper);
    saveBrowserCheckins(pid, store);
    return store.worldCheckins.length < before;
  },

  async savePassport(
    expectedProfileId: string | null | undefined,
    input: SavePassportInput
  ): Promise<PassportRecord> {
    if (!isTauriEnvironment('internal-marker')) {
      throw new Error(BROWSER_DOC_BLOCKED_MSG);
    }
    const pid = normalizeTravelProfileId(expectedProfileId);
    return invoke<PassportRecord>('travel_save_passport', {
      ...await desktopSessionArgs(pid),
      input,
    });
  },

  async revealPassportNumber(
    expectedProfileId: string | null | undefined,
    id: string
  ): Promise<string> {
    if (!isTauriEnvironment('internal-marker')) {
      throw new Error(BROWSER_DOC_BLOCKED_MSG);
    }
    const pid = normalizeTravelProfileId(expectedProfileId);
    return invoke<string>('travel_reveal_passport_number', {
      ...await desktopSessionArgs(pid),
      id,
    });
  },

  async deletePassport(expectedProfileId: string | null | undefined, id: string): Promise<boolean> {
    if (!isTauriEnvironment('internal-marker')) {
      throw new Error(BROWSER_DOC_BLOCKED_MSG);
    }
    const pid = normalizeTravelProfileId(expectedProfileId);
    return invoke<boolean>('travel_delete_passport', {
      ...await desktopSessionArgs(pid),
      id,
    });
  },

  async saveVisa(
    expectedProfileId: string | null | undefined,
    input: SaveVisaInput
  ): Promise<VisaRecord> {
    if (!isTauriEnvironment('internal-marker')) {
      throw new Error(BROWSER_DOC_BLOCKED_MSG);
    }
    const pid = normalizeTravelProfileId(expectedProfileId);
    return invoke<VisaRecord>('travel_save_visa', {
      ...await desktopSessionArgs(pid),
      input,
    });
  },

  async revealVisaNumber(
    expectedProfileId: string | null | undefined,
    id: string
  ): Promise<string | null> {
    if (!isTauriEnvironment('internal-marker')) {
      throw new Error(BROWSER_DOC_BLOCKED_MSG);
    }
    const pid = normalizeTravelProfileId(expectedProfileId);
    return invoke<string | null>('travel_reveal_visa_number', {
      ...await desktopSessionArgs(pid),
      id,
    });
  },

  async deleteVisa(expectedProfileId: string | null | undefined, id: string): Promise<boolean> {
    if (!isTauriEnvironment('internal-marker')) {
      throw new Error(BROWSER_DOC_BLOCKED_MSG);
    }
    const pid = normalizeTravelProfileId(expectedProfileId);
    return invoke<boolean>('travel_delete_visa', {
      ...await desktopSessionArgs(pid),
      id,
    });
  },
};
