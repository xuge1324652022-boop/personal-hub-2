/**
 * 个人旅行打卡点亮地图（中国全国地级市 + 全球国家/地区）与护照/签证记录共享契约
 *
 * 安全规范：
 * 1. 所有记录严格按 Personal Hub 账号 `profileId` 分区隔离；
 * 2. `PassportRecord` 与 `VisaRecord` 列表契约物理隔离明文证件号，仅下发脱敏预览与尾号，
 *    完整号码仅在桌面端经 Windows DPAPI 按需解密获取。
 */

export type TravelCheckinStatus = 'visited' | 'wishlist';

export interface ChinaCityCheckin {
  adcode: string;
  cityName: string;
  provinceCode: string;
  provinceName: string;
  status: TravelCheckinStatus;
  visitCount: number;
  firstVisitedOn?: string | null;
  lastVisitedOn?: string | null;
  notes?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertChinaCityCheckinInput {
  adcode: string;
  cityName: string;
  provinceCode: string;
  provinceName: string;
  status: TravelCheckinStatus;
  visitCount?: number;
  firstVisitedOn?: string | null;
  lastVisitedOn?: string | null;
  notes?: string | null;
}

export interface WorldCountryCheckin {
  /** ISO 3166-1 alpha-2 代码（大写，如 CN、HK、MO、JP、SG、AQ） */
  isoCode: string;
  nameZh: string;
  nameEn: string;
  continent: string;
  status: TravelCheckinStatus;
  visitCount: number;
  visitedCities?: string | null;
  firstVisitedOn?: string | null;
  lastVisitedOn?: string | null;
  notes?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertWorldCountryCheckinInput {
  isoCode: string;
  nameZh: string;
  nameEn: string;
  continent: string;
  status: TravelCheckinStatus;
  visitCount?: number;
  visitedCities?: string | null;
  firstVisitedOn?: string | null;
  lastVisitedOn?: string | null;
  notes?: string | null;
}

export type PassportDocumentType =
  | 'ordinary_passport'
  | 'hk_macao_pass'
  | 'taiwan_pass'
  | 'other';

/** 护照列表安全 DTO：物理隔离明文证件号，仅暴露脱敏值与尾号 */
export interface PassportRecord {
  id: string;
  profileId: string;
  documentType: PassportDocumentType;
  issuingCountry: string;
  issuingCountryCode: string;
  /** 服务端生成的脱敏证件号预览（如 EJ9****43），绝不包含明文 */
  documentNumberMasked: string;
  /** 证件号是否处于系统级静态加密存储状态 */
  isEncryptedAtRest: boolean;
  /** 若迁移或重算遮罩时检测到该条密文损坏无法解密，则单独标记需重新录入号码恢复（不阻塞其他证件） */
  needsRecovery?: boolean;
  holderNameZh: string;
  holderNameEn?: string | null;
  issueDate: string;
  expiryDate: string;
  issuePlace?: string | null;
  isPrimary: boolean;
  notes?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SavePassportInput {
  id?: string | null;
  documentType: PassportDocumentType;
  issuingCountry: string;
  issuingCountryCode: string;
  /** 新建时必填；编辑时留空则保持原 DPAPI 密文不变 */
  documentNumber?: string | null;
  holderNameZh: string;
  holderNameEn?: string | null;
  issueDate: string;
  expiryDate: string;
  issuePlace?: string | null;
  isPrimary?: boolean;
  notes?: string | null;
}

export type VisaCategory =
  | 'tourist'
  | 'business'
  | 'student'
  | 'family'
  | 'transit'
  | 'evisa'
  | 'endorsement'
  | 'other';

export type VisaEntryType = 'single' | 'double' | 'multiple';

export type VisaRecordStatus = 'active' | 'pending' | 'expired' | 'cancelled';

/** 签证列表安全 DTO：物理隔离明文签证号，仅暴露脱敏值 */
export interface VisaRecord {
  id: string;
  profileId: string;
  passportId?: string | null;
  countryName: string;
  countryIsoCode: string;
  visaCategory: VisaCategory;
  entryType: VisaEntryType;
  /** 服务端生成的脱敏签证号预览（如 JP2*****88），绝不包含明文 */
  visaNumberMasked?: string | null;
  hasVisaNumber: boolean;
  isEncryptedAtRest: boolean;
  /** 若迁移或重算遮罩时检测到该条签证密文损坏无法解密，则单独标记需恢复（不阻塞其他证件） */
  needsRecovery?: boolean;
  issueDate: string;
  expiryDate: string;
  maxStayDays?: number | null;
  status: VisaRecordStatus;
  notes?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SaveVisaInput {
  id?: string | null;
  passportId?: string | null;
  countryName: string;
  countryIsoCode: string;
  visaCategory: VisaCategory;
  entryType: VisaEntryType;
  /** 新建选填；编辑时留空保持原密文不变，传 clearVisaNumber=true 时显式清空 */
  visaNumber?: string | null;
  clearVisaNumber?: boolean;
  issueDate: string;
  expiryDate: string;
  maxStayDays?: number | null;
  status?: VisaRecordStatus;
  notes?: string | null;
}

export type TravelEncryptionProvider = 'windows_dpapi' | 'unavailable';

export type TravelSessionAuthMode = 'verified_account' | 'local_offline' | 'browser_preview';

/** 后端会话鉴权绑定结果（activeProfileId 与 sessionEpoch 均由 Rust 后端权威签发） */
export interface TravelSessionBinding {
  activeProfileId: string;
  authMode: TravelSessionAuthMode;
  sessionEpoch: number;
  verifiedAt?: string | null;
}

export type TravelBackupClassification = 'confirmed_legacy' | 'indeterminate';

export type TravelBackupScanStatus = 'confirmed_legacy' | 'indeterminate' | 'none_found';

/** 备份目录中检出的历史旅行数据库备份元信息（仅扫描表结构，不读取证件内容） */
export interface TravelLegacyBackupItem {
  fileName: string;
  sizeBytes: number;
  modifiedAt?: string | null;
  classification: TravelBackupClassification;
  /** 文件当前 SHA-256（删除前后端二次核对身份用；无法读取时为空） */
  sha256?: string | null;
  /** 当 classification 为 indeterminate 时说明无法判断的原因 */
  diagnosticReason?: string | null;
}

export interface TravelWorkspaceSnapshot {
  profileId: string;
  authMode: TravelSessionAuthMode;
  sessionEpoch: number;
  chinaCheckins: ChinaCityCheckin[];
  worldCheckins: WorldCountryCheckin[];
  passports: PassportRecord[];
  visas: VisaRecord[];
  encryptionProvider: TravelEncryptionProvider;
  /** 是否允许录入敏感证件（浏览器非加密模式或旧明文清理尚未证实时强制关闭） */
  documentsWritable: boolean;
  /** 旧版明文表迁移/历史无标记库的清理是否仍待实证完成 */
  legacyScrubPending: boolean;
  /** 最近一次旧明文清理失败原因（用于界面展示与重试） */
  legacyScrubError?: string | null;
  /** 当前数据库已实证通过的明文清理版本号（如 v4） */
  scrubVerifiedVersion?: string | null;
  /** 本机备份目录检测总状态：已确认旧版 / 无法判断 / 未发现 */
  legacyBackupScanStatus: TravelBackupScanStatus;
  /** 当备份目录整体不可读时的诊断说明 */
  legacyBackupScanMessage?: string | null;
  /** 本机备份目录中检测到的「已确认旧版」与「无法判断」备份文件清单 */
  legacyBackups: TravelLegacyBackupItem[];
}
