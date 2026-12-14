import { useShallow } from 'zustand/react/shallow';
/** 呈现功能模块的启用状态，并通过注册表更新可停用模块。 */

import React, { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowUpRight,
  Blocks,
  FolderCode,
  Keyboard,
  Lock,
  RotateCcw,
  Search,
} from 'lucide-react';
import {
  APPLE_MOTION,
  AppleAnimatedNumber,
  AppleBentoCard,
  AppleIconBadge,
  AppleSlidingSegmented,
  AppleSwitch,
  gsap,
  type SegmentedOption,
  shouldSkipMotion,
  useGSAP,
} from '@/design-system';
import {
  ALL_FEATURE_MODULES,
  MODULE_GROUPS,
  type ModuleGroup,
  useModuleRegistryStore,
} from '@/modules';

type GroupFilter = 'all' | ModuleGroup;

const GROUP_OPTIONS: SegmentedOption<GroupFilter>[] = [
  { value: 'all', label: '全部模块' },
  { value: '工作台', label: '工作台' },
  { value: '个人记录', label: '个人记录' },
  { value: '管理', label: '管理' },
];

/**
 * 系统设置 · 可视化功能模块管理与源码边界审查中心
 * - 支持实时开启/停用非核心模块（联动侧边栏、命令面板与快捷键）
 * - 清晰展示每个板块的模块编号（M1-M13）、路由、快捷键与模块化代码路径
 */
export const ModuleManagerPanel: React.FC = () => {
  const navigate = useNavigate();
  const { disabledModuleIds, setModuleEnabled, enableAllModules } = useModuleRegistryStore(useShallow(({ disabledModuleIds, setModuleEnabled, enableAllModules }) => ({ disabledModuleIds, setModuleEnabled, enableAllModules })));
  const [groupFilter, setGroupFilter] = useState<GroupFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const listRef = useRef<HTMLDivElement>(null);

  const disabledSet = useMemo(() => new Set(disabledModuleIds), [disabledModuleIds]);
  const enabledCount = useMemo(
    () => ALL_FEATURE_MODULES.filter((m) => m.core || !disabledSet.has(m.id)).length,
    [disabledSet]
  );

  const visibleGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const targetGroups = groupFilter === 'all' ? MODULE_GROUPS : [groupFilter];
    return targetGroups
      .map((group) => {
        const items = ALL_FEATURE_MODULES.filter((mod) => {
          if (mod.group !== group) return false;
          if (!q) return true;
          return (
            mod.name.toLowerCase().includes(q) ||
            mod.code.toLowerCase().includes(q) ||
            mod.description.toLowerCase().includes(q) ||
            mod.path.toLowerCase().includes(q) ||
            mod.sourcePaths.some((p) => p.toLowerCase().includes(q))
          );
        });
        return { group, items };
      })
      .filter((g) => g.items.length > 0);
  }, [groupFilter, searchQuery]);

  useGSAP(
    () => {
      if (!listRef.current || shouldSkipMotion()) return;
      const rows = listRef.current.querySelectorAll<HTMLElement>('[data-gsap-mod-row]');
      if (rows.length === 0) return;
      gsap.fromTo(
        rows,
        { opacity: 0, y: 10 },
        {
          opacity: 1,
          y: 0,
          duration: 0.3,
          stagger: { each: 0.028, amount: 0.22 },
          ease: APPLE_MOTION.easeOut,
          clearProps: 'transform,opacity',
        }
      );
    },
    { scope: listRef, dependencies: [groupFilter] }
  );

  return (
    <AppleBentoCard padding="md" className="space-y-4 min-w-0" testId="settings-modules-panel">
      {/* 顶部标题与启用统计 */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-border/70">
        <div className="flex items-center gap-3 min-w-0">
          <AppleIconBadge
            icon={Blocks}
            gradient="linear-gradient(180deg, #5E5CE6 0%, #3634A3 100%)"
            size="md"
          />
          <div className="min-w-0">
            <h3
              id="settings-modules"
              tabIndex={-1}
              className="text-sm font-semibold text-foreground"
            >
              功能模块与插件化中心
            </h3>
            <p className="text-[11.5px] text-muted-foreground mt-0.5">
              按需开关侧边栏板块，或对照源码边界快速定位、审查与增删任意功能模块
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-surface-subtle border border-border text-xs font-medium text-foreground tabular-nums">
            <span className="w-2 h-2 rounded-full bg-emerald-500" />
            <span>
              已启用 <AppleAnimatedNumber value={enabledCount} /> / {ALL_FEATURE_MODULES.length}
            </span>
          </span>
          {disabledModuleIds.length > 0 && (
            <button
              type="button"
              data-testid="settings-enable-all-modules-btn"
              onClick={enableAllModules}
              className="h-7 inline-flex items-center gap-1 px-3 rounded-full border border-border bg-card hover:bg-surface-subtle text-xs font-medium text-foreground transition apple-pressable"
            >
              <RotateCcw className="w-3.5 h-3.5 text-primary" />
              <span>恢复全部模块</span>
            </button>
          )}
        </div>
      </div>

      {/* 筛选栏：分段控制器 + 搜索框 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <AppleSlidingSegmented
          options={GROUP_OPTIONS}
          value={groupFilter}
          onChange={setGroupFilter}
          ariaLabel="按模块分组筛选"
          size="sm"
        />

        <div className="relative flex-1 min-w-[210px] max-w-xs">
          <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索模块名、M1-M13 或源码路径…"
            style={{ paddingLeft: '2.125rem' }}
            className="w-full h-8 pr-3 rounded-full bg-surface-subtle/80 border border-border text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
          />
        </div>
      </div>

      {/* 代码级增删指引说明 */}
      <div className="px-3.5 py-2.5 rounded-xl bg-surface-subtle/60 border border-border/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span>
          <strong className="text-foreground font-medium">模块化约定：</strong>
          所有板块唯一注册于{' '}
          <code className="px-1.5 py-0.5 rounded bg-card border border-border font-mono text-[10.5px] text-foreground">
            src/modules/registry.ts
          </code>
          ，增删一行即可联动路由、侧栏、快捷键与命令面板；停用开关仅隐藏入口，本地与云端数据完整保留。
        </span>
      </div>

      {/* 模块分组列表 */}
      <div ref={listRef} className="space-y-4">
        {visibleGroups.length === 0 ? (
          <div className="py-8 text-center text-xs text-muted-foreground border border-dashed border-border rounded-xl">
            未找到匹配「{searchQuery}」的功能模块
          </div>
        ) : (
          visibleGroups.map(({ group, items }) => (
            <div key={group} className="space-y-2">
              <div className="flex items-center justify-between px-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {group}
                </span>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {items.length} 项
                </span>
              </div>

              <div className="rounded-2xl border border-border/80 divide-y divide-border/70 overflow-hidden bg-surface-subtle/30">
                {items.map((mod) => {
                  const isEnabled = Boolean(mod.core) || !disabledSet.has(mod.id);
                  return (
                    <div
                      key={mod.id}
                      data-gsap-mod-row
                      data-testid={`settings-module-row-${mod.id}`}
                      className={`p-3.5 sm:px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-card/90 hover:bg-surface-subtle/50 transition-colors ${
                        !isEnabled ? 'opacity-65' : ''
                      }`}
                    >
                      <div className="flex items-start gap-3 min-w-0 flex-1">
                        <AppleIconBadge
                          icon={mod.icon}
                          gradient={mod.accentGradient}
                          size="md"
                          className="mt-0.5 shrink-0"
                        />

                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[13px] font-semibold text-foreground">
                              {mod.name}
                            </span>
                            <span className="px-1.5 py-0.5 rounded-md bg-primary/10 text-primary font-mono text-[10px] font-semibold">
                              {mod.code}
                            </span>
                            <span className="px-1.5 py-0.5 rounded-md bg-surface-subtle border border-border font-mono text-[10px] text-muted-foreground">
                              {mod.path}
                            </span>
                            {mod.shortcutKey && (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-surface-subtle border border-border font-mono text-[10px] text-muted-foreground">
                                <Keyboard className="w-2.5 h-2.5" />g+{mod.shortcutKey}
                              </span>
                            )}
                            {mod.core && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20 text-[10px] font-medium">
                                <Lock className="w-2.5 h-2.5" />
                                核心常驻
                              </span>
                            )}
                          </div>

                          <p className="text-xs text-muted-foreground leading-relaxed">
                            {mod.description}
                          </p>

                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            {mod.sourcePaths.map((src) => (
                              <span
                                key={src}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-surface-subtle/80 border border-border/70 font-mono text-[10px] text-muted-foreground"
                              >
                                <FolderCode className="w-3 h-3 text-primary/80 shrink-0" />
                                {src}
                              </span>
                            ))}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-end gap-3 shrink-0 pl-11 sm:pl-0">
                        <button
                          type="button"
                          disabled={!isEnabled}
                          onClick={() => navigate(mod.path)}
                          className="h-7 inline-flex items-center gap-1 px-2.5 rounded-full border border-border bg-card hover:bg-surface-subtle text-[11px] font-medium text-muted-foreground hover:text-foreground transition disabled:opacity-40 disabled:cursor-not-allowed apple-pressable"
                          title={isEnabled ? `打开「${mod.name}」` : '请先启用该模块'}
                        >
                          <span>打开</span>
                          <ArrowUpRight className="w-3 h-3" />
                        </button>

                        <AppleSwitch
                          checked={isEnabled}
                          disabled={Boolean(mod.core)}
                          ariaLabel={`${isEnabled ? '停用' : '启用'}模块：${mod.name}`}
                          testId={`module-toggle-${mod.id}`}
                          onChange={(next) => setModuleEnabled(mod.id, next)}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
    </AppleBentoCard>
  );
};
