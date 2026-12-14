/** 呈现外部游戏库预览、校验提示和选中条目的导入操作。 */

import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Download,
  FileJson,
  FileSpreadsheet,
  Upload,
  X,
} from 'lucide-react';
import type { GamePlatform } from '../platformAdapter';
import type { GamingEntryRecord, ImportLibraryItemInput } from '../gamingRepository';
import { legendaryLibraryToImport, openXblHistoryToImport, type LibraryImportSource } from '../providerLibraryImport';
import {
  getOwnershipMeta,
  getPlatformMeta,
  PLATFORM_CATALOG,
} from '../platformCatalog';
import { formatPlaytimeHours } from '../playtimeStats';
import {
  buildLibraryImportPreview,
  GAMING_IMPORT_CSV_TEMPLATE,
  GAMING_IMPORT_JSON_TEMPLATE,
  type ImportFormat,
} from '../libraryImportParser';

interface LibraryImportModalProps {
  isOpen: boolean;
  defaultPlatform: GamePlatform | null;
  source?: LibraryImportSource;
  existingEntries: readonly GamingEntryRecord[];
  isSaving: boolean;
  saveError: string | null;
  onClose: () => void;
  onConfirmImport: (
    items: ImportLibraryItemInput[],
    previewSummary: { duplicateCount: number; invalidCount: number }
  ) => Promise<{ ok: boolean; error?: string }>;
}

function triggerDownloadText(filename: string, content: string, mimeType: string) {
  if (typeof window === 'undefined' || typeof Blob === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export const LibraryImportModal: React.FC<LibraryImportModalProps> = ({
  isOpen,
  defaultPlatform,
  source,
  existingEntries,
  isSaving,
  saveError,
  onClose,
  onConfirmImport,
}) => {
  const [format, setFormat] = useState<ImportFormat>('auto');
  const [selectedDefaultPlatform, setSelectedDefaultPlatform] = useState<GamePlatform | ''>(
    defaultPlatform ?? ''
  );
  const [rawText, setRawText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [templateNotice, setTemplateNotice] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [isReading, setIsReading] = useState(false);
  const busy = isSaving || isReading;
  const resetKey = `${isOpen ? 1 : 0}|${defaultPlatform ?? ''}|${source ?? ''}`;
  const [prevResetKey, setPrevResetKey] = useState(resetKey);

  if (prevResetKey !== resetKey) {
    setPrevResetKey(resetKey);
    if (isOpen) {
      setSelectedDefaultPlatform(defaultPlatform ?? '');
      setFormat(source ? 'json' : 'auto');
      setRawText('');
      setFileName(null);
      setTemplateNotice(null);
      setLocalError(null);
    }
  }

  const preview = useMemo(() => {
    if (!rawText.trim()) return null;
    return buildLibraryImportPreview(
      rawText,
      format,
      selectedDefaultPlatform || null,
      existingEntries
    );
  }, [rawText, format, selectedDefaultPlatform, existingEntries]);

  if (!isOpen) return null;

  const readProviderFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file || busy) return;
    setRawText('');
    setLocalError(null);
    setIsReading(true);
    try {
      if (file.size > 20 * 1024 * 1024) throw new Error('请选择 20 MB 以内的 JSON 文件。');
      const text = await file.text();
      setRawText(source === 'openxbl' ? openXblHistoryToImport(JSON.parse(text)) : legendaryLibraryToImport(text));
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : '读取游戏库文件失败。');
    } finally {
      setIsReading(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLocalError(null);
    setFileName(file.name);
    if (file.name.toLowerCase().endsWith('.json')) {
      setFormat('json');
    } else if (file.name.toLowerCase().endsWith('.csv')) {
      setFormat('csv');
    }
    try {
      const text = await file.text();
      setRawText(text);
    } catch {
      setLocalError('读取所选文件失败，请确认文件为 UTF-8 编码的 CSV 或 JSON');
    }
  };

  const handleCopyCsvTemplate = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(GAMING_IMPORT_CSV_TEMPLATE);
        setTemplateNotice('已复制 CSV 字段模板到剪贴板');
      } else {
        setTemplateNotice('已展示 CSV 模板格式，可点击下载按钮保存模板文件');
      }
    } catch {
      setTemplateNotice('复制受限，请直接点击「下载 CSV 模板」');
    }
  };

  const handleConfirm = async () => {
    setLocalError(null);
    if (!preview || preview.parseError) {
      setLocalError(preview?.parseError || '请先输入或上传有效的 CSV / JSON 内容');
      return;
    }
    if (preview.validNewItems.length === 0) {
      setLocalError('没有可新增导入的有效记录（全部为重复或无效条目）');
      return;
    }

    const res = await onConfirmImport(preview.validNewItems, {
      duplicateCount: preview.duplicateCount,
      invalidCount: preview.invalidCount,
    });
    if (res.ok) {
      onClose();
    } else if (res.error) {
      setLocalError(res.error);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="gaming-import-modal-title"
      data-testid="gaming-import-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <div className="w-full max-w-3xl max-h-[90vh] rounded-xl border border-border bg-card shadow-lg flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-border bg-surface-subtle shrink-0">
          <div className="flex items-center gap-2">
            <Upload className="w-4 h-4 text-primary" />
            <h3
              id="gaming-import-modal-title"
              className="text-sm font-semibold text-foreground"
            >
              {source === 'openxbl' ? '导入 Xbox 游玩记录' : source === 'legendary' ? '导入 Epic 游戏库' : '通用 CSV / JSON 跨平台游戏库批量导入'}
            </h3>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="p-1 rounded-md text-muted-foreground hover:text-foreground transition disabled:opacity-50"
            aria-label="关闭导入弹窗"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          {source === 'openxbl' && (
            <div className="space-y-3 text-xs text-muted-foreground">
              <p>选择本机已有的 OpenXBL 游戏历史 JSON 文件。缺失时长显示为未知。</p>
              <input type="file" accept=".json" onChange={(event) => void readProviderFile(event)} disabled={busy} />
            </div>
          )}
          {source === 'legendary' && (
            <div className="space-y-3 text-xs text-muted-foreground">
              <p>导入已登录 Legendary 后导出的 Epic 游戏库，可包含未安装游戏。导出文件不提供游玩时长。</p>
              <p>在 PowerShell 导出 JSON 后，选择生成的文件。</p>
              <code className="block break-all rounded-md border border-border bg-surface-subtle p-2 text-foreground">legendary list-games --json | Out-File -Encoding utf8 epic-library.json</code>
              <input type="file" aria-label="选择 Legendary 游戏库 JSON" accept=".json,application/json"
                onChange={(event) => void readProviderFile(event)} disabled={busy} />
            </div>
          )}
          {/* 模板下载与字段规范说明 */}
          {!source && <div className="p-3.5 rounded-xl border border-border bg-surface-subtle/60 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-foreground">
                标准字段模板（支持全部 15 个平台 · 中英文表头均可识别）
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-testid="gaming-import-download-csv-tpl"
                  onClick={() =>
                    triggerDownloadText(
                      'personal-hub-gaming-template.csv',
                      `\uFEFF${GAMING_IMPORT_CSV_TEMPLATE}`,
                      'text/csv;charset=utf-8'
                    )
                  }
                  className="h-7 px-2.5 rounded-lg border border-border bg-card text-[11px] font-medium text-foreground hover:bg-surface-subtle inline-flex items-center gap-1 transition"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-primary" />
                  <span>下载 CSV 模板</span>
                </button>
                <button
                  type="button"
                  data-testid="gaming-import-download-json-tpl"
                  onClick={() =>
                    triggerDownloadText(
                      'personal-hub-gaming-template.json',
                      GAMING_IMPORT_JSON_TEMPLATE,
                      'application/json;charset=utf-8'
                    )
                  }
                  className="h-7 px-2.5 rounded-lg border border-border bg-card text-[11px] font-medium text-foreground hover:bg-surface-subtle inline-flex items-center gap-1 transition"
                >
                  <FileJson className="w-3.5 h-3.5 text-primary" />
                  <span>下载 JSON 模板</span>
                </button>
                <button
                  type="button"
                  data-testid="gaming-import-copy-csv-tpl"
                  onClick={() => void handleCopyCsvTemplate()}
                  className="h-7 px-2.5 rounded-lg border border-border bg-card text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1 transition"
                >
                  <Copy className="w-3 h-3" />
                  <span>复制 CSV 模板</span>
                </button>
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              核心字段：<code className="px-1 rounded bg-background border border-border">title</code>（必填）、
              <code className="px-1 rounded bg-background border border-border">platform</code>（未填时使用下方默认平台）、
              <code className="px-1 rounded bg-background border border-border">ownership_status</code>（owned / subscription / installed_only / played_only / manual_added）、
              <code className="px-1 rounded bg-background border border-border">playtime_minutes</code>（留空显示「未知」，填 0 显示「0 小时」；也支持 playtime_hours）、
              <code className="px-1 rounded bg-background border border-border">external_id</code>（去重标识）、
              <code className="px-1 rounded bg-background border border-border">category</code>（game / software / unclassified）。
            </p>
            {templateNotice && (
              <p className="text-[11px] text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{templateNotice}</span>
              </p>
            )}
          </div>}

          {/* 错误提示 */}
          {(localError || saveError) && (
            <div
              role="alert"
              data-testid="gaming-import-error"
              className="p-3 rounded-lg border border-red-200 bg-red-50 dark:border-red-500/20 dark:bg-red-500/10 flex items-start gap-2 text-xs text-red-700 dark:text-red-400"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{localError || saveError}</span>
            </div>
          )}

          {/* 文件上传与默认平台 / 格式配置 */}
          {!source && <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground block">导入文件（.csv / .json）</label>
              <label className="h-9 px-3 rounded-lg border border-dashed border-border bg-background hover:bg-surface-subtle flex items-center justify-center gap-1.5 text-xs text-foreground cursor-pointer transition">
                <Download className="w-3.5 h-3.5 rotate-180 text-primary" />
                <span className="truncate">{fileName ? fileName : '选择本地文件'}</span>
                <input
                  type="file"
                  data-testid="gaming-import-file-input"
                  accept=".csv,.json,text/csv,application/json"
                  onChange={handleFileChange}
                  disabled={isSaving}
                  className="hidden"
                />
              </label>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground block">
                默认平台（行内未填时生效）
              </label>
              <select
                data-testid="gaming-import-default-platform"
                value={selectedDefaultPlatform}
                onChange={(e) => setSelectedDefaultPlatform(e.target.value as GamePlatform | '')}
                disabled={isSaving}
                className="w-full h-9 px-2.5 rounded-lg bg-background border border-border text-xs text-foreground"
              >
                <option value="">按文件内 platform 字段决定</option>
                {PLATFORM_CATALOG.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground block">解析格式</label>
              <select
                data-testid="gaming-import-format-select"
                value={format}
                onChange={(e) => setFormat(e.target.value as ImportFormat)}
                disabled={isSaving}
                className="w-full h-9 px-2.5 rounded-lg bg-background border border-border text-xs text-foreground"
              >
                <option value="auto">自动识别（CSV / JSON）</option>
                <option value="csv">强制 CSV</option>
                <option value="json">强制 JSON</option>
              </select>
            </div>
          </div>

          {/* 文本粘贴区 */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground block">
              或直接粘贴 CSV / JSON 内容（自动生成导入前预览）
            </label>
            <textarea
              data-testid="gaming-import-textarea"
              value={rawText}
              onChange={(e) => {
                setRawText(e.target.value);
                setLocalError(null);
              }}
              rows={5}
              disabled={isSaving}
              placeholder="粘贴 CSV（含表头）或 JSON 数组/对象，系统将即时预览新增、重复与无效记录…"
              className="w-full p-3 rounded-lg bg-background border border-border text-xs font-mono text-foreground focus:outline-none focus:ring-2 focus:ring-ring/20 focus:border-primary"
            />
          </div>

          {/* 导入前预览（新增 / 重复 / 无效） */}
          </>}
          {preview && (
            <div
              data-testid="gaming-import-preview"
              className="rounded-xl border border-border bg-surface-subtle/40 overflow-hidden"
            >
              <div className="px-4 py-2.5 border-b border-border bg-surface-subtle flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-semibold text-foreground">
                    导入前预览（{preview.detectedFormat.toUpperCase()}）
                  </span>
                  <span
                    data-testid="gaming-import-count-new"
                    className="px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20 font-medium tabular-nums"
                  >
                    新增 {preview.newCount} 条
                  </span>
                  <span
                    data-testid="gaming-import-count-duplicate"
                    className="px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20 font-medium tabular-nums"
                  >
                    重复 {preview.duplicateCount} 条（跳过不累加）
                  </span>
                  <span
                    data-testid="gaming-import-count-invalid"
                    className="px-2 py-0.5 rounded-full bg-red-500/10 text-red-700 dark:text-red-400 border border-red-500/20 font-medium tabular-nums"
                  >
                    无效 {preview.invalidCount} 条（跳过）
                  </span>
                </div>
              </div>

              {preview.parseError ? (
                <div className="p-4 text-xs text-red-700 dark:text-red-400 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{preview.parseError}</span>
                </div>
              ) : (
                <div className="max-h-56 overflow-y-auto divide-y divide-border bg-card">
                  {preview.rows.map((row) => {
                    const platLabel = row.platformId
                      ? getPlatformMeta(row.platformId).displayName
                      : row.rawPlatform || '未指定';
                    const ownershipMeta = getOwnershipMeta(row.ownershipStatus);
                    const playtimeText =
                      row.lifetimeSeconds === null
                        ? '未知'
                        : row.lifetimeSeconds === 0
                        ? '0 小时'
                        : formatPlaytimeHours(row.lifetimeSeconds);

                    return (
                      <div
                        key={`${row.rowNumber}-${row.title}-${row.status}`}
                        data-testid={`gaming-import-row-${row.rowNumber}`}
                        data-row-status={row.status}
                        className="px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="font-mono text-[10px] text-muted-foreground">
                            #{row.rowNumber}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                              row.status === 'new'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300'
                                : row.status === 'duplicate'
                                ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300'
                                : 'bg-red-50 text-red-700 border-red-200 dark:bg-red-500/15 dark:text-red-300'
                            }`}
                          >
                            {row.status === 'new'
                              ? '新增'
                              : row.status === 'duplicate'
                              ? '重复'
                              : '无效'}
                          </span>
                          <span className="font-medium text-foreground truncate max-w-[200px]">
                            {row.title}
                          </span>
                          <span className="text-[11px] text-muted-foreground">{platLabel}</span>
                          {row.status !== 'invalid' && (
                            <span
                              className={`px-1.5 py-0.5 rounded border text-[10px] ${ownershipMeta.badgeClass}`}
                            >
                              {ownershipMeta.label}
                            </span>
                          )}
                          {row.reason && (
                            <span className="text-[11px] text-muted-foreground">
                              · {row.reason}
                            </span>
                          )}
                        </div>

                        {row.status !== 'invalid' && (
                          <span className="text-[11px] font-mono text-foreground tabular-nums shrink-0">
                            {playtimeText}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-border bg-surface-subtle/60 flex items-center justify-between gap-2 shrink-0">
          <span className="text-[11px] text-muted-foreground">
            导入仅写入当前账号本机 SQLite，重复导入绝不重复建项或累加时长。
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg border border-border bg-card text-foreground text-xs font-medium hover:bg-surface-subtle transition disabled:opacity-50"
            >
              取消
            </button>
            <button
              type="button"
              data-testid="gaming-import-confirm-btn"
              disabled={
                busy ||
                !preview ||
                Boolean(preview.parseError) ||
                preview.validNewItems.length === 0
              }
              onClick={() => void handleConfirm()}
              className="px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSaving
                ? '导入中…'
                : preview && preview.newCount > 0
                ? `确认导入 ${preview.newCount} 条新增`
                : '确认导入'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
