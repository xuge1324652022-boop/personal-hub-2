/** 显示本机已安装游戏扫描结果并提交用户选中的条目。 */

import React, { useMemo, useState, useEffect } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  HardDrive,
  RefreshCw,
  Search,
  X,
  Folder,
  FileCode,
} from 'lucide-react';
import type { GamePlatform } from '../platformAdapter';
import type {
  ImportInstalledGameInput,
  ScanLocalGamesResult,
  ScannedGameCandidate,
} from '../gamingRepository';
import { getPlatformMeta } from '../platformCatalog';

export interface InstalledScanModalProps {
  isOpen: boolean;
  userId: string | null;
  isScanning: boolean;
  scanResult: ScanLocalGamesResult | null;
  scanError: string | null;
  isImporting: boolean;
  onClose: () => void;
  onScan: () => Promise<void>;
  onConfirmImport: (
    items: ImportInstalledGameInput[]
  ) => Promise<{ ok: boolean; error?: string }>;
}

export const InstalledScanModal: React.FC<InstalledScanModalProps> = ({
  isOpen,
  isScanning,
  scanResult,
  scanError,
  isImporting,
  onClose,
  onScan,
  onConfirmImport,
}) => {
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [filterQuery, setFilterQuery] = useState('');
  const [filterPlatform, setFilterPlatform] = useState<GamePlatform | 'all'>('all');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [prevScanResult, setPrevScanResult] = useState<ScanLocalGamesResult | null>(null);

  // When new scan results arrive, auto-select all newly discovered games by default
  if (prevScanResult !== scanResult) {
    setPrevScanResult(scanResult);
    if (!scanResult) {
      setSelectedKeys(new Set());
    } else {
      const initial = new Set<string>();
      for (const item of scanResult.items) {
        if (!item.alreadyInLibrary) {
          initial.add(`${item.platformId}::${item.title.trim().toLowerCase()}`);
        }
      }
      setSelectedKeys(initial);
    }
  }

  // Trigger scan when modal opens if no scan result exists yet
  useEffect(() => {
    if (isOpen && !scanResult && !isScanning) {
      void onScan();
    }
  }, [isOpen, scanResult, isScanning, onScan]);

  const candidateKey = (item: ScannedGameCandidate) =>
    `${item.platformId}::${item.title.trim().toLowerCase()}`;

  const filteredItems = useMemo(() => {
    if (!scanResult) return [];
    return scanResult.items.filter((item) => {
      if (filterPlatform !== 'all' && item.platformId !== filterPlatform) {
        return false;
      }
      if (filterQuery.trim()) {
        const q = filterQuery.trim().toLowerCase();
        const matchesTitle = item.title.toLowerCase().includes(q);
        const matchesDir = item.installDir?.toLowerCase().includes(q) ?? false;
        const matchesExe = item.executablePath?.toLowerCase().includes(q) ?? false;
        if (!matchesTitle && !matchesDir && !matchesExe) {
          return false;
        }
      }
      return true;
    });
  }, [scanResult, filterPlatform, filterQuery]);

  const newUnselectedCount = useMemo(() => {
    if (!scanResult) return 0;
    return scanResult.items.filter(
      (item) => !item.alreadyInLibrary && !selectedKeys.has(candidateKey(item))
    ).length;
  }, [scanResult, selectedKeys]);

  const selectedCount = selectedKeys.size;

  const handleToggle = (item: ScannedGameCandidate) => {
    if (item.alreadyInLibrary) return;
    const key = candidateKey(item);
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const handleSelectAllNew = () => {
    if (!scanResult) return;
    const next = new Set<string>();
    for (const item of scanResult.items) {
      if (!item.alreadyInLibrary) {
        next.add(candidateKey(item));
      }
    }
    setSelectedKeys(next);
  };

  const handleDeselectAll = () => {
    setSelectedKeys(new Set());
  };

  const handleConfirm = async () => {
    if (!scanResult || selectedKeys.size === 0) return;
    setSubmitError(null);

    const itemsToImport: ImportInstalledGameInput[] = scanResult.items
      .filter((item) => selectedKeys.has(candidateKey(item)))
      .map((item) => ({
        title: item.title,
        platformId: item.platformId,
        externalGameId: item.externalGameId,
        installDir: item.installDir,
        executablePath: item.executablePath,
        category: 'game',
        excluded: false,
      }));

    const res = await onConfirmImport(itemsToImport);
    if (res.ok) {
      onClose();
    } else if (res.error) {
      setSubmitError(res.error);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-labelledby="scan-modal-title"
      data-testid="gaming-scan-installed-modal"
    >
      <div className="relative w-full max-w-4xl max-h-[90vh] flex flex-col rounded-2xl bg-surface border border-border shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border bg-surface-subtle">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-sky-50 dark:bg-sky-500/10 flex items-center justify-center text-sky-600 dark:text-sky-400">
              <HardDrive className="w-5 h-5" />
            </div>
            <div>
              <h2 id="scan-modal-title" className="text-lg font-semibold text-foreground">
                本机已安装游戏扫描
              </h2>
              <p className="text-xs text-muted-foreground">
                只读读取 Windows PC、Epic Games、GOG 安装清单与注册表 · 仅存本机 SQLite
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-surface transition-colors"
            aria-label="关闭"
            data-testid="gaming-scan-modal-close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {/* Integrity & Boundary Notice */}
          <div className="rounded-xl p-3.5 bg-amber-500/10 border border-amber-500/20 text-xs text-amber-900 dark:text-amber-200 space-y-1">
            <div className="flex items-center gap-1.5 font-medium">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>数据一致性与拥有权边界说明</span>
            </div>
            <p className="leading-relaxed pl-5 text-muted-foreground dark:text-amber-200/80">
              从本机清单检测到的条目在入库后统一标为<strong>「本机已安装」（installed_only）</strong>，游玩时长标为<strong>「未知」</strong>。绝不自动反推账号购买拥有权，绝不编造虚构游玩时长。
            </p>
          </div>

          {/* Action Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex items-center gap-2 flex-1 min-w-[260px]">
              <div className="relative flex-1">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="text"
                  placeholder="按游戏名称、安装路径或可执行文件名筛选..."
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                  className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-border bg-surface text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  data-testid="gaming-scan-filter-input"
                />
              </div>
              <select
                value={filterPlatform}
                onChange={(e) => setFilterPlatform(e.target.value as GamePlatform | 'all')}
                className="px-2.5 py-1.5 text-xs rounded-lg border border-border bg-surface text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                data-testid="gaming-scan-platform-select"
              >
                <option value="all">全部检测平台</option>
                <option value="windows">Windows PC</option>
                <option value="epic">Epic Games</option>
                <option value="gog">GOG</option>
              </select>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void onScan()}
                disabled={isScanning}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-surface hover:bg-surface-subtle text-xs font-medium text-foreground transition-colors disabled:opacity-50"
                data-testid="gaming-rescan-btn"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
                {isScanning ? '正在扫描本机...' : '重新扫描'}
              </button>
            </div>
          </div>

          {/* Stats Bar & Selection Controls */}
          {scanResult && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-surface-subtle border border-border text-xs">
              <div className="flex items-center gap-3 text-muted-foreground">
                <span>
                  共检测到 <strong className="text-foreground">{scanResult.totalFound}</strong> 款
                </span>
                <span>•</span>
                <span>
                  已在库 <strong className="text-foreground">{scanResult.totalFound - scanResult.newFound}</strong> 款
                </span>
                <span>•</span>
                <span>
                  可新入库 <strong className="text-primary">{scanResult.newFound}</strong> 款
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleSelectAllNew}
                  disabled={newUnselectedCount === 0}
                  className="px-2 py-1 text-xs text-primary hover:underline font-medium disabled:opacity-40"
                  data-testid="gaming-scan-select-all"
                >
                  全选新条目
                </button>
                <button
                  type="button"
                  onClick={handleDeselectAll}
                  disabled={selectedCount === 0}
                  className="px-2 py-1 text-xs text-muted-foreground hover:underline disabled:opacity-40"
                  data-testid="gaming-scan-deselect-all"
                >
                  取消选择
                </button>
              </div>
            </div>
          )}

          {/* Error Banner */}
          {scanError && (
            <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/20 text-xs text-rose-600 dark:text-rose-400 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>扫描失败：{scanError}</span>
            </div>
          )}

          {submitError && (
            <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/20 text-xs text-rose-600 dark:text-rose-400 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>入库失败：{submitError}</span>
            </div>
          )}

          {/* Loading State */}
          {isScanning && (
            <div className="py-12 flex flex-col items-center justify-center text-center space-y-3">
              <RefreshCw className="w-8 h-8 text-primary animate-spin" />
              <div className="text-sm font-medium text-foreground">
                正在只读扫描本机 Epic Manifests、GOG 注册表与 Windows 卸载项...
              </div>
              <p className="text-xs text-muted-foreground">
                仅读取本机配置文件，不索要登录凭据，不访问远程网络
              </p>
            </div>
          )}

          {/* Empty State */}
          {!isScanning && scanResult && scanResult.items.length === 0 && (
            <div className="py-12 text-center space-y-2 border border-dashed border-border rounded-xl">
              <HardDrive className="w-8 h-8 text-muted-foreground mx-auto" />
              <div className="text-sm font-medium text-foreground">未检测到本机已安装游戏</div>
              <p className="text-xs text-muted-foreground max-w-md mx-auto">
                未在 Windows 注册表、Epic Manifests 或 GOG 路径找到已知游戏清单。您仍可通过「通用 CSV/JSON 导入」或「手动录入」添加游戏。
              </p>
            </div>
          )}

          {/* Candidate List */}
          {!isScanning && scanResult && scanResult.items.length > 0 && (
            <div className="border border-border rounded-xl overflow-hidden divide-y divide-border">
              <div className="max-h-[380px] overflow-y-auto divide-y divide-border/60">
                {filteredItems.map((item) => {
                  const key = candidateKey(item);
                  const isChecked = selectedKeys.has(key);
                  const platformMeta = getPlatformMeta(item.platformId);

                  return (
                    <div
                      key={key}
                      onClick={() => handleToggle(item)}
                      className={`p-3.5 flex items-start gap-3 transition-colors ${
                        item.alreadyInLibrary
                          ? 'bg-surface-subtle/50 opacity-70 cursor-not-allowed'
                          : isChecked
                          ? 'bg-sky-500/5 hover:bg-sky-500/10 cursor-pointer'
                          : 'bg-surface hover:bg-surface-subtle cursor-pointer'
                      }`}
                      data-testid={`scanned-item-${item.platformId}-${item.title}`}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        disabled={item.alreadyInLibrary}
                        onChange={() => handleToggle(item)}
                        onClick={(e) => e.stopPropagation()}
                        className="mt-1 h-4 w-4 rounded border-border text-primary focus:ring-primary focus:ring-offset-0 disabled:opacity-40"
                      />

                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium border ${platformMeta.badgeClass}`}
                          >
                            {platformMeta.shortLabel}
                          </span>
                          <span className="text-sm font-medium text-foreground truncate">
                            {item.title}
                          </span>
                          {item.alreadyInLibrary ? (
                            <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-muted/20 text-muted-foreground">
                              <CheckCircle2 className="w-3 h-3 text-emerald-500" />
                              已在游戏库
                            </span>
                          ) : (
                            <span className="inline-flex items-center text-[11px] px-2 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30">
                              待入库 · 本机已安装
                            </span>
                          )}
                        </div>

                        {/* Path details */}
                        <div className="flex flex-col gap-0.5 text-[11px] text-muted-foreground">
                          {item.installDir && (
                            <div className="flex items-center gap-1.5 truncate">
                              <Folder className="w-3 h-3 shrink-0 text-muted-foreground/70" />
                              <span className="truncate">{item.installDir}</span>
                            </div>
                          )}
                          {item.executablePath && (
                            <div className="flex items-center gap-1.5 truncate font-mono text-[10px]">
                              <FileCode className="w-3 h-3 shrink-0 text-muted-foreground/70" />
                              <span className="truncate">{item.executablePath}</span>
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="text-[11px] text-muted-foreground shrink-0 text-right">
                        <div>时长: <span className="text-foreground">未知</span></div>
                        <div className="text-[10px] text-muted-foreground/80">{item.manifestSource}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-4 border-t border-border bg-surface-subtle">
          <div className="text-xs text-muted-foreground">
            {selectedCount > 0 ? (
              <span>
                已选中 <strong className="text-foreground">{selectedCount}</strong> 款游戏准备入库
              </span>
            ) : (
              <span>请选择要入库的已安装游戏</span>
            )}
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              disabled={isImporting}
              className="px-4 py-2 text-xs font-medium rounded-lg border border-border bg-surface hover:bg-surface-subtle text-foreground transition-colors disabled:opacity-50"
              data-testid="gaming-scan-cancel-btn"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleConfirm()}
              disabled={selectedCount === 0 || isImporting}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground shadow-sm transition-colors disabled:opacity-50"
              data-testid="gaming-scan-confirm-btn"
            >
              {isImporting && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
              {isImporting
                ? '正在入库...'
                : `确认入库 (${selectedCount} 款)`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
