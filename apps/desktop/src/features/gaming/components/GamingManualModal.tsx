/** 录入或修改游戏游玩记录，提交前校验表单。 */

import React, { useRef } from 'react';
import { AlertCircle, X } from 'lucide-react';
import { useDialogEntrance } from '@/design-system';
import type { GamePlatform } from '@/features/gaming/platformAdapter';
import { formatPlaytimeExact, type GameCategory } from '@/features/gaming/playtimeStats';
import {
  OWNERSHIP_STATUS_LIST,
  PLATFORM_CATALOG,
  type OwnershipStatus,
} from '@/features/gaming/platformCatalog';

export type ComputedTimeRangeResult =
  | { valid: false; error: string }
  | { valid: true; startedAt: number; endedAt: number; spanSeconds: number }
  | null;

interface GamingManualModalProps {
  modalMode: 'playtime' | 'library';
  setModalMode: (mode: 'playtime' | 'library') => void;
  isSaving: boolean;
  formValidationError: string | null;
  saveError: string | null;
  targetEntryId: string | null;
  setTargetEntryId: (id: string | null) => void;
  formTitle: string;
  setFormTitle: (v: string) => void;
  formPlatform: GamePlatform;
  setFormPlatform: (v: GamePlatform) => void;
  formOwnershipStatus: OwnershipStatus;
  setFormOwnershipStatus: (v: OwnershipStatus) => void;
  formDate: string;
  setFormDate: (v: string) => void;
  useExplicitTimeRange: boolean;
  setUseExplicitTimeRange: (v: boolean) => void;
  formHours: string;
  setFormHours: (v: string) => void;
  formMinutes: string;
  setFormMinutes: (v: string) => void;
  formStartTime: string;
  setFormStartTime: (v: string) => void;
  formEndTime: string;
  setFormEndTime: (v: string) => void;
  formEndNextDay: boolean;
  setFormEndNextDay: (v: boolean) => void;
  computedTimeRange: ComputedTimeRangeResult;
  formCategory: GameCategory;
  setFormCategory: (v: GameCategory) => void;
  formExcluded: boolean;
  setFormExcluded: (v: boolean) => void;
  formNote: string;
  setFormNote: (v: string) => void;
  onClose: () => void;
  onSubmit: (e: React.FormEvent) => Promise<void>;
}

/**
 * 游戏生涯 · 手动补录游玩时长 / 手动添加到跨平台游戏库模态框
 */
export const GamingManualModal: React.FC<GamingManualModalProps> = ({
  modalMode,
  setModalMode,
  isSaving,
  formValidationError,
  saveError,
  targetEntryId,
  setTargetEntryId,
  formTitle,
  setFormTitle,
  formPlatform,
  setFormPlatform,
  formOwnershipStatus,
  setFormOwnershipStatus,
  formDate,
  setFormDate,
  useExplicitTimeRange,
  setUseExplicitTimeRange,
  formHours,
  setFormHours,
  formMinutes,
  setFormMinutes,
  formStartTime,
  setFormStartTime,
  formEndTime,
  setFormEndTime,
  formEndNextDay,
  setFormEndNextDay,
  computedTimeRange,
  formCategory,
  setFormCategory,
  formExcluded,
  setFormExcluded,
  formNote,
  setFormNote,
  onClose,
  onSubmit,
}) => {
  const cardRef = useRef<HTMLDivElement>(null);

  useDialogEntrance(cardRef, { scale: 0.96, y: 12 });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="gaming-manual-modal-title"
      data-testid="gaming-manual-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-md p-4"
    >
      <div
        ref={cardRef}
        className="w-full max-w-lg rounded-2xl border border-border bg-card shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-border bg-surface-subtle/80">
          <h3 id="gaming-manual-modal-title" className="text-sm font-semibold text-foreground">
            {modalMode === 'library' ? '手动添加游戏到跨平台游戏库' : '手动补录游戏时长'}
          </h3>
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            className="p-1 rounded-full text-muted-foreground hover:text-foreground hover:bg-foreground/5 transition disabled:opacity-50"
            aria-label="关闭弹窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void onSubmit(e)} className="p-5 space-y-4">
          {/* 模式切换 */}
          <div className="inline-flex p-0.5 rounded-full border border-border bg-surface-subtle text-xs">
            <button
              type="button"
              data-testid="gaming-modal-mode-playtime"
              onClick={() => {
                setModalMode('playtime');
                if (formOwnershipStatus === 'manual_added') {
                  setFormOwnershipStatus('played_only');
                }
              }}
              className={`px-3.5 py-1 rounded-full transition ${
                modalMode === 'playtime'
                  ? 'bg-card text-foreground font-semibold shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              补录游玩时长
            </button>
            <button
              type="button"
              data-testid="gaming-modal-mode-library"
              onClick={() => {
                setModalMode('library');
                if (formOwnershipStatus === 'played_only') {
                  setFormOwnershipStatus('manual_added');
                }
              }}
              className={`px-3.5 py-1 rounded-full transition ${
                modalMode === 'library'
                  ? 'bg-card text-foreground font-semibold shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              仅入库（时长未知）
            </button>
          </div>

          {(formValidationError || saveError) && (
            <div
              role="alert"
              data-testid="gaming-manual-save-error"
              className="p-3 rounded-xl border border-red-200 bg-red-50 dark:border-red-500/20 dark:bg-red-500/10 flex items-start gap-2 text-xs text-red-700 dark:text-red-400"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{formValidationError || saveError}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5 sm:col-span-2">
              <label className="text-xs font-medium text-foreground block">
                游戏名称 <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                data-testid="gaming-input-title"
                value={formTitle}
                onChange={(e) => {
                  setFormTitle(e.target.value);
                  if (targetEntryId) setTargetEntryId(null);
                }}
                placeholder="例如：黑神话：悟空、塞尔达传说：王国之泪"
                disabled={isSaving}
                className="w-full h-9 px-3 rounded-lg bg-background border border-border text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring/20 focus:border-primary"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground block">
                所属平台 <span className="text-red-500">*</span>
              </label>
              <select
                data-testid="gaming-input-platform"
                value={formPlatform}
                onChange={(e) => {
                  setFormPlatform(e.target.value as GamePlatform);
                  if (targetEntryId) setTargetEntryId(null);
                }}
                disabled={isSaving}
                className="w-full h-9 px-2.5 rounded-lg bg-background border border-border text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring/20 focus:border-primary"
              >
                {PLATFORM_CATALOG.map((plat) => (
                  <option key={plat.id} value={plat.id}>
                    {plat.displayName}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground block">拥有状态</label>
              <select
                data-testid="gaming-input-ownership"
                value={formOwnershipStatus}
                onChange={(e) => setFormOwnershipStatus(e.target.value as OwnershipStatus)}
                disabled={isSaving}
                className="w-full h-9 px-2.5 rounded-lg bg-background border border-border text-xs text-foreground"
              >
                {OWNERSHIP_STATUS_LIST.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>

            {modalMode === 'playtime' && (
              <div className="space-y-1.5 sm:col-span-2">
                <label className="text-xs font-medium text-foreground block">
                  游玩日期 <span className="text-red-500">*</span>
                </label>
                <input
                  type="date"
                  data-testid="gaming-input-date"
                  value={formDate}
                  onChange={(e) => setFormDate(e.target.value)}
                  disabled={isSaving}
                  className="w-full h-9 px-3 rounded-lg bg-background border border-border text-xs font-mono text-foreground focus:outline-none focus:ring-2 focus:ring-ring/20 focus:border-primary"
                />
              </div>
            )}
          </div>

          {modalMode === 'playtime' ? (
            <div className="p-3 rounded-xl border border-border bg-surface-subtle/50 space-y-3">
              <label className="flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer select-none">
                <input
                  type="checkbox"
                  data-testid="gaming-input-use-time-range"
                  checked={useExplicitTimeRange}
                  onChange={(e) => setUseExplicitTimeRange(e.target.checked)}
                  disabled={isSaving}
                  className="rounded border-border text-primary focus:ring-primary"
                />
                <span>填写明确起止时间（保存为含起止时间的游玩会话）</span>
              </label>

              {!useExplicitTimeRange ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[11px] text-muted-foreground block">小时</label>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        data-testid="gaming-input-hours"
                        value={formHours}
                        onChange={(e) => setFormHours(e.target.value)}
                        disabled={isSaving}
                        className="w-full h-8 px-2.5 rounded-lg bg-background border border-border text-xs font-mono text-foreground"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] text-muted-foreground block">分钟</label>
                      <input
                        type="number"
                        min="0"
                        max="5999"
                        step="1"
                        data-testid="gaming-input-minutes"
                        value={formMinutes}
                        onChange={(e) => setFormMinutes(e.target.value)}
                        disabled={isSaving}
                        className="w-full h-8 px-2.5 rounded-lg bg-background border border-border text-xs font-mono text-foreground"
                      />
                    </div>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    未填写起止时间时，仅保存为补录记录，不会编造开始或结束时钟时间。
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[11px] text-muted-foreground block">开始时间</label>
                      <input
                        type="time"
                        data-testid="gaming-input-start-time"
                        value={formStartTime}
                        onChange={(e) => setFormStartTime(e.target.value)}
                        disabled={isSaving}
                        className="w-full h-8 px-2.5 rounded-lg bg-background border border-border text-xs font-mono text-foreground"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] text-muted-foreground block">结束时间</label>
                      <input
                        type="time"
                        data-testid="gaming-input-end-time"
                        value={formEndTime}
                        onChange={(e) => setFormEndTime(e.target.value)}
                        disabled={isSaving}
                        className="w-full h-8 px-2.5 rounded-lg bg-background border border-border text-xs font-mono text-foreground"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <label className="inline-flex items-center gap-1.5 text-muted-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        checked={formEndNextDay}
                        onChange={(e) => setFormEndNextDay(e.target.checked)}
                        disabled={isSaving}
                        className="rounded border-border text-primary"
                      />
                      <span>结束时间跨至次日</span>
                    </label>
                    {computedTimeRange?.valid ? (
                      <span className="text-primary font-medium tabular-nums">
                        会话时长：{formatPlaytimeExact(computedTimeRange.spanSeconds)}
                      </span>
                    ) : (
                      <span className="text-red-600 dark:text-red-400">
                        {computedTimeRange?.error}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="p-3 rounded-xl border border-border bg-surface-subtle/50 text-[11px] text-muted-foreground leading-relaxed">
              仅入库模式不会虚构 0 小时游玩时长，在「我的游戏库」中将准确显示为「未知」，后续可随时补录时长或等待平台自动同步。
            </div>
          )}

          {/* 分类与排除 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground block">条目分类</label>
              <select
                data-testid="gaming-input-category"
                value={formCategory}
                onChange={(e) => setFormCategory(e.target.value as GameCategory)}
                disabled={isSaving}
                className="w-full h-9 px-2.5 rounded-lg bg-background border border-border text-xs text-foreground"
              >
                <option value="game">游戏（默认计入统计）</option>
                <option value="software">软件（不计入默认统计）</option>
                <option value="unclassified">未分类（不计入默认统计）</option>
              </select>
            </div>

            <label className="h-9 px-3 rounded-lg border border-border bg-background flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
              <input
                type="checkbox"
                data-testid="gaming-input-excluded"
                checked={formExcluded}
                onChange={(e) => setFormExcluded(e.target.checked)}
                disabled={isSaving}
                className="rounded border-border text-primary"
              />
              <span>排除出默认统计</span>
            </label>
          </div>

          {modalMode === 'playtime' && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground block">备注（可选）</label>
              <input
                type="text"
                data-testid="gaming-input-note"
                value={formNote}
                onChange={(e) => setFormNote(e.target.value)}
                placeholder="例如：通关第二章、本地补录"
                disabled={isSaving}
                className="w-full h-9 px-3 rounded-lg bg-background border border-border text-xs text-foreground"
              />
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
            <button
              type="button"
              data-testid="gaming-manual-cancel-btn"
              disabled={isSaving}
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-full border border-border bg-card text-foreground text-xs font-medium hover:bg-surface-subtle transition disabled:opacity-50 apple-pressable"
            >
              取消
            </button>
            <button
              type="submit"
              data-testid="gaming-manual-submit-btn"
              disabled={isSaving}
              className="px-4 py-1.5 rounded-full bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition disabled:opacity-50 disabled:cursor-not-allowed apple-pressable"
            >
              {isSaving ? '保存中…' : '保存到本机'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
