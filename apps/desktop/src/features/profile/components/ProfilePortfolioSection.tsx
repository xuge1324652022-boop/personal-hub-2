/** 组织个人资料的作品集标签及对应内容视图。 */

import React, { useState } from 'react';
import {
  ArrowUpRight,
  Briefcase,
  FolderGit2,
  GraduationCap,
  LayoutGrid,
  RefreshCw,
} from 'lucide-react';
import type { SegmentedOption } from '@/design-system';
import type {
  LocalPortfolioPaths,
  LocalPortfolioSnapshot,
  PortfolioLocalTargetId,
  PortfolioSiteProfile,
} from '../portfolioConfig';
import { ProfilePortfolioAboutTab } from './ProfilePortfolioAboutTab';
import { ProfilePortfolioExperienceTab } from './ProfilePortfolioExperienceTab';
import { ProfilePortfolioShowcaseTab } from './ProfilePortfolioShowcaseTab';

type PortfolioTabKey = 'showcase' | 'experience' | 'about';

const PORTFOLIO_TABS: SegmentedOption<PortfolioTabKey>[] = [
  { value: 'showcase', label: '作品', icon: LayoutGrid, testId: 'portfolio-tab-btn-showcase' },
  { value: 'experience', label: '经历', icon: Briefcase, testId: 'portfolio-tab-btn-experience' },
  { value: 'about', label: '教育与技能', icon: GraduationCap, testId: 'portfolio-tab-btn-about' },
];

interface ProfilePortfolioSectionProps {
  profile: PortfolioSiteProfile;
  localPaths?: LocalPortfolioPaths;
  localSnapshot: LocalPortfolioSnapshot | null;
  isSyncingLocal: boolean;
  localSyncError: string | null;
  canSyncLocal: boolean;
  onSyncLocal: () => void;
  onOpenExternal: (url: string) => void;
  onOpenLocalTarget: (targetId: PortfolioLocalTargetId) => Promise<void>;
}

/**
 * 个人主页 · 个人求职作品集与履历中心（橄榄×米白质感呼应原网站 About 配色）
 */
export const ProfilePortfolioSection: React.FC<ProfilePortfolioSectionProps> = ({
  profile,
  localSnapshot,
  localPaths,
  isSyncingLocal,
  localSyncError,
  canSyncLocal,
  onSyncLocal,
  onOpenExternal,
  onOpenLocalTarget,
}) => {
  const [activeTab, setActiveTab] = useState<PortfolioTabKey>('showcase');

  const modifiedAtMs = localSnapshot?.modifiedAtMs;
  const localSyncTimeLabel = modifiedAtMs && new Date(modifiedAtMs).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <section
      data-testid="profile-portfolio-section"
      aria-labelledby="profile-portfolio-heading"
      className="profile-surface"
    >
      <div className="profile-portfolio-header">
        <div>
          <h2 id="profile-portfolio-heading">作品集</h2>
          <div className="profile-secondary-nav" role="group" aria-label="作品集视图">
            {PORTFOLIO_TABS.map(({ value, label, icon: Icon, testId }) => (
              <button key={value} type="button" aria-pressed={activeTab === value}
                data-testid={testId} onClick={() => setActiveTab(value)}>
                {Icon && <Icon size={14} aria-hidden="true" />}
                {label}
              </button>
            ))}
          </div>
        </div>
        <details className="profile-portfolio-tools">
          <summary>站点与本机配置</summary>
          <div className="profile-portfolio-tool-actions">
            <button type="button" data-testid="portfolio-open-about-btn" onClick={() => onOpenExternal(profile.aboutUrl)}>
              About 与简历页 <ArrowUpRight size={13} />
            </button>
            <button type="button" data-testid="portfolio-open-template-repo-btn" onClick={() => onOpenExternal(profile.githubTemplateRepoUrl)}>
              <FolderGit2 size={13} /> 匿名参考仓库
            </button>
            {canSyncLocal && (
              <button
                type="button"
                data-testid="portfolio-sync-local-btn"
                disabled={isSyncingLocal}
                onClick={onSyncLocal}
                title="从本机白名单 content.json 只读同步最新配置"
                className="apple-pressable inline-flex items-center gap-1.5 px-3 rounded-[10px] bg-card/90 border border-[var(--portfolio-olive-border)] text-foreground text-xs font-medium hover:bg-card disabled:opacity-50 p-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-[var(--portfolio-olive-ink)] ${isSyncingLocal ? 'animate-spin' : ''}`} />
                <span>同步本机配置</span>
              </button>
            )}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            {profile.hostingProvider} · {profile.workerName} · 线上构建 {profile.buildDateIso}
          </p>
          {localSyncTimeLabel && (
            <p className="mt-1 text-xs text-muted-foreground" data-testid="portfolio-local-sync-badge">
              本机配置更新于 {localSyncTimeLabel}
            </p>
          )}
          {localSyncError && <p className="mt-2 text-xs text-amber-700 dark:text-amber-300" role="status">本机配置读取失败，当前显示内置配置。{localSyncError}</p>}
        </details>
      </div>
      <div className="profile-portfolio-body">
        {activeTab === 'showcase' && (
          <ProfilePortfolioShowcaseTab
            sections={profile.sections}
            selectedWorks={profile.selectedWorks}
            colorGradingCount={profile.colorGradingCount}
            onOpenExternal={onOpenExternal}
          />
        )}

        {activeTab === 'experience' && (
          <ProfilePortfolioExperienceTab experiences={profile.experiences} />
        )}

        {activeTab === 'about' && (
          <ProfilePortfolioAboutTab
            profile={profile}
            localPaths={localPaths}
            canOpenLocal={canSyncLocal}
            onOpenLocalTarget={onOpenLocalTarget}
          />
        )}
      </div>
    </section>
  );
};
