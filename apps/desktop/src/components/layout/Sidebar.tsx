import { SidebarResize } from './SidebarResize';
/** 按模块分组渲染侧栏，统一处理折叠状态和当前页面高亮。 */

import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Search, SlidersHorizontal } from 'lucide-react';
import { LogoMark } from '@/components/common/LogoMark';
import {
  APPLE_MOTION,
  AppleIconBadge,
  gsap,
  shouldSkipMotion,
} from '@/design-system';
import {
  FeatureModuleManifest,
  getEnabledModules,
  MODULE_GROUPS,
  useModuleRegistryStore,
} from '@/modules';
import { SidebarAccountStatus } from './SidebarAccountStatus';

const SidebarNavItem: React.FC<{ mod: FeatureModuleManifest }> = ({ mod }) => {
  const Icon = mod.icon;
  const badge = mod.useBadge ? mod.useBadge() : null;
  const hoverTimer = useRef<number | undefined>(undefined);
  const preload = mod.preload;
  const cancelHoverPreload = () => window.clearTimeout(hoverTimer.current);
  useEffect(() => () => window.clearTimeout(hoverTimer.current), []);

  const preloadNow = () => {
    cancelHoverPreload();
    void preload?.().catch(() => undefined);
  };

  return (
    <NavLink
      to={mod.path}
      end={mod.path === '/'}
      data-nav-path={mod.path}
      onPointerEnter={preload ? (event) => {
        if (event.pointerType === 'touch') return;
        cancelHoverPreload();
        hoverTimer.current = window.setTimeout(preloadNow, 75);
      } : undefined}
      onPointerLeave={preload ? cancelHoverPreload : undefined}
      onPointerDown={preload ? preloadNow : undefined}
      onFocus={preload ? preloadNow : undefined}
      aria-label={mod.name}
      title={mod.name}
      className={({ isActive }) =>
        `apple-sidebar-item relative z-[1] flex items-center gap-2.5 h-[34px] px-2.5 rounded-[10px] text-[13px] transition-colors ${
          isActive
            ? 'font-semibold text-foreground is-active'
            : 'font-medium text-sidebar-foreground hover:text-foreground hover:bg-foreground/[0.04]'
        }`
      }
    >
      {({ isActive }) => (
        <>
          <span className="workspace-rail-icon" aria-hidden="true">
            <Icon size={19} strokeWidth={1.65} className="workspace-rail-line-icon" />
            <AppleIconBadge icon={mod.icon} gradient={mod.accentGradient} size="sm" className="workspace-rail-badge-icon" />
          </span>
          <span className="workspace-nav-label truncate">{mod.name}</span>
          {badge !== null && badge !== undefined && (
            <span className="workspace-nav-count ml-auto">{badge}</span>
          )}
          {isActive && <span className="sr-only">当前页面</span>}
        </>
      )}
    </NavLink>
  );
};

export const Sidebar: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const disabledModuleIds = useModuleRegistryStore((s) => s.disabledModuleIds);

  const navInnerRef = useRef<HTMLDivElement>(null);
  const activePillRef = useRef<HTMLDivElement>(null);
  const pillInitialized = useRef(false);

  const enabledModules = useMemo(
    () => getEnabledModules(disabledModuleIds),
    [disabledModuleIds]
  );

  const groupedModules = useMemo(
    () =>
      MODULE_GROUPS.map((group) => ({
        label: group,
        items: enabledModules.filter((m) => m.group === group),
      })).filter((section) => section.items.length > 0),
    [enabledModules]
  );

  // GSAP 侧边栏弹性胶囊滑块动画
  useLayoutEffect(() => {
    const container = navInnerRef.current;
    const pill = activePillRef.current;
    if (!container || !pill) return;

    const escapedPath =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(location.pathname)
        : location.pathname.replace(/["\\]/g, '\\$&');
    const activeEl = container.querySelector<HTMLElement>(
      `[data-nav-path="${escapedPath}"]`
    );

    if (!activeEl) {
      if (shouldSkipMotion()) {
        pill.style.opacity = '0';
      } else {
        gsap.set(pill, { opacity: 0 });
      }
      return;
    }

    const containerRect = container.getBoundingClientRect();
    const itemRect = activeEl.getBoundingClientRect();
    const y = itemRect.top - containerRect.top + container.scrollTop;
    const height = itemRect.height;

    if (shouldSkipMotion()) {
      pill.style.transform = `translate3d(0, ${y}px, 0)`;
      pill.style.height = `${height}px`;
      pill.style.opacity = '1';
      pillInitialized.current = true;
    } else if (!pillInitialized.current) {
      gsap.set(pill, { y, height, opacity: 1, force3D: true });
      pillInitialized.current = true;
    } else {
      gsap.to(pill, {
        y,
        height,
        opacity: 1,
        duration: 0.34,
        ease: APPLE_MOTION.easePill,
        force3D: true,
        overwrite: 'auto',
      });
    }
  }, [location.pathname, groupedModules]);

  return (
    <aside
      data-testid="app-sidebar"
      className="apple-vibrancy-sidebar shrink-0 flex h-full min-h-0 flex-col select-none z-20"
    >
      {/* macOS 风格品牌顶栏 */}
      <div className="workspace-rail-header h-[52px] px-4 shrink-0 flex items-center justify-between">
        <div className="flex items-center gap-2.5 min-w-0">
          <LogoMark size={24} />
          <span className="workspace-nav-label font-semibold text-[14px] tracking-tight text-foreground truncate">
            Personal Hub
          </span>
        </div>
        <button
          type="button"
          onClick={() => navigate('/settings?section=modules')}
          title="管理与开关功能模块"
          aria-label="管理功能模块"
          className="apple-pressable w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06] transition"
        >
          <SlidersHorizontal size={14} strokeWidth={1.85} />
        </button>
      </div>

      {/* Spotlight 搜索框入口 */}
      <div className="workspace-rail-search px-3 pb-2">
        <button
          type="button"
          onClick={() => window.dispatchEvent(new Event('ph:open-command'))}
          className="apple-pressable flex items-center gap-2 w-full h-8 px-2.5 rounded-[9px] bg-foreground/[0.055] hover:bg-foreground/[0.085] text-[12.5px] text-muted-foreground hover:text-foreground transition"
          aria-label="打开命令面板"
        >
          <Search size={13.5} strokeWidth={1.9} aria-hidden="true" />
          <span className="workspace-nav-label">搜索或跳转…</span>
          <kbd className="ml-auto px-1.5 py-0.5 rounded-[5px] bg-background/70 border border-border/60 text-[10px] font-medium text-muted-foreground">
            ⌘K
          </kbd>
        </button>
      </div>

      {/* 模块化动态导航列表（带 GSAP 滑动高光胶囊） */}
      <nav
        aria-label="工作站导航"
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-y-contain px-2.5 py-1.5"
      >
        <div ref={navInnerRef} className="relative space-y-4">
          <div
            ref={activePillRef}
            aria-hidden="true"
            className="pointer-events-none absolute left-0 right-0 top-0 z-0 rounded-[10px] bg-card/90 dark:bg-white/[0.11] shadow-[0_1px_3px_rgba(0,0,0,0.08),inset_0_0.5px_0_rgba(255,255,255,0.6)] dark:shadow-[0_1px_4px_rgba(0,0,0,0.35),inset_0_0.5px_0_rgba(255,255,255,0.12)]"
            style={{ opacity: 0 }}
          />
          {groupedModules.map(({ label, items }) => (
            <div key={label} className="space-y-0.5">
              <p className="workspace-rail-group px-2.5 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground/85">
                {label}
              </p>
              {items.map((mod) => (
                <SidebarNavItem key={mod.id} mod={mod} />
              ))}
            </div>
          ))}
        </div>
      </nav>

      {/* 底部个人账号与云同步状态独立区块 */}
      <SidebarAccountStatus />
      <SidebarResize panel="workspace" />
    </aside>
  );
};
