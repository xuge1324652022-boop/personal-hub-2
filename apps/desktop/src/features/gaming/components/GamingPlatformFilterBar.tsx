/** 展示游戏来源筛选项并把变更传递给当前列表。 */

import React, { useRef } from 'react';
import { ChevronDown, ChevronUp, Download, HardDrive, Upload } from 'lucide-react';
import { APPLE_MOTION, gsap, shouldSkipMotion, useGSAP } from '@/design-system';
import type { GamePlatform } from '@/features/gaming/platformAdapter';
import {
  getPlatformMeta,
  PLATFORM_CATALOG,
  type PlatformCatalogMeta,
} from '@/features/gaming/platformCatalog';
import type { GamingEntryRecord } from '@/features/gaming/gamingRepository';
import type { LibraryImportSource } from '@/features/gaming/providerLibraryImport';
import { PlatformIcon } from './PlatformIcon';
import { SteamConnectionPanel } from './SteamConnectionPanel';
import { OfficialPortal } from './OfficialPortal';
import { XboxSyncPanel } from './XboxSyncPanel';

type SteamPanelProps = React.ComponentProps<typeof SteamConnectionPanel>;

interface GamingPlatformFilterBarProps {
  status: string;
  selectedPlatform: GamePlatform | 'all';
  setSelectedPlatform: (plat: GamePlatform | 'all') => void;
  totalGameCount: number;
  highlightedPlatformTabs: PlatformCatalogMeta[];
  entryCountByPlatform: Map<GamePlatform, number>;
  showAllPlatformStatus: boolean;
  setShowAllPlatformStatus: React.Dispatch<React.SetStateAction<boolean>>;
  expectedProfileId: string;
  currentUserId: string | null;
  entries: GamingEntryRecord[];
  steamPanelProps: SteamPanelProps;
  onOpenImportModal: (platform?: GamePlatform | null, source?: LibraryImportSource) => void;
  onOpenScanModal: () => void;
}

/**
 * 游戏生涯 · 15 平台快捷筛选栏、Steam/Xbox 同步面板与全平台能力矩阵抽屉
 */
export const GamingPlatformFilterBar: React.FC<GamingPlatformFilterBarProps> = ({
  status,
  selectedPlatform,
  setSelectedPlatform,
  totalGameCount,
  highlightedPlatformTabs,
  entryCountByPlatform,
  showAllPlatformStatus,
  setShowAllPlatformStatus,
  expectedProfileId,
  currentUserId,
  entries,
  steamPanelProps,
  onOpenImportModal,
  onOpenScanModal,
}) => {
  const matrixRef = useRef<HTMLDivElement>(null);
  const selectedPlatformMeta =
    selectedPlatform === 'all' ? null : getPlatformMeta(selectedPlatform);

  useGSAP(
    () => {
      if (!showAllPlatformStatus || !matrixRef.current || shouldSkipMotion()) return;
      gsap.fromTo(
        matrixRef.current,
        { opacity: 0, y: -8 },
        {
          opacity: 1,
          y: 0,
          duration: 0.28,
          ease: APPLE_MOTION.easeOut,
          clearProps: 'transform,opacity',
        }
      );
    },
    { scope: matrixRef, dependencies: [showAllPlatformStatus] }
  );

  return (
    <section data-gsap-item className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="按平台筛选">
          <button
            type="button"
            role="tab"
            aria-selected={selectedPlatform === 'all'}
            data-testid="gaming-platform-tab-all"
            onClick={() => setSelectedPlatform('all')}
            className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition apple-pressable ${
              selectedPlatform === 'all'
                ? 'bg-foreground text-background border-foreground shadow-sm'
                : 'bg-card text-muted-foreground border-border hover:text-foreground hover:bg-surface-subtle'
            }`}
          >
            <PlatformIcon platform="all" />
            <span className="sr-only">全部平台</span>
            {status === 'ready' && totalGameCount > 0 && (
              <span className="opacity-80 tabular-nums">{totalGameCount}</span>
            )}
          </button>

          {highlightedPlatformTabs.map((plat) => {
            const count = entryCountByPlatform.get(plat.id) ?? 0;
            const isSelected = selectedPlatform === plat.id;
            return (
              <button
                key={plat.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                data-testid={`gaming-platform-tab-${plat.id}`}
                onClick={() => setSelectedPlatform(plat.id)}
                className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition apple-pressable ${
                  isSelected
                    ? 'bg-foreground text-background border-foreground shadow-sm'
                    : 'bg-card text-muted-foreground border-border hover:text-foreground hover:bg-surface-subtle'
                }`}
              >
                <PlatformIcon platform={plat.id} />
                <span className="sr-only">{plat.displayName}</span>
                {count > 0 && <span className="opacity-80 tabular-nums">{count}</span>}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          data-testid="gaming-toggle-platform-status-btn"
          onClick={() => setShowAllPlatformStatus((prev) => !prev)}
          className="h-8 px-3 rounded-full border border-border bg-card text-xs text-muted-foreground hover:text-foreground hover:bg-surface-subtle inline-flex items-center gap-1 transition apple-pressable"
        >
          <span>平台接入</span>
          {showAllPlatformStatus ? (
            <ChevronUp className="w-3.5 h-3.5" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5" />
          )}
        </button>
      </div>

      {/* Steam 同步入口独立于统计筛选 */}
      {(selectedPlatform === 'steam' || steamPanelProps.focusSync) && status !== 'error' && (
        <SteamConnectionPanel key={expectedProfileId} {...steamPanelProps} />
      )}

      {(selectedPlatform === 'xbox' || selectedPlatform === 'playstation' || selectedPlatform === 'nintendo') && (
        <OfficialPortal key={selectedPlatform} platform={selectedPlatform} />
      )}

      {/* Xbox 专属同步面板 */}
      {selectedPlatform === 'xbox' && (
        <XboxSyncPanel
          key={expectedProfileId}
          userId={currentUserId}
          onOpenProviderImport={() => onOpenImportModal('xbox', 'openxbl')}
          onOpenFileImport={() => onOpenImportModal('xbox')}
          lastSyncedAt={
            entries.reduce(
              (latest, entry) =>
                entry.platformId === 'xbox' && entry.librarySource === 'openxbl'
                  ? Math.max(latest, entry.lastSyncedAt ?? 0)
                  : latest,
              0
            ) || null
          }
        />
      )}

      {selectedPlatformMeta && selectedPlatform !== 'steam' && selectedPlatform !== 'xbox' && (
        <div
          data-testid="gaming-selected-platform-status"
          className="apple-bento-card p-4 space-y-2 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-medium ${selectedPlatformMeta.badgeClass}`}
              >
                <PlatformIcon platform={selectedPlatformMeta.id} />
                {selectedPlatformMeta.displayName}
              </span>
              <span className="font-semibold text-foreground">
                {selectedPlatformMeta.integrationStatus}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {selectedPlatform === 'epic' && (
                <button
                  type="button"
                  data-testid="gaming-provider-import-btn"
                  onClick={() => onOpenImportModal('epic', 'legendary')}
                  className="inline-flex h-7 items-center gap-1 rounded-full bg-primary px-3 text-[11px] font-medium text-primary-foreground hover:bg-primary/90 apple-pressable"
                >
                  <Download className="h-3 w-3" />
                  导入 Legendary 游戏库
                </button>
              )}
              {(selectedPlatformMeta.id === 'windows' ||
                selectedPlatformMeta.id === 'epic' ||
                selectedPlatformMeta.id === 'gog') && (
                <button
                  type="button"
                  data-testid="gaming-platform-scan-installed-btn"
                  onClick={onOpenScanModal}
                  className="h-7 px-3 rounded-full border border-border bg-card text-foreground text-[11px] font-medium hover:bg-surface-subtle inline-flex items-center gap-1 transition apple-pressable"
                >
                  <HardDrive className="w-3 h-3" />
                  <span>扫描本机清单</span>
                </button>
              )}
              <button
                type="button"
                data-testid="gaming-platform-import-btn"
                onClick={() => onOpenImportModal(selectedPlatformMeta.id)}
                className="h-7 px-3 rounded-full border border-border bg-card text-foreground text-[11px] font-medium hover:bg-surface-subtle inline-flex items-center gap-1 transition apple-pressable"
              >
                <Upload className="w-3 h-3" />
                <span>导入 CSV / JSON</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 展开查看全部 15 个平台能力矩阵 */}
      {showAllPlatformStatus && (
        <div
          ref={matrixRef}
          data-testid="gaming-platform-status-drawer"
          className="apple-bento-card p-4 space-y-3"
        >
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {PLATFORM_CATALOG.map((plat) => {
              const active = selectedPlatform === plat.id;
              const count = entryCountByPlatform.get(plat.id) ?? 0;
              return (
                <button
                  key={plat.id}
                  type="button"
                  onClick={() => setSelectedPlatform(plat.id)}
                  className={`p-3 rounded-xl border text-left transition space-y-1.5 apple-pressable ${
                    active
                      ? 'border-primary bg-primary/5'
                      : 'border-border bg-surface-subtle/40 hover:bg-surface-subtle'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                      <PlatformIcon platform={plat.id} />
                      <span>
                        {plat.displayName}
                        {count > 0 ? ` (${count})` : ''}
                      </span>
                    </span>
                  </div>
                  <p className="text-[11px] text-muted-foreground leading-snug">
                    <span className="text-foreground/80 font-medium">库：</span>
                    {plat.libraryCapability}
                  </p>
                  <p className="text-[11px] text-muted-foreground leading-snug">
                    <span className="text-foreground/80 font-medium">时长：</span>
                    {plat.playtimeCapability}
                  </p>
                  <p className="text-[11px] text-muted-foreground leading-snug">
                    <span className="text-foreground/80 font-medium">状态：</span>
                    {plat.integrationStatus}
                  </p>
                  <p className="text-[11px] text-muted-foreground leading-snug">
                    {plat.fallbackText}
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
};
