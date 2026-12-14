/** 解析外部游戏库输入，将有效条目和导入错误分别返回。 */

import { isValidCalendarDate } from '@personal-hub/contracts';
import { gamingPlatforms, type GamePlatform } from './platformAdapter';
import type { GameCategory } from './playtimeStats';
import type { OwnershipStatus } from './platformCatalog';
import type { GamingEntryRecord, ImportLibraryItemInput } from './gamingRepository';

export type ImportFormat = 'auto' | 'csv' | 'json';

export type ImportPreviewRowStatus = 'new' | 'duplicate' | 'invalid';

export interface ImportPreviewRow {
  rowNumber: number;
  status: ImportPreviewRowStatus;
  reason: string | null;
  title: string;
  platformId: GamePlatform | null;
  rawPlatform: string;
  ownershipStatus: OwnershipStatus;
  lifetimeSeconds: number | null;
  originalUnit: 'minutes' | 'seconds';
  externalGameId: string | null;
  category: GameCategory;
  excluded: boolean;
  lastPlayedAt: number | null;
  payload: ImportLibraryItemInput | null;
}

export interface LibraryImportPreview {
  detectedFormat: 'csv' | 'json';
  parseError: string | null;
  rows: ImportPreviewRow[];
  newCount: number;
  duplicateCount: number;
  invalidCount: number;
  validNewItems: ImportLibraryItemInput[];
}

export const GAMING_IMPORT_CSV_TEMPLATE = [
  'title,platform,ownership_status,playtime_minutes,external_id,category,excluded',
  '心灵杀手 2,epic,owned,120,epic-aw2,game,false',
  '极限竞速：地平线 5,xbox,subscription,,xbox-fh5,game,false',
  '巫师 3：狂猎,gog,installed_only,0,gog-1207664643,game,false',
  '塞尔达传说：王国之泪,nintendo,owned,900,,game,false',
].join('\n');

export const GAMING_IMPORT_JSON_TEMPLATE = JSON.stringify(
  {
    version: 1,
    games: [
      {
        title: '心灵杀手 2',
        platform: 'epic',
        ownership_status: 'owned',
        playtime_minutes: 120,
        external_id: 'epic-aw2',
        category: 'game',
        excluded: false,
      },
      {
        title: '极限竞速：地平线 5',
        platform: 'xbox',
        ownership_status: 'subscription',
        playtime_minutes: null,
        external_id: 'xbox-fh5',
        category: 'game',
        excluded: false,
      },
      {
        title: '巫师 3：狂猎',
        platform: 'gog',
        ownership_status: 'installed_only',
        playtime_minutes: 0,
        external_id: 'gog-1207664643',
        category: 'game',
        excluded: false,
      },
    ],
  },
  null,
  2
);

const PLATFORM_ALIAS_MAP: Record<string, GamePlatform> = {
  steam: 'steam',
  playstation: 'playstation',
  ps: 'playstation',
  ps4: 'playstation',
  ps5: 'playstation',
  psn: 'playstation',
  xbox: 'xbox',
  gamepass: 'xbox',
  'xbox / game pass': 'xbox',
  'xbox game pass': 'xbox',
  xgp: 'xbox',
  nintendo: 'nintendo',
  ns: 'nintendo',
  switch: 'nintendo',
  'nintendo switch': 'nintendo',
  epic: 'epic',
  'epic games': 'epic',
  egs: 'epic',
  gog: 'gog',
  'gog galaxy': 'gog',
  ubisoft: 'ubisoft',
  'ubisoft connect': 'ubisoft',
  uplay: 'ubisoft',
  ubi: 'ubisoft',
  ea: 'ea',
  'ea app': 'ea',
  origin: 'ea',
  battlenet: 'battlenet',
  'battle.net': 'battlenet',
  blizzard: 'battlenet',
  战网: 'battlenet',
  riot: 'riot',
  'riot games': 'riot',
  拳头: 'riot',
  heybox: 'heybox',
  小黑盒: 'heybox',
  xiaoheihe: 'heybox',
  android: 'android',
  安卓: 'android',
  ios: 'ios',
  ipados: 'ios',
  'ios / ipados': 'ios',
  iphone: 'ios',
  ipad: 'ios',
  windows: 'windows',
  'windows pc': 'windows',
  pc: 'windows',
  other: 'other',
  其他: 'other',
};

const OWNERSHIP_ALIAS_MAP: Record<string, OwnershipStatus> = {
  owned: 'owned',
  已拥有: 'owned',
  购买: 'owned',
  已购买: 'owned',
  subscription: 'subscription',
  订阅可玩: 'subscription',
  订阅: 'subscription',
  会员: 'subscription',
  installed_only: 'installed_only',
  installed: 'installed_only',
  本机已安装: 'installed_only',
  已安装: 'installed_only',
  played_only: 'played_only',
  仅有游玩记录: 'played_only',
  manual_added: 'manual_added',
  manual: 'manual_added',
  手动添加: 'manual_added',
};

const CATEGORY_ALIAS_MAP: Record<string, GameCategory> = {
  game: 'game',
  游戏: 'game',
  software: 'software',
  软件: 'software',
  工具: 'software',
  unclassified: 'unclassified',
  未分类: 'unclassified',
};

export function normalizePlatformId(raw: unknown): GamePlatform | null {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  if (!key) return null;
  if ((gamingPlatforms as readonly string[]).includes(key)) {
    return key as GamePlatform;
  }
  return PLATFORM_ALIAS_MAP[key] ?? null;
}

export function normalizeOwnershipStatus(raw: unknown): OwnershipStatus | null {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    return 'manual_added';
  }
  if (typeof raw !== 'string') return null;
  return OWNERSHIP_ALIAS_MAP[raw.trim().toLowerCase()] ?? null;
}

export function normalizeCategory(raw: unknown): GameCategory | null {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    return 'game';
  }
  if (typeof raw !== 'string') return null;
  return CATEGORY_ALIAS_MAP[raw.trim().toLowerCase()] ?? null;
}

function normalizeBoolean(raw: unknown): boolean | null {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    return false;
  }
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') {
    if (raw === 0) return false;
    if (raw === 1) return true;
    return null;
  }
  if (typeof raw === 'string') {
    const k = raw.trim().toLowerCase();
    if (['true', '1', 'yes', 'y', '是'].includes(k)) return true;
    if (['false', '0', 'no', 'n', '否'].includes(k)) return false;
  }
  return null;
}

function parseOptionalNonNegativeNumber(raw: unknown): { provided: boolean; value: number | null; valid: boolean } {
  if (raw === undefined || raw === null) {
    return { provided: false, value: null, valid: true };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed === '-' || trimmed === '未知' || trimmed.toLowerCase() === 'null') {
      return { provided: false, value: null, valid: true };
    }
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num < 0) {
      return { provided: true, value: null, valid: false };
    }
    return { provided: true, value: num, valid: true };
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) {
      return { provided: true, value: null, valid: false };
    }
    return { provided: true, value: raw, valid: true };
  }
  return { provided: true, value: null, valid: false };
}

function isSupportedPlayDate(value: string): boolean {
  const date = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const year = Number(date.slice(0, 4));
  return year >= 1970 && year <= 2100 && isValidCalendarDate(date);
}

export function parseCalendarDateToUnixSeconds(dateStr: string): number | null {
  if (!isSupportedPlayDate(dateStr)) return null;
  const [y, m, d] = dateStr.trim().split('-').map(Number);
  const ms = Date.UTC(y, m - 1, d, 0, 0, 0, 0);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : null;
}

export function parseOptionalLastPlayed(
  raw: unknown
): { provided: boolean; valid: boolean; value: number | null; error?: string } {
  if (raw === undefined || raw === null) {
    return { provided: false, valid: true, value: null };
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw <= 0) {
      return { provided: true, valid: false, value: null, error: '时间戳必须为正整数' };
    }
    if (raw > 4_102_444_800) {
      return { provided: true, valid: false, value: null, error: '时间戳超出合理上限（不超过 2100 年）' };
    }
    return { provided: true, valid: true, value: raw };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '-' || trimmed === '未知' || trimmed.toLowerCase() === 'null') {
      return { provided: false, valid: true, value: null };
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      if (!isSupportedPlayDate(trimmed)) {
        return {
          provided: true,
          valid: false,
          value: null,
          error: `无效公历日期「${trimmed}」（如 2026-02-30 不合法）`,
        };
      }
      const val = parseCalendarDateToUnixSeconds(trimmed);
      return { provided: true, valid: true, value: val };
    }
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (!Number.isFinite(n) || n <= 0) {
        return { provided: true, valid: false, value: null, error: '时间戳必须为正整数' };
      }
      if (n > 4_102_444_800) {
        return { provided: true, valid: false, value: null, error: '时间戳超出合理上限（不超过 2100 年）' };
      }
      return { provided: true, valid: true, value: Math.floor(n) };
    }
    return {
      provided: true,
      valid: false,
      value: null,
      error: `无法识别的日期格式「${trimmed}」（请使用 YYYY-MM-DD 或秒级时间戳）`,
    };
  }
  return { provided: true, valid: false, value: null, error: '日期格式无效' };
}

/**
 * 严格 RFC 4180 CSV 解析器（支持 UTF-8 BOM、引号内逗号、双引号转义、CRLF/LF）
 */
export function parseCsvMatrix(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.trim().length > 0));
}

function pickField(obj: Record<string, unknown>, aliases: readonly string[]): unknown {
  const lowerKeyMap = new Map<string, unknown>();
  for (const [k, v] of Object.entries(obj)) {
    lowerKeyMap.set(k.trim().toLowerCase(), v);
  }
  for (const alias of aliases) {
    const val = lowerKeyMap.get(alias.toLowerCase());
    if (val !== undefined) return val;
  }
  return undefined;
}

export function buildLibraryImportPreview(
  rawText: string,
  format: ImportFormat,
  defaultPlatform: GamePlatform | null,
  existingEntries: readonly GamingEntryRecord[]
): LibraryImportPreview {
  const trimmed = rawText.replace(/^\uFEFF/, '').trim();
  const detectedFormat: 'csv' | 'json' =
    format === 'csv' || format === 'json'
      ? format
      : trimmed.startsWith('[') || trimmed.startsWith('{')
      ? 'json'
      : 'csv';

  if (!trimmed) {
    return {
      detectedFormat,
      parseError: '请上传 CSV / JSON 文件或粘贴待导入内容',
      rows: [],
      newCount: 0,
      duplicateCount: 0,
      invalidCount: 0,
      validNewItems: [],
    };
  }

  let rawObjects: Array<{ rowNumber: number; record: Record<string, unknown> }>;

  if (detectedFormat === 'json') {
    try {
      const parsed = JSON.parse(trimmed);
      let list: unknown;
      if (Array.isArray(parsed)) {
        list = parsed;
      } else if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        list = obj.games ?? obj.items ?? obj.records;
      }
      if (!Array.isArray(list)) {
        return {
          detectedFormat: 'json',
          parseError: 'JSON 格式需为游戏数组 [...]，或包含 games / items / records 数组的对象',
          rows: [],
          newCount: 0,
          duplicateCount: 0,
          invalidCount: 0,
          validNewItems: [],
        };
      }
      rawObjects = list.map((item, idx) => ({
        rowNumber: idx + 1,
        record: item && typeof item === 'object' && !Array.isArray(item)
          ? (item as Record<string, unknown>)
          : {},
      }));
    } catch (err) {
      return {
        detectedFormat: 'json',
        parseError: `JSON 解析失败：${err instanceof Error ? err.message : '语法错误'}`,
        rows: [],
        newCount: 0,
        duplicateCount: 0,
        invalidCount: 0,
        validNewItems: [],
      };
    }
  } else {
    const matrix = parseCsvMatrix(trimmed);
    if (matrix.length < 2) {
      return {
        detectedFormat: 'csv',
        parseError: 'CSV 至少需要包含表头行和 1 条数据行',
        rows: [],
        newCount: 0,
        duplicateCount: 0,
        invalidCount: 0,
        validNewItems: [],
      };
    }
    const headers = matrix[0].map((h) => h.trim());
    rawObjects = matrix.slice(1).map((cols, idx) => {
      const rec: Record<string, unknown> = {};
      headers.forEach((header, colIdx) => {
        if (header) rec[header] = cols[colIdx] ?? '';
      });
      return { rowNumber: idx + 2, record: rec };
    });
  }

  // 构建现有导入条目去重索引（仅针对导入来源条目）
  // 1. 若有显式外部 ID，以 (platformId, externalGameId) 为唯一依据，同名但外部 ID 不同的条目允许共存
  // 2. 只有缺少外部 ID 时，才按 (platformId, lower(trim(title))) 兜底去重
  // 3. 记录已存在显式外部 ID 的同名条目，以便对缺少外部 ID 的同名条目报出歧义
  const existingExplicitExtIds = new Set<string>();
  const existingFallbackTitleKeys = new Set<string>();
  const existingTitlesWithExplicitExt = new Set<string>();

  for (const e of existingEntries) {
    if (e.preferredSource === 'import' || e.librarySource === 'import') {
      const ext = e.externalGameId.trim();
      const isTitleFallback =
        ext.toLowerCase().startsWith('import:title:') ||
        ext.toLowerCase().startsWith('import:');
      const titleKey = `${e.platformId}::${e.title.trim().toLowerCase()}`;

      if (!isTitleFallback && ext.length > 0) {
        existingExplicitExtIds.add(`${e.platformId}::${ext.toLowerCase()}`);
        existingTitlesWithExplicitExt.add(titleKey);
      } else {
        existingFallbackTitleKeys.add(titleKey);
      }
    }
  }

  const seenExplicitExtKeys = new Set<string>();
  const seenFallbackTitleKeys = new Set<string>();
  const seenTitlesWithExplicitExt = new Set<string>();

  const rows: ImportPreviewRow[] = [];
  const validNewItems: ImportLibraryItemInput[] = [];
  let newCount = 0;
  let duplicateCount = 0;
  let invalidCount = 0;

  for (const { rowNumber, record } of rawObjects) {
    const rawTitle = pickField(record, ['title', 'name', '游戏名称', '名称', '标题']);
    const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';

    const rawPlatformVal = pickField(record, ['platform', 'platform_id', 'platformid', '平台']);
    const rawPlatformStr = typeof rawPlatformVal === 'string' ? rawPlatformVal.trim() : '';
    const platformId = rawPlatformStr
      ? normalizePlatformId(rawPlatformStr)
      : defaultPlatform;

    const rawOwnership = pickField(record, [
      'ownership_status',
      'ownershipstatus',
      'ownership',
      '拥有状态',
      '状态',
    ]);
    const ownershipStatus = normalizeOwnershipStatus(rawOwnership);

    const rawCategory = pickField(record, ['category', '分类', '类型']);
    const category = normalizeCategory(rawCategory);

    const rawExcluded = pickField(record, ['excluded', '排除统计', '是否排除']);
    const excluded = normalizeBoolean(rawExcluded);

    const rawExtId = pickField(record, [
      'external_id',
      'external_game_id',
      'externalgameid',
      'externalid',
      'appid',
      '外部id',
      '游戏id',
    ]);
    const externalGameId =
      typeof rawExtId === 'string' && rawExtId.trim().length > 0
        ? rawExtId.trim()
        : typeof rawExtId === 'number' && Number.isFinite(rawExtId)
        ? String(rawExtId)
        : null;

    const rawMinutes = pickField(record, [
      'playtime_minutes',
      'playtimeminutes',
      'minutes',
      '游玩分钟',
      '时长(分钟)',
      '时长分钟',
    ]);
    const rawHours = pickField(record, [
      'playtime_hours',
      'playtimehours',
      'hours',
      '游玩小时',
      '时长(小时)',
      '时长小时',
    ]);
    const rawSeconds = pickField(record, [
      'playtime_seconds',
      'playtimeseconds',
      'lifetime_seconds',
      'lifetimeseconds',
      'seconds',
      '游玩秒数',
    ]);

    const parsedSec = parseOptionalNonNegativeNumber(rawSeconds);
    const parsedMin = parseOptionalNonNegativeNumber(rawMinutes);
    const parsedHour = parseOptionalNonNegativeNumber(rawHours);

    const errors: string[] = [];
    if (!title) errors.push('缺少游戏名称');
    if (title.length > 160) errors.push('游戏名称超过 160 字符');
    if (!platformId) {
      errors.push(rawPlatformStr ? `不支持的平台「${rawPlatformStr}」` : '缺少所属平台');
    }
    if (!ownershipStatus) {
      errors.push(`无效拥有状态「${String(rawOwnership)}」`);
    }
    if (!category) {
      errors.push(`无效分类「${String(rawCategory)}」`);
    }
    if (excluded === null) {
      errors.push(`无效排除标记「${String(rawExcluded)}」`);
    }

    let lifetimeSeconds: number | null = null;
    let originalUnit: 'minutes' | 'seconds' = 'minutes';
    if (!parsedSec.valid || !parsedMin.valid || !parsedHour.valid) {
      errors.push('游玩时长必须为非负数字（或留空表示未知）');
    } else if (parsedSec.provided && parsedSec.value !== null) {
      lifetimeSeconds = Math.round(parsedSec.value);
      originalUnit = 'seconds';
    } else if (parsedMin.provided && parsedMin.value !== null) {
      lifetimeSeconds = Math.round(parsedMin.value * 60);
      originalUnit = 'minutes';
    } else if (parsedHour.provided && parsedHour.value !== null) {
      lifetimeSeconds = Math.round(parsedHour.value * 3600);
      originalUnit = 'minutes';
    }

    if (lifetimeSeconds !== null && lifetimeSeconds > 365 * 24 * 3600 * 20) {
      errors.push('游玩时长超出合理上限');
    }

    const parsedLastPlayed = parseOptionalLastPlayed(
      pickField(record, ['last_played_at', 'lastplayedat', '最近游玩日期', '最近游玩'])
    );
    if (!parsedLastPlayed.valid) {
      errors.push(parsedLastPlayed.error || '无效的最近游玩日期或时间戳');
    }
    const lastPlayedAt = parsedLastPlayed.value;

    if (errors.length > 0 || !platformId || !ownershipStatus || !category || excluded === null) {
      invalidCount++;
      rows.push({
        rowNumber,
        status: 'invalid',
        reason: errors.join('；'),
        title: title || '(未命名)',
        platformId,
        rawPlatform: rawPlatformStr,
        ownershipStatus: ownershipStatus ?? 'manual_added',
        lifetimeSeconds: null,
        originalUnit,
        externalGameId,
        category: category ?? 'game',
        excluded: excluded ?? false,
        lastPlayedAt,
        payload: null,
      });
      continue;
    }

    const normalizedTitle = title.toLowerCase();
    const titleKey = `${platformId}::${normalizedTitle}`;
    const hasExplicitExtId = externalGameId !== null && externalGameId.trim().length > 0;

    if (hasExplicitExtId) {
      const extKey = `${platformId}::${externalGameId!.trim().toLowerCase()}`;

      // 1. 本次文件内外部 ID 重复
      if (seenExplicitExtKeys.has(extKey)) {
        duplicateCount++;
        rows.push({
          rowNumber,
          status: 'duplicate',
          reason: '本次导入文件内重复外部 ID（将跳过）',
          title,
          platformId,
          rawPlatform: rawPlatformStr || platformId,
          ownershipStatus,
          lifetimeSeconds,
          originalUnit,
          externalGameId,
          category,
          excluded,
          lastPlayedAt,
          payload: null,
        });
        continue;
      }

      // 2. 本机已存在相同外部 ID 记录
      if (existingExplicitExtIds.has(extKey)) {
        duplicateCount++;
        rows.push({
          rowNumber,
          status: 'duplicate',
          reason: '本机已存在同平台同外部 ID 导入记录（将跳过，不重复建项或累加时长）',
          title,
          platformId,
          rawPlatform: rawPlatformStr || platformId,
          ownershipStatus,
          lifetimeSeconds,
          originalUnit,
          externalGameId,
          category,
          excluded,
          lastPlayedAt,
          payload: null,
        });
        continue;
      }

      // 3. 歧义检测：若同批次已有未带外部 ID 的同名项，无法确认版本对应关系
      if (seenFallbackTitleKeys.has(titleKey)) {
        invalidCount++;
        rows.push({
          rowNumber,
          status: 'invalid',
          reason: '同名条目先前缺少外部 ID，存在版本匹配歧义（请为同名条目均补充外部 ID）',
          title,
          platformId,
          rawPlatform: rawPlatformStr || platformId,
          ownershipStatus,
          lifetimeSeconds,
          originalUnit,
          externalGameId,
          category,
          excluded,
          lastPlayedAt,
          payload: null,
        });
        continue;
      }

      // 新增条目
      seenExplicitExtKeys.add(extKey);
      seenTitlesWithExplicitExt.add(titleKey);

      const payload: ImportLibraryItemInput = {
        title,
        platformId,
        ownershipStatus,
        lifetimeSeconds,
        originalUnit,
        externalGameId,
        category,
        excluded,
        lastPlayedAt,
      };

      newCount++;
      validNewItems.push(payload);
      rows.push({
        rowNumber,
        status: 'new',
        reason: null,
        title,
        platformId,
        rawPlatform: rawPlatformStr || platformId,
        ownershipStatus,
        lifetimeSeconds,
        originalUnit,
        externalGameId,
        category,
        excluded,
        lastPlayedAt,
        payload,
      });
    } else {
      // 缺少外部 ID：按同平台名称兜底去重
      // 1. 歧义检测：若已存在带特定外部 ID 的版本，缺少 ID 将引发版本歧义
      if (
        seenTitlesWithExplicitExt.has(titleKey) ||
        existingTitlesWithExplicitExt.has(titleKey)
      ) {
        invalidCount++;
        rows.push({
          rowNumber,
          status: 'invalid',
          reason: '同名游戏已存在特定外部 ID 版本，本条缺少外部 ID 存在歧义（请补充外部 ID 以区分版本）',
          title,
          platformId,
          rawPlatform: rawPlatformStr || platformId,
          ownershipStatus,
          lifetimeSeconds,
          originalUnit,
          externalGameId: null,
          category,
          excluded,
          lastPlayedAt,
          payload: null,
        });
        continue;
      }

      // 2. 本次文件内名称兜底重复
      if (seenFallbackTitleKeys.has(titleKey)) {
        duplicateCount++;
        rows.push({
          rowNumber,
          status: 'duplicate',
          reason: '本次文件缺少外部 ID，按同名兜底判定重复（将跳过）',
          title,
          platformId,
          rawPlatform: rawPlatformStr || platformId,
          ownershipStatus,
          lifetimeSeconds,
          originalUnit,
          externalGameId: null,
          category,
          excluded,
          lastPlayedAt,
          payload: null,
        });
        continue;
      }

      // 3. 本机已存在同名兜底记录
      if (existingFallbackTitleKeys.has(titleKey)) {
        duplicateCount++;
        rows.push({
          rowNumber,
          status: 'duplicate',
          reason: '缺少外部 ID，且本机已存在同名导入条目，按名称兜底判定重复（将跳过）',
          title,
          platformId,
          rawPlatform: rawPlatformStr || platformId,
          ownershipStatus,
          lifetimeSeconds,
          originalUnit,
          externalGameId: null,
          category,
          excluded,
          lastPlayedAt,
          payload: null,
        });
        continue;
      }

      seenFallbackTitleKeys.add(titleKey);

      const fallbackExtId = `import:title:${normalizedTitle}`;
      const payload: ImportLibraryItemInput = {
        title,
        platformId,
        ownershipStatus,
        lifetimeSeconds,
        originalUnit,
        externalGameId: fallbackExtId,
        category,
        excluded,
        lastPlayedAt,
      };

      newCount++;
      validNewItems.push(payload);
      rows.push({
        rowNumber,
        status: 'new',
        reason: null,
        title,
        platformId,
        rawPlatform: rawPlatformStr || platformId,
        ownershipStatus,
        lifetimeSeconds,
        originalUnit,
        externalGameId: fallbackExtId,
        category,
        excluded,
        lastPlayedAt,
        payload,
      });
    }
  }

  return {
    detectedFormat,
    parseError: null,
    rows,
    newCount,
    duplicateCount,
    invalidCount,
    validNewItems,
  };
}
