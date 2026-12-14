/** 从旅行和运动记录生成足迹、轨迹和地区统计。 */

import type {
  ChinaCityCheckin,
  PassportDocumentType,
  VisaCategory,
  VisaEntryType,
  VisaRecord,
  WorldCountryCheckin,
} from '@personal-hub/contracts';

export interface GeoAreaCoordinateMeta {
  id: string;
  name: string;
  areaKm2: number;
  lng: number;
  lat: number;
}

export interface ChinaFootprintStats {
  litProvincesCount: number;
  litCitiesCount: number;
  wishlistCount: number;
  unlockedAreaKm2: number;
  unlockedAreaPercent: number;
  southernmost: { adcode: string; cityName: string; lat: number } | null;
  northernmost: { adcode: string; cityName: string; lat: number } | null;
  easternmost: { adcode: string; cityName: string; lng: number } | null;
  westernmost: { adcode: string; cityName: string; lng: number } | null;
}

export interface WorldFootprintStats {
  litCountriesCount: number;
  litContinentsCount: number;
  wishlistCount: number;
  unlockedAreaKm2: number;
  unlockedAreaPercent: number;
  /** 仅包含当前处于有效期内（不含未生效/已过期/待审批/已作废）的签证 ISO 集合 */
  activeVisaIsoCodes: Set<string>;
  southernmost: { isoCode: string; nameZh: string; lat: number } | null;
  northernmost: { isoCode: string; nameZh: string; lat: number } | null;
  continentCounts: Record<string, number>;
}

export interface PassportValidityState {
  daysRemaining: number;
  severity: 'expired' | 'warn_6m' | 'ok' | 'invalid_dates';
  label: string;
  thresholdNote: string | null;
  progressPercent: number;
}

export type EffectiveVisaStatus =
  | 'active'
  | 'expiring_soon'
  | 'not_yet_active'
  | 'invalid_dates'
  | 'expired'
  | 'pending'
  | 'cancelled';

export interface VisaValidityState {
  effectiveStatus: EffectiveVisaStatus;
  daysRemaining: number;
  daysUntilStart: number;
  label: string;
  progressPercent: number;
}

export const PASSPORT_DOC_TYPE_LABELS: Record<PassportDocumentType, string> = {
  ordinary_passport: '普通因私护照',
  hk_macao_pass: '往来港澳通行证',
  taiwan_pass: '往来台湾通行证',
  other: '其他出入境证件',
};

export const VISA_CATEGORY_LABELS: Record<VisaCategory, string> = {
  tourist: '旅游签',
  business: '商务签',
  student: '留学签',
  family: '探亲访友',
  transit: '过境签',
  evisa: '电子签 (e-Visa)',
  endorsement: '港澳/台湾签注',
  other: '其他类型',
};

export const VISA_ENTRY_TYPE_LABELS: Record<VisaEntryType, string> = {
  single: '单次入境',
  double: '两次入境',
  multiple: '多次往返',
};

/**
 * 敏感证件号脱敏（例如 EJ1234567 -> EJ1****67）
 */
export function maskSensitiveCode(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '—';
  if (trimmed.length <= 5) return '*'.repeat(trimmed.length);
  if (trimmed.length <= 6) {
    return `${trimmed.slice(0, 2)}${'*'.repeat(trimmed.length - 3)}${trimmed.slice(-1)}`;
  }
  const head = trimmed.slice(0, 3);
  const tail = trimmed.slice(-2);
  return `${head}${'*'.repeat(Math.min(6, Math.max(3, trimmed.length - 5)))}${tail}`;
}

function parseIsoDayMs(dateStr: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  return year > 0 && date.getUTCFullYear() === year &&
    date.getUTCMonth() === month && date.getUTCDate() === day ? date.getTime() : null;
}

function diffDaysFromToday(targetDateStr: string, now: Date): number {
  const targetMs = parseIsoDayMs(targetDateStr);
  if (targetMs === null) return 0;
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((targetMs - todayUtc) / 86_400_000);
}

/**
 * 计算护照有效期状态与出国 6 个月（180 天）门槛预警
 */
export function computePassportValidity(
  issueDate: string,
  expiryDate: string,
  now: Date = new Date()
): PassportValidityState {
  const daysRemaining = diffDaysFromToday(expiryDate, now);
  const issueMs = parseIsoDayMs(issueDate);
  const expiryMs = parseIsoDayMs(expiryDate);
  if (issueMs === null || expiryMs === null || expiryMs < issueMs) {
    return { daysRemaining, severity: 'invalid_dates', label: '日期需修正', thresholdNote: null, progressPercent: 0 };
  }
  const totalSpanDays =
    issueMs !== null && expiryMs !== null && expiryMs > issueMs
      ? Math.max(1, Math.round((expiryMs - issueMs) / 86_400_000))
      : 3650;

  const progressPercent = Math.max(
    0,
    Math.min(100, Math.round((Math.max(0, daysRemaining) / totalSpanDays) * 100))
  );

  if (daysRemaining < 0) {
    return {
      daysRemaining,
      severity: 'expired',
      label: `已过期 ${Math.abs(daysRemaining)} 天`,
      thresholdNote: '证件已失效，需换发新证后方可出入境',
      progressPercent: 0,
    };
  }

  if (daysRemaining < 180) {
    return {
      daysRemaining,
      severity: 'warn_6m',
      label: `剩余 ${daysRemaining} 天（不足 6 个月）`,
      thresholdNote: '绝大多数国家要求入境时护照有效期不少于 6 个月，建议尽快换发',
      progressPercent,
    };
  }

  const years = Math.floor(daysRemaining / 365);
  const months = Math.floor((daysRemaining % 365) / 30);
  const label =
    years > 0
      ? months > 0
        ? `剩余 ${years} 年 ${months} 个月`
        : `剩余 ${years} 年`
      : `剩余 ${Math.max(1, months)} 个月`;

  return {
    daysRemaining,
    severity: 'ok',
    label,
    thresholdNote: null,
    progressPercent,
  };
}

/**
 * 计算签证实时生效状态：
 * - 严格校验生效区间 `issueDate <= today <= expiryDate`；
 * - 若 `today < issueDate`（未来才生效），返回 `not_yet_active`，绝不提前计入地图有效签证高亮。
 */
export function computeVisaValidity(visa: VisaRecord, now: Date = new Date()): VisaValidityState {
  const daysRemaining = diffDaysFromToday(visa.expiryDate, now);
  const daysUntilStart = diffDaysFromToday(visa.issueDate, now);
  const issueMs = parseIsoDayMs(visa.issueDate);
  const expiryMs = parseIsoDayMs(visa.expiryDate);
  if (issueMs === null || expiryMs === null || expiryMs < issueMs) {
    return { daysRemaining, daysUntilStart, effectiveStatus: 'invalid_dates', label: '日期需修正', progressPercent: 0 };
  }
  const totalSpanDays =
    issueMs !== null && expiryMs !== null && expiryMs > issueMs
      ? Math.max(1, Math.round((expiryMs - issueMs) / 86_400_000))
      : 365;
  const progressPercent = Math.max(
    0,
    Math.min(100, Math.round((Math.max(0, daysRemaining) / totalSpanDays) * 100))
  );

  if (visa.status === 'cancelled') {
    return {
      effectiveStatus: 'cancelled',
      daysRemaining,
      daysUntilStart,
      label: '已注销/作废',
      progressPercent: 0,
    };
  }

  if (visa.status === 'pending') {
    return {
      effectiveStatus: 'pending',
      daysRemaining,
      daysUntilStart,
      label: '申请办理中',
      progressPercent: 100,
    };
  }

  if (visa.status === 'expired' || daysRemaining < 0) {
    return {
      effectiveStatus: 'expired',
      daysRemaining,
      daysUntilStart,
      label: daysRemaining < 0 ? `已过期 ${Math.abs(daysRemaining)} 天` : '已过期',
      progressPercent: 0,
    };
  }

  if (daysUntilStart > 0) {
    return {
      effectiveStatus: 'not_yet_active',
      daysRemaining,
      daysUntilStart,
      label: `未生效 · ${daysUntilStart} 天后生效`,
      progressPercent: 0,
    };
  }

  if (daysRemaining <= 60) {
    return {
      effectiveStatus: 'expiring_soon',
      daysRemaining,
      daysUntilStart,
      label: `剩余 ${daysRemaining} 天到期`,
      progressPercent,
    };
  }

  const years = Math.floor(daysRemaining / 365);
  const months = Math.floor((daysRemaining % 365) / 30);
  const label =
    years > 0
      ? months > 0
        ? `剩余 ${years} 年 ${months} 个月`
        : `剩余 ${years} 年`
      : `剩余 ${daysRemaining} 天`;

  return {
    effectiveStatus: 'active',
    daysRemaining,
    daysUntilStart,
    label,
    progressPercent,
  };
}

/**
 * 计算中国全国足迹统计：点亮省数、市数、国土面积解锁百分比与四极城市
 */
export function computeChinaFootprintStats(
  checkins: ChinaCityCheckin[],
  cityMetaMap: ReadonlyMap<string, GeoAreaCoordinateMeta>,
  totalChinaAreaKm2: number
): ChinaFootprintStats {
  const visited = checkins.filter((c) => c.status === 'visited');
  const wishlistCount = checkins.filter((c) => c.status === 'wishlist').length;
  const provinceSet = new Set<string>();
  let unlockedAreaKm2 = 0;

  let southernmost: ChinaFootprintStats['southernmost'] = null;
  let northernmost: ChinaFootprintStats['northernmost'] = null;
  let easternmost: ChinaFootprintStats['easternmost'] = null;
  let westernmost: ChinaFootprintStats['westernmost'] = null;

  for (const item of visited) {
    provinceSet.add(item.provinceCode || item.adcode.slice(0, 2) + '0000');
    const meta = cityMetaMap.get(item.adcode);
    if (!meta) continue;
    unlockedAreaKm2 += meta.areaKm2;

    if (!southernmost || meta.lat < southernmost.lat) {
      southernmost = { adcode: item.adcode, cityName: item.cityName, lat: meta.lat };
    }
    if (!northernmost || meta.lat > northernmost.lat) {
      northernmost = { adcode: item.adcode, cityName: item.cityName, lat: meta.lat };
    }
    if (!easternmost || meta.lng > easternmost.lng) {
      easternmost = { adcode: item.adcode, cityName: item.cityName, lng: meta.lng };
    }
    if (!westernmost || meta.lng < westernmost.lng) {
      westernmost = { adcode: item.adcode, cityName: item.cityName, lng: meta.lng };
    }
  }

  const denominator = totalChinaAreaKm2 > 0 ? totalChinaAreaKm2 : 9_600_000;
  const unlockedAreaPercent = Math.min(100, Number(((unlockedAreaKm2 / denominator) * 100).toFixed(2)));

  return {
    litProvincesCount: provinceSet.size,
    litCitiesCount: visited.length,
    wishlistCount,
    unlockedAreaKm2: Math.round(unlockedAreaKm2),
    unlockedAreaPercent,
    southernmost,
    northernmost,
    easternmost,
    westernmost,
  };
}

export type WorldFootprintMark = Pick<WorldCountryCheckin, 'isoCode' | 'nameZh' | 'continent' | 'status'>;

export function buildWorldFootprintMarks(
  worldCheckins: readonly WorldCountryCheckin[],
  hasChinaCityVisits: boolean
): Map<string, WorldFootprintMark> {
  const marks = new Map<string, WorldFootprintMark>();
  for (const checkin of worldCheckins) {
    const isoCode = checkin.isoCode.toUpperCase();
    // Older city imports wrote a country summary. Derive its status from current city records.
    if (isoCode === 'CN' && checkin.status === 'visited' &&
        checkin.notes === '由用户确认导入的国内足迹' && !checkin.firstVisitedOn && !checkin.lastVisitedOn) {
      continue;
    }
    marks.set(isoCode, {
      isoCode, nameZh: checkin.nameZh, continent: checkin.continent, status: checkin.status,
    });
  }
  if (hasChinaCityVisits) {
    const country = marks.get('CN');
    marks.set('CN', {
      isoCode: 'CN', nameZh: country?.nameZh || '中国', continent: country?.continent || '亚洲', status: 'visited',
    });
  }
  return marks;
}

/**
 * 计算全球足迹统计与有效签证国家集合（严格排除未生效与已过期签证）
 */
export function computeWorldFootprintStats(
  checkins: readonly WorldFootprintMark[],
  visas: VisaRecord[],
  countryMetaMap: ReadonlyMap<string, GeoAreaCoordinateMeta>,
  totalWorldAreaKm2: number,
  now: Date = new Date()
): WorldFootprintStats {
  const visited = checkins.filter((c) => c.status === 'visited');
  const wishlistCount = checkins.filter((c) => c.status === 'wishlist').length;
  const continentCounts: Record<string, number> = {};
  let unlockedAreaKm2 = 0;

  let southernmost: WorldFootprintStats['southernmost'] = null;
  let northernmost: WorldFootprintStats['northernmost'] = null;

  for (const item of visited) {
    const cont = item.continent || '其他';
    continentCounts[cont] = (continentCounts[cont] ?? 0) + 1;

    const meta = countryMetaMap.get(item.isoCode.toUpperCase());
    if (!meta) continue;
    unlockedAreaKm2 += meta.areaKm2;

    if (!southernmost || meta.lat < southernmost.lat) {
      southernmost = { isoCode: item.isoCode, nameZh: item.nameZh, lat: meta.lat };
    }
    if (!northernmost || meta.lat > northernmost.lat) {
      northernmost = { isoCode: item.isoCode, nameZh: item.nameZh, lat: meta.lat };
    }
  }

  const activeVisaIsoCodes = new Set<string>();
  for (const visa of visas) {
    const vState = computeVisaValidity(visa, now);
    if (vState.effectiveStatus === 'active' || vState.effectiveStatus === 'expiring_soon') {
      activeVisaIsoCodes.add(visa.countryIsoCode.toUpperCase());
    }
  }

  const denominator = totalWorldAreaKm2 > 0 ? totalWorldAreaKm2 : 148_940_000;
  const unlockedAreaPercent = Math.min(100, Number(((unlockedAreaKm2 / denominator) * 100).toFixed(2)));

  return {
    litCountriesCount: visited.length,
    litContinentsCount: Object.keys(continentCounts).length,
    wishlistCount,
    unlockedAreaKm2: Math.round(unlockedAreaKm2),
    unlockedAreaPercent,
    activeVisaIsoCodes,
    southernmost,
    northernmost,
    continentCounts,
  };
}
