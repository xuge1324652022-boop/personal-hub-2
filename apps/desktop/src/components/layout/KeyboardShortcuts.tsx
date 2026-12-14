/** 将全局快捷键映射到工作区导航和命令面板。 */

import { useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { getEnabledModules, useModuleRegistryStore } from '@/modules';
import { OPEN_COMMAND_EVENT } from './CommandPalette';

function isTypingTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/**
 * 模块注册中心驱动的全局键盘流：
 * - g + 模块声明的 shortcutKey 快速跳转（仅对当前已启用的模块生效）
 * - / 快速唤起 Spotlight 命令面板
 */
export const KeyboardShortcuts = () => {
  const navigate = useNavigate();
  const disabledModuleIds = useModuleRegistryStore((s) => s.disabledModuleIds);

  const gotoMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const mod of getEnabledModules(disabledModuleIds)) {
      if (mod.shortcutKey) {
        map[mod.shortcutKey.toLowerCase()] = mod.path;
      }
    }
    return map;
  }, [disabledModuleIds]);

  useEffect(() => {
    let pendingGoto = false;
    let timer: number | undefined;

    const reset = () => {
      pendingGoto = false;
      if (timer) window.clearTimeout(timer);
      timer = undefined;
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;

      if (event.key === '/') {
        event.preventDefault();
        window.dispatchEvent(new Event(OPEN_COMMAND_EVENT));
        return;
      }

      if (event.key === 'g' && !pendingGoto) {
        pendingGoto = true;
        timer = window.setTimeout(reset, 1200);
        return;
      }

      if (pendingGoto) {
        const route = gotoMap[event.key.toLowerCase()];
        reset();
        if (route) {
          event.preventDefault();
          navigate(route);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      reset();
    };
  }, [navigate, gotoMap]);

  return null;
};
