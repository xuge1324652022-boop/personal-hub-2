/** 从模块清单构建可搜索的页面入口，并处理面板键盘导航。 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Moon,
  Search,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import { useSettingsStore } from '@/features/settings/settingsStore';
import { APPLE_MOTION, AppleIconBadge, gsap, shouldSkipMotion } from '@/design-system';
import { getEnabledModules, useModuleRegistryStore } from '@/modules';

type CommandItem = {
  id: string;
  label: string;
  hint?: string;
  group: '导航' | '操作';
  icon: React.ElementType;
  accentGradient?: string;
  keywords?: string;
  run: () => void;
};

export const OPEN_COMMAND_EVENT = 'ph:open-command';

export const CommandPalette: React.FC = () => {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const disabledModuleIds = useModuleRegistryStore((s) => s.disabledModuleIds);
  const theme = useSettingsStore((s) => s.theme);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen((value) => !value);
      } else if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener(OPEN_COMMAND_EVENT, onOpen);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener(OPEN_COMMAND_EVENT, onOpen);
    };
  }, []);

  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) {
      setQuery('');
      setActive(0);
    }
  }

  useEffect(() => {
    if (!open) return;
    if (panelRef.current && !shouldSkipMotion()) {
      gsap.fromTo(
        panelRef.current,
        { opacity: 0, scale: 0.96, y: -10 },
        { opacity: 1, scale: 1, y: 0, duration: 0.24, ease: APPLE_MOTION.easePill }
      );
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  const commands = useMemo<CommandItem[]>(() => {
    const close = () => setOpen(false);
    const enabled = getEnabledModules(disabledModuleIds);

    const nav: CommandItem[] = enabled.map((mod) => ({
      id: 'nav:' + mod.path,
      label: mod.name,
      hint: `${mod.code} · ${mod.path}`,
      group: '导航',
      icon: mod.icon,
      accentGradient: mod.accentGradient,
      keywords: `${mod.path} ${mod.name} ${mod.code} ${mod.description}`,
      run: () => {
        navigate(mod.path);
        close();
      },
    }));

    const moduleActions: CommandItem[] = enabled.flatMap((mod) =>
      (mod.commands ?? []).map((cmd) => ({
        id: cmd.id,
        label: cmd.label,
        hint: cmd.hint,
        group: '操作' as const,
        icon: cmd.icon,
        accentGradient: mod.accentGradient,
        keywords: cmd.keywords,
        run: () => {
          cmd.run({ navigate });
          close();
        },
      }))
    );

    const systemActions: CommandItem[] = [
      {
        id: 'act:manage-modules',
        label: '管理功能模块与开关',
        hint: '检查 / 启用 / 隐藏模块',
        group: '操作',
        icon: SlidersHorizontal,
        accentGradient: 'linear-gradient(180deg, #5AC8FA 0%, #007AFF 100%)',
        keywords: 'module 模块 开关 增删 检查 管理',
        run: () => {
          navigate('/settings?section=modules');
          close();
        },
      },
      {
        id: 'act:theme',
        label: '切换深色 / 浅色外观',
        hint: theme === 'dark' ? '当前：深色' : '当前：浅色',
        group: '操作',
        icon: theme === 'dark' ? Sun : Moon,
        accentGradient: 'linear-gradient(180deg, #8E8E93 0%, #48484A 100%)',
        keywords: 'theme dark light 主题 深色 浅色',
        run: () => {
          const state = useSettingsStore.getState();
          state.setTheme(state.theme === 'dark' ? 'light' : 'dark');
          close();
        },
      },
    ];

    return [...nav, ...moduleActions, ...systemActions];
  }, [navigate, disabledModuleIds, theme]);

  const results = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return commands;
    return commands.filter((command) =>
      (command.label + ' ' + (command.keywords ?? '')).toLowerCase().includes(term)
    );
  }, [commands, query]);

  const [prevQuery, setPrevQuery] = useState(query);
  if (prevQuery !== query) {
    setPrevQuery(query);
    setActive(0);
  }

  useEffect(() => {
    if (!open) return;
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  if (!open) return null;

  const sections: { group: CommandItem['group']; items: CommandItem[] }[] = [
    { group: '导航', items: results.filter((item) => item.group === '导航') },
    { group: '操作', items: results.filter((item) => item.group === '操作') },
  ];

  const onInputKeyDown = (event: React.KeyboardEvent) => {
    if (!results.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((value) => (value + 1) % results.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((value) => (value - 1 + results.length) % results.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      results[active]?.run();
    }
  };

  let cursor = -1;

  return (
    <div
      className="cmdk-backdrop fixed inset-0 z-50 flex items-start justify-center bg-black/30 backdrop-blur-sm pt-[12vh] px-4"
      role="dialog"
      aria-modal="true"
      aria-label="命令面板"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setOpen(false);
      }}
    >
      <div
        ref={panelRef}
        className="apple-vibrancy-popover cmdk-panel w-full max-w-[580px] overflow-hidden rounded-[20px]"
      >
        <div className="flex items-center gap-3 px-4 h-13 py-3 border-b border-border/60">
          <Search size={17} className="text-muted-foreground shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onInputKeyDown}
            placeholder="搜索功能模块、快捷指令…"
            aria-label="搜索命令"
            className="flex-1 bg-transparent text-[15px] text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          <kbd className="px-1.5 py-0.5 rounded-[6px] bg-foreground/[0.06] text-[11px] font-medium text-muted-foreground">
            ESC
          </kbd>
        </div>

        <div ref={listRef} className="max-h-[380px] overflow-y-auto p-2" role="listbox">
          {results.length === 0 && (
            <p className="py-10 text-center text-[13px] text-muted-foreground">没有匹配的模块或命令</p>
          )}
          {sections.map(
            (section) =>
              section.items.length > 0 && (
                <div key={section.group} className="mb-2 last:mb-0">
                  <p className="px-2.5 py-1 text-[11px] font-semibold tracking-wide text-muted-foreground">
                    {section.group}
                  </p>
                  {section.items.map((item) => {
                    cursor += 1;
                    const index = cursor;
                    const isSelected = index === active;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        data-index={index}
                        onMouseEnter={() => setActive(index)}
                        onClick={item.run}
                        className={`w-full flex items-center gap-3 px-2.5 py-2 rounded-[11px] text-left transition-colors ${
                          isSelected
                            ? 'bg-primary text-primary-foreground shadow-sm'
                            : 'text-foreground hover:bg-foreground/[0.05]'
                        }`}
                      >
                        <AppleIconBadge
                          icon={item.icon}
                          gradient={item.accentGradient}
                          size="sm"
                        />
                        <span className="text-[13.5px] font-medium truncate">{item.label}</span>
                        {item.hint && (
                          <span
                            className={`ml-auto text-[11.5px] ${
                              isSelected ? 'text-primary-foreground/80' : 'text-muted-foreground'
                            }`}
                          >
                            {item.hint}
                          </span>
                        )}
                        <ArrowRight
                          size={13}
                          className={isSelected ? 'text-primary-foreground' : 'text-muted-foreground/50'}
                          aria-hidden="true"
                        />
                      </button>
                    );
                  })}
                </div>
              )
          )}
        </div>

        <div className="flex items-center gap-4 px-4 py-2 border-t border-border/60 text-[11px] text-muted-foreground bg-foreground/[0.02]">
          <span>↑↓ 选择</span>
          <span>↵ 执行</span>
          <span>g + 字母 快速跳转</span>
        </div>
      </div>
    </div>
  );
};
