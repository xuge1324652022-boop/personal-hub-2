import { useShallow } from 'zustand/react/shallow';
/** 编辑学期起止时间、周数和作息节次配置。 */

import React, { useRef, useState } from 'react';
import { AlertCircle, Calendar, Info, RefreshCw, Save, Send, X } from 'lucide-react';
import { useScheduleStore } from '../scheduleStore';
import {
  isValidSemesterStartDate,
  TIMEZONE_OPTIONS,
  validateSemesterFields,
} from '../types';

export interface SemesterSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialValidate?: boolean;
}

export const SemesterSettingsModal: React.FC<SemesterSettingsModalProps> = ({
  isOpen,
  onClose,
  initialValidate = false,
}) => {
  const {
    semester,
    draftCourses,
    activeUserId,
    isSyncing,
    updateSemesterConfig,
    submitDraftsToCloud,
    syncSemesterToCloud,
  } = useScheduleStore(useShallow(state => ({
    semester: state.semester,
    draftCourses: state.draftCourses,
    activeUserId: state.activeUserId,
    isSyncing: state.isSyncing,
    updateSemesterConfig: state.updateSemesterConfig,
    submitDraftsToCloud: state.submitDraftsToCloud,
    syncSemesterToCloud: state.syncSemesterToCloud,
  })));

  const [semesterName, setSemesterName] = useState(semester.name);
  const [firstWeekDate, setFirstWeekDate] = useState(semester.startDate);
  const [timezone, setTimezone] = useState(semester.timezone);
  const [totalWeeks, setTotalWeeks] = useState<number>(semester.totalWeeks || 20);
  const [fieldErrors, setFieldErrors] = useState<{
    name?: string;
    startDate?: string;
    totalWeeks?: string;
  }>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const dateInputRef = useRef<HTMLInputElement>(null);
  const resetKey = `${isOpen ? 1 : 0}|${initialValidate ? 1 : 0}`;
  const [prevResetKey, setPrevResetKey] = useState<string | null>(null);

  if (prevResetKey !== resetKey) {
    setPrevResetKey(resetKey);
    if (isOpen) {
      const current = useScheduleStore.getState().semester;
      setSemesterName(current.name || '');
      setFirstWeekDate(current.startDate || '');
      setTimezone(current.timezone || 'Asia/Shanghai');
      setTotalWeeks(current.totalWeeks || 20);
      setSubmitError(null);

      if (initialValidate || !isValidSemesterStartDate(current.startDate)) {
        const check = validateSemesterFields({
          name: current.name,
          startDate: current.startDate,
          totalWeeks: current.totalWeeks || 20,
        });
        setFieldErrors(check.errors);
      } else {
        setFieldErrors({});
      }
    }
  }

  if (!isOpen) return null;

  const liveCheck = validateSemesterFields({
    name: semesterName,
    startDate: firstWeekDate,
    totalWeeks,
  });

  const handleDateChange = (nextDate: string) => {
    setFirstWeekDate(nextDate);
    setSubmitError(null);
    const check = validateSemesterFields({
      name: semesterName,
      startDate: nextDate,
      totalWeeks,
    });
    setFieldErrors((prev) => ({
      ...prev,
      startDate: check.errors.startDate,
    }));
  };

  const handleNameChange = (nextName: string) => {
    setSemesterName(nextName);
    setSubmitError(null);
    const check = validateSemesterFields({
      name: nextName,
      startDate: firstWeekDate,
      totalWeeks,
    });
    setFieldErrors((prev) => ({
      ...prev,
      name: check.errors.name,
    }));
  };

  const handleTotalWeeksChange = (rawVal: string) => {
    const parsed = Number(rawVal);
    const nextWeeks = Number.isNaN(parsed) ? 0 : parsed;
    setTotalWeeks(nextWeeks);
    setSubmitError(null);
    const check = validateSemesterFields({
      name: semesterName,
      startDate: firstWeekDate,
      totalWeeks: nextWeeks,
    });
    setFieldErrors((prev) => ({
      ...prev,
      totalWeeks: check.errors.totalWeeks,
    }));
  };

  const validateAndPersistLocally = (): boolean => {
    const check = validateSemesterFields({
      name: semesterName,
      startDate: firstWeekDate,
      totalWeeks,
    });
    if (!check.valid) {
      setFieldErrors(check.errors);
      if (check.errors.startDate) {
        dateInputRef.current?.focus();
      }
      return false;
    }

    try {
      updateSemesterConfig({
        name: check.normalizedName,
        startDate: check.normalizedStartDate,
        timezone,
        totalWeeks,
      });
      setFieldErrors({});
      return true;
    } catch (err: any) {
      setSubmitError(err?.message || '保存学期配置失败');
      return false;
    }
  };

  const handleSaveOnly = async () => {
    setSubmitError(null);
    if (!validateAndPersistLocally()) return;

    if (draftCourses.length === 0 && activeUserId) {
      setIsSubmitting(true);
      try {
        await syncSemesterToCloud();
      } finally {
        setIsSubmitting(false);
      }
    }
    onClose();
  };

  const handleSaveAndSubmitDrafts = async () => {
    setSubmitError(null);
    if (!validateAndPersistLocally()) return;

    setIsSubmitting(true);
    try {
      const ok = await submitDraftsToCloud();
      if (ok) {
        onClose();
      } else {
        const err = useScheduleStore.getState().lastSyncError;
        setSubmitError(err || '草稿提交云端未全部完成，学期设置已保存，原有草稿已保留');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const busy = isSubmitting || isSyncing;

  return (
    <div
      data-testid="semester-settings-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[2px] p-4"
    >
      <div className="bg-card border border-border rounded-xl shadow-lg w-full max-w-lg overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-border bg-background">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-surface-subtle border border-border text-primary">
              <Calendar className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-foreground">编辑学期设置</h3>
              <p className="text-[11px] text-muted-foreground">
                配置学期名称、第一周周一日期与时区，无需重新导入课程
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition disabled:opacity-50 disabled:cursor-not-allowed"
            title="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {draftCourses.length > 0 && (
            <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
              <Info className="w-4 h-4 flex-shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
              <span>
                当前有 <strong>{draftCourses.length}</strong>{' '}
                条未提交草稿。填入实际的第一周周一并保存后，可直接提交原有草稿至云端，不会重复导入。
              </span>
            </div>
          )}

          <div>
            <label
              htmlFor="semester-settings-name"
              className="text-xs font-medium text-foreground block mb-1"
            >
              学期名称
            </label>
            <input
              id="semester-settings-name"
              data-testid="semester-settings-name-input"
              type="text"
              value={semesterName}
              onChange={(e) => handleNameChange(e.target.value)}
              placeholder="例如：2026-2027学年第一学期"
              className={`w-full px-3 py-2 text-xs rounded-lg border bg-background outline-none focus:ring-1 ${
                fieldErrors.name
                  ? 'border-destructive focus:ring-destructive'
                  : 'border-border focus:ring-primary'
              }`}
            />
            {fieldErrors.name && (
              <p
                data-testid="semester-settings-name-error"
                className="mt-1 text-[11px] text-destructive flex items-center gap-1"
              >
                <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                <span>{fieldErrors.name}</span>
              </p>
            )}
          </div>

          <div data-testid="semester-settings-date-field">
            <label
              htmlFor="semester-settings-start-date"
              className="text-xs font-medium text-foreground block mb-1"
            >
              第一周周一公历日期 (单双周与日历基准)
            </label>
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <input
                ref={dateInputRef}
                id="semester-settings-start-date"
                data-testid="semester-settings-start-date-input"
                type="date"
                value={firstWeekDate}
                onChange={(e) => handleDateChange(e.target.value)}
                className={`w-full sm:w-48 px-3 py-2 text-xs rounded-lg border bg-background outline-none font-mono focus:ring-1 ${
                  fieldErrors.startDate
                    ? 'border-destructive focus:ring-destructive'
                    : 'border-border focus:ring-primary'
                }`}
              />
              {fieldErrors.startDate ? (
                <span
                  data-testid="semester-settings-date-error"
                  className="text-[11px] text-destructive font-medium flex items-center gap-1"
                >
                  <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                  <span>{fieldErrors.startDate}</span>
                </span>
              ) : (
                liveCheck.weekdayWarning && (
                  <span
                    data-testid="semester-settings-weekday-hint"
                    className="text-[11px] text-amber-600 dark:text-amber-400"
                  >
                    {liveCheck.weekdayWarning}
                  </span>
                )
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="semester-settings-timezone"
                className="text-xs font-medium text-foreground block mb-1"
              >
                校区时区
              </label>
              <select
                id="semester-settings-timezone"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-lg border border-border bg-background outline-none focus:ring-1 focus:ring-primary"
              >
                {TIMEZONE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="semester-settings-total-weeks"
                className="text-xs font-medium text-foreground block mb-1"
              >
                学期总周数
              </label>
              <input
                id="semester-settings-total-weeks"
                type="number"
                min={1}
                max={30}
                value={totalWeeks}
                onChange={(e) => handleTotalWeeksChange(e.target.value)}
                className={`w-full px-3 py-2 text-xs rounded-lg border bg-background outline-none font-mono focus:ring-1 ${
                  fieldErrors.totalWeeks
                    ? 'border-destructive focus:ring-destructive'
                    : 'border-border focus:ring-primary'
                }`}
              />
              {fieldErrors.totalWeeks && (
                <p className="mt-1 text-[11px] text-destructive">{fieldErrors.totalWeeks}</p>
              )}
            </div>
          </div>

          {submitError && (
            <div
              data-testid="semester-settings-submit-error"
              className="p-3 rounded-lg bg-destructive/10 border border-destructive/20 text-destructive text-xs flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
              <span>{submitError}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-border bg-surface-subtle flex flex-wrap items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="px-3 py-1.5 rounded-lg border border-border bg-background text-foreground text-xs hover:bg-accent transition disabled:opacity-50 disabled:cursor-not-allowed"
          >
            取消
          </button>

          {draftCourses.length > 0 ? (
            <>
              <button
                type="button"
                data-testid="save-semester-only-btn"
                onClick={handleSaveOnly}
                disabled={busy}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-background text-foreground text-xs font-medium hover:bg-accent transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Save className="w-3.5 h-3.5" />
                <span>仅保存设置</span>
              </button>
              <button
                type="button"
                data-testid="save-and-submit-drafts-btn"
                onClick={handleSaveAndSubmitDrafts}
                disabled={busy}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition disabled:bg-muted disabled:text-muted-foreground disabled:border disabled:border-border disabled:cursor-not-allowed"
              >
                {busy ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>保存并提交草稿 ({draftCourses.length})</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              data-testid="save-semester-settings-btn"
              onClick={handleSaveOnly}
              disabled={busy}
              className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition disabled:bg-muted disabled:text-muted-foreground disabled:border disabled:border-border disabled:cursor-not-allowed"
            >
              {busy ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              <span>保存学期设置</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
