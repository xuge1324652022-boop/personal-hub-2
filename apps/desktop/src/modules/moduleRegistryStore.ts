/** 持久化可停用模块的启用状态，供路由和后台宿主查阅。 */

import { create } from 'zustand';
import { readStorageJson, writeStorageJson } from '../shared/safeStorage';
import type { ModuleId } from './types';

const STORAGE_KEY = 'personal-hub:disabled-modules-v1';

const CORE_MODULE_IDS: ReadonlySet<ModuleId> = new Set(['dashboard', 'settings']);

function readDisabledModules(): ModuleId[] {
  const parsed = readStorageJson<unknown>(STORAGE_KEY, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (id): id is ModuleId => typeof id === 'string' && !CORE_MODULE_IDS.has(id as ModuleId)
  );
}

function writeDisabledModules(disabled: ModuleId[]): void {
  writeStorageJson(STORAGE_KEY, disabled);
}

interface ModuleRegistryState {
  /** 被用户手动停用的模块 ID 列表（默认空数组，即全部启用） */
  disabledModuleIds: ModuleId[];
  isModuleEnabled: (id: ModuleId) => boolean;
  setModuleEnabled: (id: ModuleId, enabled: boolean) => void;
  toggleModule: (id: ModuleId) => void;
  enableAllModules: () => void;
}

export const useModuleRegistryStore = create<ModuleRegistryState>((set, get) => ({
  disabledModuleIds: readDisabledModules(),

  isModuleEnabled: (id) => {
    if (CORE_MODULE_IDS.has(id)) return true;
    return !get().disabledModuleIds.includes(id);
  },

  setModuleEnabled: (id, enabled) => {
    if (CORE_MODULE_IDS.has(id)) return;
    set((state) => {
      const current = new Set(state.disabledModuleIds);
      if (enabled) {
        current.delete(id);
      } else {
        current.add(id);
      }
      const next = Array.from(current);
      writeDisabledModules(next);
      return { disabledModuleIds: next };
    });
  },

  toggleModule: (id) => {
    if (CORE_MODULE_IDS.has(id)) return;
    const currentlyEnabled = get().isModuleEnabled(id);
    get().setModuleEnabled(id, !currentlyEnabled);
  },

  enableAllModules: () => {
    writeDisabledModules([]);
    set({ disabledModuleIds: [] });
  },
}));
