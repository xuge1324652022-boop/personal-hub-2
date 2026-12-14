/** 预览密码库导入内容，并在用户确认后调用原生导入接口。 */

import { useRef, useState } from 'react';
import { z } from 'zod';
import { VaultPlatformIcon } from './components/VaultPlatformIcon';
import {
  passwordVaultService,
  type VaultImportResult,
  type VaultItemCategory,
} from './passwordVaultService';

const MAX_IMPORT_BYTES = 1024 * 1024;
const utf8 = new TextEncoder();
const importRow = z.object({
  title: z.string().trim().min(1),
  username: z.string().trim().min(1),
  password: z.string().min(1).refine(value => utf8.encode(value).length <= 2560),
  category: z.enum(['web', 'app', 'dev', 'finance', 'other']).default('web'),
  url: z.string().trim().optional(),
});
const importRows = z.array(importRow).min(1).max(250);

interface VaultImportDialogProps {
  profileId: string;
  categoryLabels: Record<VaultItemCategory, { label: string }>;
  onClose: () => void;
  onImported: () => Promise<void>;
  onPasteConsumed: () => Promise<void>;
}

export function VaultImportDialog({ profileId, categoryLabels, onClose, onImported, onPasteConsumed }: VaultImportDialogProps) {
  const [rows, setRows] = useState<z.output<typeof importRows>>([]);
  const [error, setError] = useState('');
  const [result, setResult] = useState<VaultImportResult | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const pending = useRef(false);
  const readVersion = useRef(0);

  function loadText(text: string) {
    setRows([]);
    setError('');
    setResult(null);
    try {
      if (utf8.encode(text).length > MAX_IMPORT_BYTES) {
        setError('导入内容不能超过 1 MB。');
        return;
      }
      const parsed = importRows.safeParse(JSON.parse(text.replace(/^\uFEFF/, '')));
      if (!parsed.success) {
        const row = parsed.error.issues[0]?.path[0];
        setError(typeof row === 'number' ? `请检查第 ${row + 1} 条凭据的字段。` : '每次可导入 1 至 250 条凭据。');
        return;
      }
      setRows(parsed.data);
    } catch {
      setError('请提供有效的 JSON 凭据数组。');
    }
  }

  async function runImport() {
    if (pending.current || rows.length === 0) return;
    pending.current = true;
    setIsImporting(true);
    setResult(null);
    setError('');
    try {
      const imported = await passwordVaultService.importItems(profileId, rows);
      setResult(imported);
      if (imported.failed_rows.length === 0) setRows([]);
      await onImported();
    } catch {
      setError('导入未完成。请检查密码库仍处于解锁状态后重试。');
    } finally {
      pending.current = false;
      setIsImporting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4">
      <section role="dialog" aria-modal="true" aria-labelledby="vault-import-title"
        className="w-full max-w-lg space-y-4 rounded-2xl bg-white p-6 shadow-xl dark:bg-neutral-950">
        <h2 id="vault-import-title" className="text-base font-bold">批量导入密码</h2>
        <p className="text-sm text-neutral-500">
          选择或粘贴 JSON 凭据数组。每条需要 title、username 和 password，可选 category 和 url。
          分类值为 web、app、dev、finance 或 other。
        </p>
        <input aria-label="选择凭据 JSON 文件" type="file" accept=".json,application/json" disabled={isImporting}
          className="block w-full text-sm"
          onChange={async event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (!file) return;
            const version = ++readVersion.current;
            if (file.size > MAX_IMPORT_BYTES) {
              setRows([]);
              setResult(null);
              setError('导入文件不能超过 1 MB。');
              return;
            }
            try {
              const text = await file.text();
              if (!pending.current && readVersion.current === version) loadText(text);
            } catch {
              if (readVersion.current === version) setError('无法读取选中的文件。');
            }
          }} />
        <textarea aria-label="粘贴凭据 JSON" placeholder="在此粘贴 JSON，密码不会显示" readOnly disabled={isImporting}
          className="w-full resize-none rounded-lg border border-neutral-300 bg-transparent px-3 py-2 text-sm dark:border-neutral-700"
          onPaste={event => {
            event.preventDefault();
            readVersion.current += 1;
            loadText(event.clipboardData.getData('text/plain'));
            void onPasteConsumed();
          }} />
        {rows.length > 0 && (
          <div className="space-y-2 text-sm">
            <p>待导入 {rows.length} 条。同名且账号相同的条目会跳过。</p>
            <ul className="max-h-40 overflow-y-auto divide-y divide-neutral-200 dark:divide-neutral-800">
              {rows.map((row, index) => (
                <li key={index} className="flex items-center gap-3 py-1.5">
                  <VaultPlatformIcon item={row} />
                  <span className="min-w-0 flex-1 truncate">{row.title}</span>
                  <span className="shrink-0 text-neutral-500">{categoryLabels[row.category].label}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {error && <p role="alert" className="text-sm text-rose-600">{error}</p>}
        {result && (
          <p role="status" className="text-sm">
            已导入 {result.added} 条，跳过 {result.skipped} 条。
            {result.failed_rows.length > 0 && ` 第 ${result.failed_rows.join('、')} 条保存失败，可重试。`}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={isImporting} className="rounded-lg border px-3 py-2 text-sm">关闭</button>
          <button type="button" onClick={runImport} disabled={isImporting || rows.length === 0}
            className="rounded-lg bg-primary-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">
            {isImporting ? '导入中…' : '确认导入'}
          </button>
        </div>
      </section>
    </div>
  );
}
