/** 展示作品卡片、项目图片和详情链接。 */

import React from 'react';
import {
  ArrowUpRight,
  Camera,
  Film,
  Image as ImageIcon,
  Newspaper,
  Palette,
  UserRound,
} from 'lucide-react';
import type { PortfolioSectionLink, PortfolioSelectedWork } from '../portfolioConfig';

interface ProfilePortfolioShowcaseTabProps {
  sections: PortfolioSectionLink[];
  selectedWorks: PortfolioSelectedWork[];
  colorGradingCount: number;
  onOpenExternal: (url: string) => void;
}

const SECTION_ICONS: Record<PortfolioSectionLink['id'], React.ElementType> = {
  about: UserRound,
  edit: Film,
  color: Palette,
  news: Newspaper,
  poster: ImageIcon,
  photo: Camera,
};

/**
 * 作品集专区 · Tab 1：六大作品章节直达 + 15 段调色亮点 + 7 项精选展示缩略图画廊
 */
export const ProfilePortfolioShowcaseTab: React.FC<ProfilePortfolioShowcaseTabProps> = ({
  sections,
  selectedWorks,
  colorGradingCount,
  onOpenExternal,
}) => {
  const colorSection = sections.find((s) => s.id === 'color');

  return (
    <div data-testid="portfolio-tab-showcase" className="space-y-6">
      {/* 六大作品章节入口 */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-[13px] font-semibold text-foreground">作品章节</h3>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {sections.map((section) => {
            const Icon = SECTION_ICONS[section.id];
            return (
              <button
                key={section.id}
                type="button"
                data-testid={`portfolio-section-${section.id}`}
                onClick={() => onOpenExternal(section.url)}
                className="portfolio-section-card group text-left rounded-[14px] p-3.5 border border-border/80 bg-card/80 hover:border-[var(--portfolio-olive-border)] hover:bg-[var(--portfolio-cream-soft)] transition-all duration-200 apple-pressable"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-8 h-8 rounded-[10px] flex items-center justify-center shrink-0 bg-[var(--portfolio-olive-soft)] text-[var(--portfolio-olive-ink)]">
                      <Icon className="w-4 h-4" strokeWidth={1.8} />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[13px] font-semibold text-foreground">
                          {section.title}
                        </span>
                        <span className="text-[10.5px] font-mono text-muted-foreground">
                          {section.path}
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground mt-0.5 line-clamp-1">
                        {section.titleEn}
                      </p>
                    </div>
                  </div>
                  <ArrowUpRight className="w-3.5 h-3.5 text-muted-foreground group-hover:text-[var(--portfolio-olive-ink)] shrink-0 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                </div>

                <p className="text-[11.5px] text-muted-foreground leading-relaxed mt-2.5 line-clamp-2">
                  {section.summary}
                </p>

                {section.badge && (
                  <div className="mt-2.5">
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-[var(--portfolio-olive-soft)] text-[var(--portfolio-olive-ink)]">
                      {section.badge}
                    </span>
                  </div>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* 调色合集焦点提示条 */}
      {colorSection && (
        <div className="rounded-[14px] px-4 py-3 border border-[var(--portfolio-olive-border)] bg-[var(--portfolio-cream-soft)] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-8 h-8 rounded-[10px] flex items-center justify-center shrink-0 bg-[var(--portfolio-olive)] text-white">
              <Palette className="w-4 h-4" strokeWidth={1.8} />
            </span>
            <div className="min-w-0">
              <p className="text-[12.5px] font-semibold text-foreground">
                影像调色专题 · 当前收录 {colorGradingCount} 段调色作品
              </p>
              <p className="text-[11.5px] text-muted-foreground mt-0.5">
                基于 DaVinci Resolve 输出的色彩风格化对比片段，支持网页端预览播放
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onOpenExternal(colorSection.url)}
            className="apple-pressable inline-flex items-center gap-1.5 h-8 px-3 rounded-[10px] text-xs font-medium bg-[var(--portfolio-olive)] text-white hover:opacity-95 transition shrink-0"
          >
            <span>进入调色页</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 7 项精选作品画廊 */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-[13px] font-semibold text-foreground">
            精选展示（{selectedWorks.length} 项）
          </h3>
          <span className="text-[11.5px] text-muted-foreground">
            从本地作品集同步展示内容
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {selectedWorks.map((work) => (
            <button
              key={work.id}
              type="button"
              data-testid={`portfolio-selected-${work.id}`}
              onClick={() => onOpenExternal(work.targetUrl)}
              className="group text-left rounded-[14px] overflow-hidden border border-border/80 bg-card/85 hover:border-[var(--portfolio-olive-border)] transition-all duration-200 apple-pressable flex flex-col"
            >
              <div className="relative aspect-[16/10] w-full overflow-hidden bg-[var(--portfolio-cream-soft)]">
                <img
                  src={work.thumbUrl}
                  alt={work.titleZh}
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
                  onError={(e) => {
                    e.currentTarget.style.display = 'none';
                  }}
                />
                <span className="absolute top-2 left-2 px-2 py-0.5 rounded-full text-[10px] font-medium bg-black/55 text-white backdrop-blur-sm">
                  {work.category}
                </span>
              </div>
              <div className="p-2.5 flex items-start justify-between gap-2 flex-1">
                <div className="min-w-0">
                  <p className="text-[12.5px] font-semibold text-foreground truncate">
                    {work.titleZh}
                  </p>
                  <p className="text-[10.5px] text-muted-foreground truncate mt-0.5">
                    {work.titleEn}
                  </p>
                </div>
                <ArrowUpRight className="w-3.5 h-3.5 text-muted-foreground group-hover:text-[var(--portfolio-olive-ink)] shrink-0 mt-0.5" />
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
