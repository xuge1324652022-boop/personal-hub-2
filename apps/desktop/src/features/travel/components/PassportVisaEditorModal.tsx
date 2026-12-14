/** 编辑护照与签证条目，并在保存期间保持表单状态。 */

import { AppleModal } from '@/design-system/AppleModal';
import { getLocalIsoDate } from '@/shared/dateTime';
import React, { useState } from 'react';
import { BookMarked, ShieldCheck, Stamp } from 'lucide-react';
import type {
  PassportDocumentType,
  PassportRecord,
  SavePassportInput,
  SaveVisaInput,
  VisaCategory,
  VisaEntryType,
  VisaRecord,
  VisaRecordStatus,
} from '@personal-hub/contracts';
import {
  PASSPORT_DOC_TYPE_LABELS,
  VISA_CATEGORY_LABELS,
  VISA_ENTRY_TYPE_LABELS,
} from '../travelAnalytics';
import { POPULAR_VISA_DESTINATIONS } from '../travelGeoData';
import { TravelModalHeader } from './TravelModalHeader';

interface PassportEditorModalProps {
  isOpen: boolean;
  editing: PassportRecord | null;
  defaultHolderZh: string;
  defaultHolderEn: string;
  onClose: () => void;
  onSave: (input: SavePassportInput) => Promise<void>;
}

/**
 * 护照 / 出入境证件新建与编辑弹窗（编辑态留空保留原 DPAPI 密文，绝不将明文提前回填到表单）
 */
export const PassportEditorModal: React.FC<PassportEditorModalProps> = ({
  isOpen,
  editing,
  defaultHolderZh,
  defaultHolderEn,
  onClose,
  onSave,
}) => {
  const [documentType, setDocumentType] = useState<PassportDocumentType>('ordinary_passport');
  const [issuingCountry, setIssuingCountry] = useState('中国');
  const [issuingCountryCode, setIssuingCountryCode] = useState('CN');
  const [documentNumber, setDocumentNumber] = useState('');
  const [holderNameZh, setHolderNameZh] = useState(defaultHolderZh);
  const [holderNameEn, setHolderNameEn] = useState(defaultHolderEn);
  const [issueDate, setIssueDate] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [issuePlace, setIssuePlace] = useState('');
  const [isPrimary, setIsPrimary] = useState(true);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [prevSyncKey, setPrevSyncKey] = useState<{
    isOpen: boolean;
    editing: PassportRecord | null;
    defaultHolderZh: string;
    defaultHolderEn: string;
  } | null>(null);

  if (
    !prevSyncKey ||
    prevSyncKey.isOpen !== isOpen ||
    prevSyncKey.editing !== editing ||
    prevSyncKey.defaultHolderZh !== defaultHolderZh ||
    prevSyncKey.defaultHolderEn !== defaultHolderEn
  ) {
    setPrevSyncKey({ isOpen, editing, defaultHolderZh, defaultHolderEn });
    if (isOpen) {
      setError(null);
      if (editing) {
        setDocumentType(editing.documentType);
        setIssuingCountry(editing.issuingCountry);
        setIssuingCountryCode(editing.issuingCountryCode);
        setDocumentNumber('');
        setHolderNameZh(editing.holderNameZh);
        setHolderNameEn(editing.holderNameEn ?? '');
        setIssueDate(editing.issueDate);
        setExpiryDate(editing.expiryDate);
        setIssuePlace(editing.issuePlace ?? '');
        setIsPrimary(editing.isPrimary);
        setNotes(editing.notes ?? '');
      } else {
        const today = new Date();
        const tenYearsLater = new Date(today);
        tenYearsLater.setFullYear(today.getFullYear() + 10);
        setDocumentType('ordinary_passport');
        setIssuingCountry('中国');
        setIssuingCountryCode('CN');
        setDocumentNumber('');
        setHolderNameZh(defaultHolderZh);
        setHolderNameEn(defaultHolderEn.toUpperCase());
        setIssueDate(getLocalIsoDate(today));
        setExpiryDate(getLocalIsoDate(tenYearsLater));
        setIssuePlace('湖南');
        setIsPrimary(true);
        setNotes('');
      }
    }
  }

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedNumber = documentNumber.trim();
    if ((!editing && !trimmedNumber) || !holderNameZh.trim() || !issueDate || !expiryDate) {
      setError(
        editing
          ? '请完整填写持证人姓名、签发日期与有效期至。'
          : '请完整填写证件号码、持证人姓名、签发日期与有效期至。'
      );
      return;
    }
    if (expiryDate < issueDate) {
      setError('有效期至不能早于签发日期。');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave({
        id: editing?.id ?? null,
        documentType,
        issuingCountry: issuingCountry.trim() || '中国',
        issuingCountryCode: issuingCountryCode.trim().toUpperCase() || 'CN',
        documentNumber: trimmedNumber ? trimmedNumber.toUpperCase() : null,
        holderNameZh: holderNameZh.trim(),
        holderNameEn: holderNameEn.trim().toUpperCase() || null,
        issueDate,
        expiryDate,
        issuePlace: issuePlace.trim() || null,
        isPrimary,
        notes: notes.trim() || null,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppleModal
      data-testid="passport-editor-modal"
      label="护照与通行证"
      onClose={onClose}
      dismissible={!saving}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="apple-vibrancy-popover apple-modal-card-in w-full max-w-lg rounded-[20px] p-5 space-y-4 max-h-[90vh] overflow-y-auto"
      >
        <TravelModalHeader className="flex items-center justify-between border-b border-border/60 pb-3" onClose={onClose} disabled={saving}>
          <div className="flex items-center gap-2">
            <BookMarked className="w-4 h-4 text-rose-700 dark:text-rose-400" />
            <h3 className="text-[15px] font-semibold text-foreground">
              {editing ? '编辑护照 / 证件信息' : '添加护照 / 出入境证件'}
            </h3>
          </div>
        </TravelModalHeader>

        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">证件类型</label>
              <select
                data-testid="passport-doc-type-select"
                value={documentType}
                onChange={(e) => setDocumentType(e.target.value as PassportDocumentType)}
                className="w-full h-8 px-2.5 rounded-[10px] border border-border bg-background text-foreground"
              >
                {(Object.keys(PASSPORT_DOC_TYPE_LABELS) as PassportDocumentType[]).map((k) => (
                  <option key={k} value={k}>
                    {PASSPORT_DOC_TYPE_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">
                证件号码 {!editing && <span className="text-destructive">*</span>}
              </label>
              <input
                type="text"
                data-testid="passport-number-input"
                value={documentNumber}
                onChange={(e) => setDocumentNumber(e.target.value)}
                placeholder={
                  editing
                    ? editing.needsRecovery
                      ? '原密文已损坏，请重新输入证件号码以恢复'
                      : `已加密保存（${editing.documentNumberMasked}），留空不变`
                    : '例如：EJ1234567'
                }
                className="w-full h-8 px-2.5 rounded-[10px] border border-border bg-background text-foreground font-mono uppercase"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">
                持证人姓名 <span className="text-destructive">*</span>
              </label>
              <input
                type="text"
                data-testid="passport-holder-zh-input"
                value={holderNameZh}
                onChange={(e) => setHolderNameZh(e.target.value)}
                className="w-full h-8 px-2.5 rounded-[10px] border border-border bg-background text-foreground"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">英文拼音名</label>
              <input
                type="text"
                data-testid="passport-holder-en-input"
                value={holderNameEn}
                onChange={(e) => setHolderNameEn(e.target.value)}
                placeholder="例如：DEMO USER"
                className="w-full h-8 px-2.5 rounded-[10px] border border-border bg-background text-foreground font-mono uppercase"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">签发国家/地区</label>
              <input
                type="text"
                value={issuingCountry}
                onChange={(e) => setIssuingCountry(e.target.value)}
                className="w-full h-8 px-2.5 rounded-[10px] border border-border bg-background text-foreground"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">ISO 码</label>
              <input
                type="text"
                maxLength={3}
                value={issuingCountryCode}
                onChange={(e) => setIssuingCountryCode(e.target.value.toUpperCase())}
                className="w-full h-8 px-2.5 rounded-[10px] border border-border bg-background text-foreground font-mono uppercase"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">签发地</label>
              <input
                type="text"
                data-testid="passport-issue-place-input"
                value={issuePlace}
                onChange={(e) => setIssuePlace(e.target.value)}
                placeholder="如 湖南 / 深圳"
                className="w-full h-8 px-2.5 rounded-[10px] border border-border bg-background text-foreground"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">
                签发日期 <span className="text-destructive">*</span>
              </label>
              <input
                type="date"
                data-testid="passport-issue-date-input"
                value={issueDate}
                onChange={(e) => setIssueDate(e.target.value)}
                className="w-full h-8 px-2.5 rounded-[10px] border border-border bg-background text-foreground font-mono"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">
                有效期至 <span className="text-destructive">*</span>
              </label>
              <input
                type="date"
                data-testid="passport-expiry-date-input"
                value={expiryDate}
                onChange={(e) => setExpiryDate(e.target.value)}
                className="w-full h-8 px-2.5 rounded-[10px] border border-border bg-background text-foreground font-mono"
              />
            </div>
          </div>

          <div>
            <label className="block text-muted-foreground mb-1 font-medium">备注</label>
            <input
              type="text"
              data-testid="passport-notes-input"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="例如：电子芯片护照、剩余空白签证页约 38 页"
              className="w-full h-8 px-2.5 rounded-[10px] border border-border bg-background text-foreground"
            />
          </div>

          <label className="flex items-center gap-2 pt-1 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={isPrimary}
              onChange={(e) => setIsPrimary(e.target.checked)}
              className="rounded border-border"
            />
            <span className="text-foreground font-medium">设为当前主力证件</span>
          </label>

          <p className="text-[11px] text-emerald-800 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-[10px] px-3 py-2 flex items-start gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>
              系统级保护：证件号码经 Windows DPAPI 结合当前账号熵加密后落盘，SQLite 文件与列表接口零明文留存，仅在主动显隐或复制时按需解密。
            </span>
          </p>

          {error && (
            <div className="p-2.5 rounded-[10px] bg-destructive/10 border border-destructive/25 text-destructive text-[11.5px]">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/60">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="apple-pressable h-8 px-3.5 rounded-[10px] border border-border text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="submit"
            data-testid="passport-save-btn"
            disabled={saving}
            className="apple-pressable h-8 px-4 rounded-[10px] bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-50"
          >
            {saving ? '加密保存中…' : editing ? '保存修改' : '加密保存证件'}
          </button>
        </div>
      </form>
    </AppleModal>
  );
};

interface VisaEditorModalProps {
  isOpen: boolean;
  editing: VisaRecord | null;
  passports: PassportRecord[];
  onClose: () => void;
  onSave: (input: SaveVisaInput) => Promise<void>;
}

/**
 * 签证 / 签注新建与编辑弹窗（DPAPI 加密签证号 + 自动关联护照并联动全球地图有效签证层）
 */
export const VisaEditorModal: React.FC<VisaEditorModalProps> = ({
  isOpen,
  editing,
  passports,
  onClose,
  onSave,
}) => {
  const [passportId, setPassportId] = useState<string>('');
  const [countryName, setCountryName] = useState('日本');
  const [countryIsoCode, setCountryIsoCode] = useState('JP');
  const [visaCategory, setVisaCategory] = useState<VisaCategory>('tourist');
  const [entryType, setEntryType] = useState<VisaEntryType>('multiple');
  const [visaNumber, setVisaNumber] = useState('');
  const [clearVisaNumber, setClearVisaNumber] = useState(false);
  const [issueDate, setIssueDate] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [maxStayDays, setMaxStayDays] = useState<string>('30');
  const [status, setStatus] = useState<VisaRecordStatus>('active');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [prevVisaSyncKey, setPrevVisaSyncKey] = useState<{
    isOpen: boolean;
    editing: VisaRecord | null;
    passports: PassportRecord[];
  } | null>(null);

  if (
    !prevVisaSyncKey ||
    prevVisaSyncKey.isOpen !== isOpen ||
    prevVisaSyncKey.editing !== editing ||
    prevVisaSyncKey.passports !== passports
  ) {
    setPrevVisaSyncKey({ isOpen, editing, passports });
    if (isOpen) {
      setError(null);
      setClearVisaNumber(false);
      if (editing) {
        setPassportId(editing.passportId ?? '');
        setCountryName(editing.countryName);
        setCountryIsoCode(editing.countryIsoCode);
        setVisaCategory(editing.visaCategory);
        setEntryType(editing.entryType);
        setVisaNumber('');
        setIssueDate(editing.issueDate);
        setExpiryDate(editing.expiryDate);
        setMaxStayDays(editing.maxStayDays ? String(editing.maxStayDays) : '');
        setStatus(editing.status);
        setNotes(editing.notes ?? '');
      } else {
        const primary = passports.find((p) => p.isPrimary) ?? passports[0];
        const today = new Date();
        const threeYears = new Date(today);
        threeYears.setFullYear(today.getFullYear() + 3);
        setPassportId(primary?.id ?? '');
        setCountryName('日本');
        setCountryIsoCode('JP');
        setVisaCategory('tourist');
        setEntryType('multiple');
        setVisaNumber('');
        setIssueDate(getLocalIsoDate(today));
        setExpiryDate(getLocalIsoDate(threeYears));
        setMaxStayDays('30');
        setStatus('active');
        setNotes('');
      }
    }
  }

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!countryName.trim() || countryIsoCode.trim().length < 2 || !issueDate || !expiryDate) {
      setError('请完整填写目标国家、两位 ISO 代码、生效日期与有效期至。');
      return;
    }
    if (expiryDate < issueDate) {
      setError('有效期至不能早于生效日期。');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const stayNum = Number(maxStayDays);
      await onSave({
        id: editing?.id ?? null,
        passportId: passportId || null,
        countryName: countryName.trim(),
        countryIsoCode: countryIsoCode.trim().toUpperCase(),
        visaCategory,
        entryType,
        visaNumber: clearVisaNumber ? null : visaNumber.trim().toUpperCase() || null,
        clearVisaNumber,
        issueDate,
        expiryDate,
        maxStayDays: Number.isFinite(stayNum) && stayNum > 0 ? Math.round(stayNum) : null,
        status,
        notes: notes.trim() || null,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppleModal
      data-testid="visa-editor-modal"
      label="编辑签证"
      onClose={onClose}
      dismissible={!saving}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="apple-vibrancy-popover apple-modal-card-in w-full max-w-lg rounded-[20px] p-5 space-y-4 max-h-[90vh] overflow-y-auto"
      >
        <TravelModalHeader className="flex items-center justify-between border-b border-border/60 pb-3" onClose={onClose} disabled={saving}>
          <div className="flex items-center gap-2">
            <Stamp className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            <h3 className="text-[15px] font-semibold text-foreground">
              {editing ? '编辑签证 / 签注记录' : '添加签证 / 签注记录'}
            </h3>
          </div>
        </TravelModalHeader>

        <div className="space-y-3 text-xs">
          <div>
            <span className="block text-muted-foreground mb-1.5 font-medium">常用签证与签注目的地快选</span>
            <div className="flex flex-wrap gap-1.5">
              {POPULAR_VISA_DESTINATIONS.map((dest) => (
                <button
                  key={dest.isoCode}
                  type="button"
                  onClick={() => {
                    setCountryName(dest.nameZh);
                    setCountryIsoCode(dest.isoCode);
                  }}
                  className={`px-2 py-0.5 rounded-full text-[11px] border transition ${
                    countryIsoCode === dest.isoCode
                      ? 'bg-amber-500/15 border-amber-500/50 text-amber-700 dark:text-amber-300 font-medium'
                      : 'bg-surface-subtle/70 border-border text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {dest.nameZh}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="block text-muted-foreground mb-1 font-medium">
                签证国家/地区 <span className="text-destructive">*</span>
              </label>
              <input
                type="text"
                data-testid="visa-country-name-input"
                value={countryName}
                onChange={(e) => setCountryName(e.target.value)}
                placeholder="例如：日本、新加坡、中国香港"
                className="w-full h-8 px-2.5 rounded-[10px] border border-border bg-background text-foreground"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">
                ISO 代码 <span className="text-destructive">*</span>
              </label>
              <input
                type="text"
                data-testid="visa-country-iso-input"
                maxLength={2}
                value={countryIsoCode}
                onChange={(e) => setCountryIsoCode(e.target.value.toUpperCase())}
                placeholder="JP"
                className="w-full h-8 px-2.5 rounded-[10px] border border-border bg-background text-foreground font-mono uppercase"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">签证类型</label>
              <select
                value={visaCategory}
                onChange={(e) => setVisaCategory(e.target.value as VisaCategory)}
                className="w-full h-8 px-2 rounded-[10px] border border-border bg-background text-foreground"
              >
                {(Object.keys(VISA_CATEGORY_LABELS) as VisaCategory[]).map((k) => (
                  <option key={k} value={k}>
                    {VISA_CATEGORY_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">入境次数</label>
              <select
                value={entryType}
                onChange={(e) => setEntryType(e.target.value as VisaEntryType)}
                className="w-full h-8 px-2 rounded-[10px] border border-border bg-background text-foreground"
              >
                {(Object.keys(VISA_ENTRY_TYPE_LABELS) as VisaEntryType[]).map((k) => (
                  <option key={k} value={k}>
                    {VISA_ENTRY_TYPE_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">单次停留（天）</label>
              <input
                type="number"
                min={1}
                max={3650}
                value={maxStayDays}
                onChange={(e) => setMaxStayDays(e.target.value)}
                placeholder="30"
                className="w-full h-8 px-2.5 rounded-[10px] border border-border bg-background text-foreground font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">签证编号（选填）</label>
              <input
                type="text"
                data-testid="visa-number-input"
                disabled={clearVisaNumber}
                value={visaNumber}
                onChange={(e) => setVisaNumber(e.target.value)}
                placeholder={
                  editing?.hasVisaNumber
                    ? editing.needsRecovery
                      ? '原签证密文损坏，请重填签证号或勾选清空'
                      : `已加密（${editing.visaNumberMasked}），留空不变`
                    : 'DPAPI 加密保存，默认脱敏'
                }
                className="w-full h-8 px-2.5 rounded-[10px] border border-border bg-background text-foreground font-mono uppercase disabled:opacity-50"
              />
              {editing?.hasVisaNumber && (
                <label className="flex items-center gap-1.5 mt-1 text-[11px] text-muted-foreground cursor-pointer">
                  <input
                    type="checkbox"
                    checked={clearVisaNumber}
                    onChange={(e) => setClearVisaNumber(e.target.checked)}
                    className="rounded border-border"
                  />
                  <span>清空已保存的签证号</span>
                </label>
              )}
            </div>
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">关联护照</label>
              <select
                value={passportId}
                onChange={(e) => setPassportId(e.target.value)}
                className="w-full h-8 px-2 rounded-[10px] border border-border bg-background text-foreground"
              >
                <option value="">不关联 / 电子签独立存档</option>
                {passports.map((p) => (
                  <option key={p.id} value={p.id}>
                    {PASSPORT_DOC_TYPE_LABELS[p.documentType]}（{p.issuingCountry} · {p.documentNumberMasked}）
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">
                生效日期 <span className="text-destructive">*</span>
              </label>
              <input
                type="date"
                data-testid="visa-issue-date-input"
                value={issueDate}
                onChange={(e) => setIssueDate(e.target.value)}
                className="w-full h-8 px-2 rounded-[10px] border border-border bg-background text-foreground font-mono text-[11px]"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">
                有效期至 <span className="text-destructive">*</span>
              </label>
              <input
                type="date"
                data-testid="visa-expiry-date-input"
                value={expiryDate}
                onChange={(e) => setExpiryDate(e.target.value)}
                className="w-full h-8 px-2 rounded-[10px] border border-border bg-background text-foreground font-mono text-[11px]"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">办理状态</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as VisaRecordStatus)}
                className="w-full h-8 px-2 rounded-[10px] border border-border bg-background text-foreground"
              >
                <option value="active">已出签（按生效日自动判定）</option>
                <option value="pending">办理审核中</option>
                <option value="expired">已过期</option>
                <option value="cancelled">已注销</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-muted-foreground mb-1 font-medium">备注</label>
            <input
              type="text"
              data-testid="visa-notes-input"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="例如：三年多次往返，首行不限目的地"
              className="w-full h-8 px-2.5 rounded-[10px] border border-border bg-background text-foreground"
            />
          </div>

          {error && (
            <div className="p-2.5 rounded-[10px] bg-destructive/10 border border-destructive/25 text-destructive text-[11.5px]">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/60">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="apple-pressable h-8 px-3.5 rounded-[10px] border border-border text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="submit"
            data-testid="visa-save-btn"
            disabled={saving}
            className="apple-pressable h-8 px-4 rounded-[10px] bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-50"
          >
            {saving ? '加密保存中…' : editing ? '保存修改' : '加密保存签证'}
          </button>
        </div>
      </form>
    </AppleModal>
  );
};
