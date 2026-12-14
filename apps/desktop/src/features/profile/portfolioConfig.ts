/** 定义作品集数据配置，并从桌面仓库读取可用的本机路径。 */

import { invoke } from '@tauri-apps/api/core';
import { isTauriEnvironment } from '@/shared/tauriEnvironment';

export type PortfolioLocalTargetId = 'main_project' | 'github_preview' | 'content_json';

export interface PortfolioSectionLink {
  id: 'about' | 'edit' | 'color' | 'news' | 'poster' | 'photo';
  title: string;
  titleEn: string;
  path: string;
  url: string;
  summary: string;
  badge?: string;
}

export interface PortfolioSelectedWork {
  id: string;
  titleZh: string;
  titleEn: string;
  category: '产品视觉' | '摄影作品';
  targetUrl: string;
  thumbUrl: string;
}

export interface PortfolioExperienceItem {
  id: string;
  organization: string;
  period: string;
  role: string;
  summary: string;
  highlights: string[];
  /** 明确区分增长目标与已实现成果（例如丰疆 TikTok 增长目标） */
  goalBoundaryNote?: string;
}

export interface PortfolioSkillGroup {
  id: string;
  category: string;
  tools: string[];
}

export interface PortfolioLocalWorkspaceItem {
  id: PortfolioLocalTargetId;
  label: string;
  description: string;
  isFile: boolean;
}

export interface PortfolioSiteProfile {
  siteNameZh: string;
  siteNameEn: string;
  positioning: string;
  buildDateLabel: string;
  buildDateIso: string;
  baseUrl: string;
  aboutUrl: string;
  resumeUrl: string;
  resumeMetaLabel: string;
  githubHomeUrl: string;
  githubHandle: string;
  githubTemplateRepoUrl: string;
  githubTemplateRepoName: string;
  githubTemplateRepoNote: string;
  hostingProvider: string;
  workerName: string;
  domainType: string;
  techStack: string[];
  siteFeatures: string[];
  aboutThemeNote: string;
  portraitUrl: string;
  identity: {
    nameZh: string;
    nameEn: string;
    initials: string;
    targetRole: string;
    creativeDirections: string[];
    university: string;
    major: string;
    degreeStatus: string;
    studyPeriod: string;
    internshipAvailability: string;
    honors: string[];
    email: string;
    phones: string[];
    taglineZh: string;
    taglineEn: string;
  };
  colorGradingCount: number;
  sections: PortfolioSectionLink[];
  selectedWorks: PortfolioSelectedWork[];
  experiences: PortfolioExperienceItem[];
  skillGroups: PortfolioSkillGroup[];
  localWorkspaces: PortfolioLocalWorkspaceItem[];
}

export interface LocalPortfolioSelectedWorkRaw {
  id: string;
  titleZh: string;
  titleEn: string;
  thumb?: string | null;
  src?: string | null;
}

export interface LocalPortfolioPathStatus {
  mainProjectExists: boolean;
  githubPreviewExists: boolean;
  contentJsonExists: boolean;
}

export interface LocalPortfolioSnapshot {
  sourcePath: string;
  modifiedAtMs?: number | null;
  fileSizeBytes: number;
  nameZh?: string | null;
  nameEn?: string | null;
  initials?: string | null;
  taglineZh?: string | null;
  taglineEn?: string | null;
  roleLineZh?: string | null;
  email?: string | null;
  phones: string[];
  resumePath?: string | null;
  portraitThumb?: string | null;
  selectedWorks: LocalPortfolioSelectedWorkRaw[];
  colorClipCount?: number | null;
  experienceCount?: number | null;
  pathStatus: LocalPortfolioPathStatus;
}

const PORTFOLIO_BASE_URL = '';

export function resolvePortfolioAssetUrl(assetPath: string, baseUrl = PORTFOLIO_BASE_URL): string {
  const trimmed = assetPath.trim();
  if (/^https:\/\//i.test(trimmed)) return trimmed;
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const cleanPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${cleanBase}${cleanPath}`;
}

export function isSafePortfolioExternalUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

export const DEFAULT_PORTFOLIO_PROFILE: PortfolioSiteProfile = {
  siteNameZh: '个人作品集', siteNameEn: 'Portfolio', positioning: '',
  buildDateLabel: '', buildDateIso: '', baseUrl: '', aboutUrl: '', resumeUrl: '', resumeMetaLabel: '',
  githubHomeUrl: '', githubHandle: '', githubTemplateRepoUrl: '', githubTemplateRepoName: '', githubTemplateRepoNote: '',
  hostingProvider: '', workerName: '', domainType: '', techStack: [], siteFeatures: [], aboutThemeNote: '', portraitUrl: '',
  identity: {
    nameZh: '', nameEn: '', initials: '', targetRole: '', creativeDirections: [],
    university: '', major: '', degreeStatus: '', studyPeriod: '', internshipAvailability: '',
    honors: [], email: '', phones: [], taglineZh: '', taglineEn: '',
  },
  colorGradingCount: 0, sections: [], selectedWorks: [], experiences: [], skillGroups: [],
  localWorkspaces: [
    {
      id: 'main_project',
      label: '完整个人项目',
      description: '个人网站日常开发目录',
      isFile: false,
    },
    {
      id: 'github_preview',
      label: 'GitHub 匿名参考项目',
      description: '公共代码维护目录',
      isFile: false,
    },
    {
      id: 'content_json',
      label: '个人内容配置 (content.json)',
      description: '个人资料、经历、联系方式及素材映射的维护位置',
      isFile: true,
    },
  ],
};

/**
 * 将本机只读同步回来的 content.json 快照安全合并到默认作品集配置中，保留线上 URL 与展示结构
 */
export function mergeLocalPortfolioSnapshot(
  base: PortfolioSiteProfile,
  snapshot: LocalPortfolioSnapshot | null | undefined
): PortfolioSiteProfile {
  if (!snapshot) return base;

  const mergedColorCount =
    typeof snapshot.colorClipCount === 'number' && snapshot.colorClipCount > 0
      ? snapshot.colorClipCount
      : base.colorGradingCount;

  const mergedResumeUrl = snapshot.resumePath
    ? resolvePortfolioAssetUrl(snapshot.resumePath, base.baseUrl)
    : base.resumeUrl;

  const mergedPortraitUrl = snapshot.portraitThumb
    ? resolvePortfolioAssetUrl(snapshot.portraitThumb, base.baseUrl)
    : base.portraitUrl;

  const mergedSelectedWorks: PortfolioSelectedWork[] =
    snapshot.selectedWorks.length > 0
      ? snapshot.selectedWorks.map((item) => {
          const existing = base.selectedWorks.find((w) => w.id === item.id);
          const isPhoto = item.id.startsWith('photo-') || existing?.category === '摄影作品';
          return {
            id: item.id,
            titleZh: item.titleZh,
            titleEn: item.titleEn || existing?.titleEn || item.titleZh,
            category: isPhoto ? '摄影作品' : '产品视觉',
            targetUrl: existing?.targetUrl ?? (isPhoto ? `${PORTFOLIO_BASE_URL}/photo` : `${PORTFOLIO_BASE_URL}/poster`),
            thumbUrl: item.thumb
              ? resolvePortfolioAssetUrl(item.thumb, base.baseUrl)
              : item.src
              ? resolvePortfolioAssetUrl(item.src, base.baseUrl)
              : existing?.thumbUrl ?? `${PORTFOLIO_BASE_URL}/personal/ec100-01-400.webp`,
          };
        })
      : base.selectedWorks;

  const mergedSections = base.sections.map((section) =>
    section.id === 'color'
      ? { ...section, badge: `${mergedColorCount} 段作品` }
      : section
  );

  return {
    ...base,
    resumeUrl: mergedResumeUrl,
    portraitUrl: mergedPortraitUrl,
    colorGradingCount: mergedColorCount,
    sections: mergedSections,
    selectedWorks: mergedSelectedWorks,
    identity: {
      ...base.identity,
      nameZh: snapshot.nameZh || base.identity.nameZh,
      nameEn: snapshot.nameEn || base.identity.nameEn,
      initials: snapshot.initials || base.identity.initials,
      taglineZh: snapshot.taglineZh || base.identity.taglineZh,
      taglineEn: snapshot.taglineEn || base.identity.taglineEn,
      email: snapshot.email || base.identity.email,
      phones: snapshot.phones.length > 0 ? snapshot.phones : base.identity.phones,
    },
  };
}

export function isTauriDesktopRuntime(): boolean {
  return isTauriEnvironment('internal-marker');
}

/**
 * 统一打开外部 HTTPS 链接（Tauri 桌面端优先调用原生系统浏览器，Web 环境降级新标签页）
 */
export async function openPortfolioExternalUrl(url: string): Promise<void> {
  if (!isSafePortfolioExternalUrl(url)) {
    throw new Error(`已拦截不安全的外部链接协议：${url}`);
  }
  if (url.startsWith('mailto:')) {
    window.location.href = url;
    return;
  }
  if (isTauriDesktopRuntime()) {
    try {
      await invoke<boolean>('open_external_https_url', { url });
      return;
    } catch {
      // 回退到浏览器打开
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

/**
 * 通过 Tauri 白名单命令只读同步本机 content.json 快照
 */
export type LocalPortfolioPaths = Partial<Record<PortfolioLocalTargetId, string>>;

export async function readLocalPortfolioPaths(): Promise<LocalPortfolioPaths> {
  if (!isTauriDesktopRuntime()) return {};
  return invoke<LocalPortfolioPaths>('portfolio_read_local_paths');
}

export async function readLocalPortfolioSnapshot(): Promise<LocalPortfolioSnapshot | null> {
  if (!isTauriDesktopRuntime()) return null;
  return invoke<LocalPortfolioSnapshot>('portfolio_read_local_snapshot');
}

/**
 * 通过 Tauri 白名单 ID 在系统资源管理器中打开作品集开发目录或定位 content.json
 */
export async function openLocalPortfolioTarget(targetId: PortfolioLocalTargetId): Promise<boolean> {
  if (!isTauriDesktopRuntime()) {
    throw new Error('仅在 Personal Hub 桌面客户端内支持直接打开本机目录。');
  }
  return invoke<boolean>('portfolio_open_local_target', { targetId });
}
