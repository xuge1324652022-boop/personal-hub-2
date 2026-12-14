/** 按时间和经历条目展示个人作品集的经历内容。 */

import React from 'react';
import { Briefcase, Calendar, CheckCircle2, Info } from 'lucide-react';
import type { PortfolioExperienceItem } from '../portfolioConfig';

interface ProfilePortfolioExperienceTabProps {
  experiences: PortfolioExperienceItem[];
}

/**
 * 作品集专区 · Tab 2：个人经历（明确区分已实现成果与增长目标）
 */
export const ProfilePortfolioExperienceTab: React.FC<ProfilePortfolioExperienceTabProps> = ({
  experiences,
}) => {
  return (
    <div data-testid="portfolio-tab-experience" className="space-y-3.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-foreground">
          实践与工作经历（{experiences.length} 段）
        </h3>
        <span className="text-[11.5px] text-muted-foreground">
          按时间倒序整理 · 成果与目标口径严格区分
        </span>
      </div>

      <div className="space-y-3">
        {experiences.map((exp, idx) => (
          <article
            key={exp.id}
            data-testid={`portfolio-exp-${exp.id}`}
            className="rounded-[15px] p-4 border border-border/80 bg-card/85 hover:border-[var(--portfolio-olive-border)] transition-colors space-y-2.5"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex items-start gap-3 min-w-0">
                <span className="w-7 h-7 rounded-[9px] flex items-center justify-center text-[11px] font-semibold font-mono shrink-0 bg-[var(--portfolio-olive-soft)] text-[var(--portfolio-olive-ink)] mt-0.5">
                  {String(idx + 1).padStart(2, '0')}
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-[14px] font-semibold text-foreground">
                      {exp.organization}
                    </h4>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--portfolio-olive-soft)] text-[var(--portfolio-olive-ink)]">
                      <Briefcase className="w-3 h-3" />
                      {exp.role}
                    </span>
                  </div>
                  <p className="text-[12px] text-muted-foreground mt-1 leading-relaxed">
                    {exp.summary}
                  </p>
                </div>
              </div>

              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-mono tabular-nums bg-surface-subtle border border-border/70 text-muted-foreground shrink-0">
                <Calendar className="w-3 h-3" />
                {exp.period}
              </span>
            </div>

            <ul className="grid grid-cols-1 md:grid-cols-3 gap-2 pl-0 sm:pl-10">
              {exp.highlights.map((item) => (
                <li
                  key={item}
                  className="flex items-start gap-1.5 text-[12px] text-foreground/90 bg-surface-subtle/60 border border-border/50 rounded-[10px] px-2.5 py-2 leading-snug"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 text-[var(--portfolio-olive-ink)] shrink-0 mt-0.5" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>

            {exp.goalBoundaryNote && (
              <div
                data-testid={`portfolio-exp-goal-note-${exp.id}`}
                className="sm:ml-10 flex items-start gap-2 px-3 py-2 rounded-[10px] bg-amber-500/[0.08] border border-amber-500/25 text-[11.5px] text-amber-800 dark:text-amber-300"
              >
                <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{exp.goalBoundaryNote}</span>
              </div>
            )}
          </article>
        ))}
      </div>
    </div>
  );
};
