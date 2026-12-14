/** 呈现个人作品集的介绍及本机工作区信息。 */

import React, { useState } from 'react';
import {
  Award,
  Check,
  Clock3,
  Copy,
  FileJson,
  FolderOpen,
  GraduationCap,
  Layers,
  Wrench,
} from 'lucide-react';
import type {
  LocalPortfolioPaths,
  PortfolioLocalTargetId,
  PortfolioSiteProfile,
} from '../portfolioConfig';

interface ProfilePortfolioAboutTabProps {
  profile: PortfolioSiteProfile;
  localPaths?: LocalPortfolioPaths;
  canOpenLocal: boolean;
  onOpenLocalTarget: (targetId: PortfolioLocalTargetId) => Promise<void>;
}

/**
 * 作品集专区 · Tab 3：教育荣誉、五大技能工具矩阵、站点架构与本机工程目录管理
 */
export const ProfilePortfolioAboutTab: React.FC<ProfilePortfolioAboutTabProps> = ({
  profile,
  localPaths,
  canOpenLocal,
  onOpenLocalTarget,
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const handleCopyPath = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setActionMessage(null);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
    } catch {
      setActionMessage('复制失败，请手动选中路径复制。');
    }
  };

  const handleOpen = async (targetId: PortfolioLocalTargetId) => {
    setOpeningId(targetId);
    setActionMessage(null);
    try {
      await onOpenLocalTarget(targetId);
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setOpeningId(null);
    }
  };

  return (
    <div data-testid="portfolio-tab-about" className="space-y-6">
      {/* 教育背景、实习安排与在校荣誉 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
        <div className="rounded-[15px] p-4 border border-border/80 bg-card/85 space-y-3">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
            <GraduationCap className="w-4 h-4 text-[var(--portfolio-olive-ink)]" />
            <span>教育背景与实习安排</span>
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-[12px]">
            <div>
              <dt className="text-[11px] text-muted-foreground">就读院校</dt>
              <dd className="font-medium text-foreground mt-0.5">{profile.identity.university}</dd>
            </div>
            <div>
              <dt className="text-[11px] text-muted-foreground">专业与学历</dt>
              <dd className="font-medium text-foreground mt-0.5">
                {profile.identity.major}（{profile.identity.degreeStatus}）
              </dd>
            </div>
            <div>
              <dt className="text-[11px] text-muted-foreground">就读时间</dt>
              <dd className="font-mono text-foreground mt-0.5">{profile.identity.studyPeriod}</dd>
            </div>
            <div>
              <dt className="text-[11px] text-muted-foreground">求职方向</dt>
              <dd className="font-medium text-foreground mt-0.5">{profile.identity.targetRole}</dd>
            </div>
            <div className="col-span-2 pt-1 border-t border-border/50">
              <dt className="text-[11px] text-muted-foreground flex items-center gap-1">
                <Clock3 className="w-3 h-3" />
                实习时间安排
              </dt>
              <dd className="font-medium text-foreground mt-0.5">
                {profile.identity.internshipAvailability}
              </dd>
            </div>
          </dl>
        </div>

        <div className="rounded-[15px] p-4 border border-border/80 bg-card/85 space-y-3 flex flex-col justify-between">
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
              <Award className="w-4 h-4 text-[var(--portfolio-olive-ink)]" />
              <span>在校荣誉与站点技术栈</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {profile.identity.honors.map((honor) => (
                <span
                  key={honor}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11.5px] font-medium bg-[var(--portfolio-olive-soft)] text-[var(--portfolio-olive-ink)]"
                >
                  {honor}
                </span>
              ))}
            </div>
          </div>

          <div className="pt-3 border-t border-border/50 space-y-2">
            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <Layers className="w-3.5 h-3.5" />
              <span>站点构建技术与体验特性</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {profile.techStack.map((tech) => (
                <span
                  key={tech}
                  className="px-2 py-0.5 rounded-md text-[11px] font-mono bg-surface-subtle border border-border/70 text-foreground"
                >
                  {tech}
                </span>
              ))}
              {profile.siteFeatures.map((feat) => (
                <span
                  key={feat}
                  className="px-2 py-0.5 rounded-md text-[11px] bg-surface-subtle/60 border border-border/50 text-muted-foreground"
                >
                  {feat}
                </span>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground">
              {profile.hostingProvider} · Worker <code className="font-mono">{profile.workerName}</code>（{profile.domainType}）· {profile.aboutThemeNote}
            </p>
          </div>
        </div>
      </div>

      {/* 五大技能工具矩阵 */}
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
          <Wrench className="w-4 h-4 text-[var(--portfolio-olive-ink)]" />
          <span>主要技能与工具矩阵</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          {profile.skillGroups.map((group) => (
            <div
              key={group.id}
              data-testid={`portfolio-skill-${group.id}`}
              className="rounded-[14px] p-3.5 border border-border/80 bg-card/85 space-y-2"
            >
              <h4 className="text-[12px] font-semibold text-foreground">{group.category}</h4>
              <div className="flex flex-wrap gap-1.5">
                {group.tools.map((tool) => (
                  <span
                    key={tool}
                    className="px-2 py-0.5 rounded-[7px] text-[11px] bg-surface-subtle border border-border/60 text-foreground/90"
                  >
                    {tool}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 本机作品集开发目录与内容配置 */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
            <FolderOpen className="w-4 h-4 text-[var(--portfolio-olive-ink)]" />
            <span>本机项目目录与私有内容配置</span>
          </div>
          <span className="text-[11px] text-muted-foreground">
            可通过 PH_PORTFOLIO_MAIN_PROJECT、PH_PORTFOLIO_GITHUB_PREVIEW、PH_PORTFOLIO_CONTENT_JSON 配置本机路径
          </span>
        </div>

        {actionMessage && (
          <p className="text-[11.5px] text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-[10px] px-3 py-2">
            {actionMessage}
          </p>
        )}

        <div className="space-y-2">
          {profile.localWorkspaces.map((item) => {
            const localPath = localPaths?.[item.id];
            const exists = localPaths === undefined ? null : Boolean(localPath);
            return (
              <div
                key={item.id}
                data-testid={`portfolio-local-${item.id}`}
                className="rounded-[13px] px-3.5 py-3 border border-border/80 bg-card/85 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    {item.isFile ? (
                      <FileJson className="w-3.5 h-3.5 text-[var(--portfolio-olive-ink)] shrink-0" />
                    ) : (
                      <FolderOpen className="w-3.5 h-3.5 text-[var(--portfolio-olive-ink)] shrink-0" />
                    )}
                    <span className="text-[12.5px] font-semibold text-foreground">
                      {item.label}
                    </span>
                    <span className="text-[11px] text-muted-foreground">{item.description}</span>
                    {exists !== null && (
                      <span
                        className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded-full text-[10px] font-medium ${
                          exists
                            ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                            : 'bg-rose-500/12 text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            exists ? 'bg-emerald-500' : 'bg-rose-500'
                          }`}
                        />
                        {exists ? '本机已就绪' : '路径未找到'}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] font-mono text-muted-foreground break-all">
                    {localPath || (canOpenLocal && !localPaths ? '等待本机路径检查' : '暂无可用路径')}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    data-testid={`portfolio-copy-path-${item.id}`}
                    disabled={!localPath}
                    onClick={() => localPath && void handleCopyPath(item.id, localPath)}
                    className="apple-pressable h-7 inline-flex items-center gap-1 px-2.5 rounded-[9px] border border-border bg-surface-subtle/70 hover:bg-surface-subtle text-[11px] font-medium text-foreground transition"
                  >
                    {copiedId === item.id ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-600" />
                        <span>已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>复制路径</span>
                      </>
                    )}
                  </button>

                  {canOpenLocal && (
                    <button
                      type="button"
                      data-testid={`portfolio-open-local-${item.id}`}
                      disabled={openingId === item.id || !localPath}
                      onClick={() => void handleOpen(item.id)}
                      className="apple-pressable h-7 inline-flex items-center gap-1 px-2.5 rounded-[9px] bg-[var(--portfolio-olive)] text-white text-[11px] font-medium hover:opacity-95 transition disabled:opacity-45"
                    >
                      <FolderOpen className="w-3 h-3" />
                      <span>{item.isFile ? '定位文件' : '打开目录'}</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
