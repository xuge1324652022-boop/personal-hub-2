import { useShallow } from 'zustand/react/shallow';
/** 收集复制课表所需的源周和目标周，呈现变更预览。 */

import { createUuidV4 } from '@/shared/uuid';
import React, { useState, useMemo } from 'react';
import { X, Copy, AlertTriangle, CheckCircle, ArrowRight } from 'lucide-react';
import { useScheduleStore } from '../scheduleStore';
import { Course } from '../types';
import { DAY_OF_WEEK_LABELS } from '../scheduleToolsService';

export interface ReplicateWeekModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultSourceWeek?: number;
  onSuccess?: (targetWeek: number) => void;
}

export const ReplicateWeekModal: React.FC<ReplicateWeekModalProps> = ({
  isOpen,
  onClose,
  defaultSourceWeek = 10,
  onSuccess,
}) => {
  const { semester, currentWeek, getVisibleCoursesForWeek, saveCoursesAsDrafts, setCurrentWeek } =
    useScheduleStore(useShallow(state => ({
    semester: state.semester,
    currentWeek: state.currentWeek,
    getVisibleCoursesForWeek: state.getVisibleCoursesForWeek,
    saveCoursesAsDrafts: state.saveCoursesAsDrafts,
    setCurrentWeek: state.setCurrentWeek,
  })));

  const totalWeeks = semester.totalWeeks || 20;
  const [sourceWeek, setSourceWeek] = useState<number>(defaultSourceWeek || currentWeek || 10);
  const [targetWeek, setTargetWeek] = useState<number>(
    defaultSourceWeek + 2 <= totalWeeks ? defaultSourceWeek + 2 : (defaultSourceWeek + 1 <= totalWeeks ? defaultSourceWeek + 1 : 1)
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // 1. 获取源周与目标周的实时课程列表
  const sourceCourses = useMemo(
    () => getVisibleCoursesForWeek(sourceWeek),
    [getVisibleCoursesForWeek, sourceWeek]
  );

  const targetExistingCourses = useMemo(
    () => getVisibleCoursesForWeek(targetWeek),
    [getVisibleCoursesForWeek, targetWeek]
  );

  // 2. 检测冲突与拟沿用课程
  const { coursesToApply, conflicts, duplicateCount } = useMemo(() => {
    const toApply: Course[] = [];
    const confList: { sc: Course; tc: Course }[] = [];
    let dupCount = 0;

    for (const sc of sourceCourses) {
      const alreadyExists = targetExistingCourses.some(
        (tc) =>
          tc.name === sc.name &&
          tc.dayOfWeek === sc.dayOfWeek &&
          tc.startTime === sc.startTime &&
          tc.endTime === sc.endTime
      );
      if (alreadyExists) {
        dupCount++;
        continue;
      }

      toApply.push(sc);

      // 冲突：同一天时段重叠
      const overlapping = targetExistingCourses.filter(
        (tc) =>
          tc.dayOfWeek === sc.dayOfWeek &&
          tc.name !== sc.name &&
          sc.startTime < tc.endTime &&
          tc.startTime < sc.endTime
      );
      for (const tc of overlapping) {
        confList.push({ sc, tc });
      }
    }

    return { coursesToApply: toApply, conflicts: confList, duplicateCount: dupCount };
  }, [sourceCourses, targetExistingCourses]);

  if (!isOpen) return null;

  const handleApply = async () => {
    if (sourceWeek === targetWeek) {
      setErrorMessage('源周次与目标周次不能相同，请选择不同的目标教学周');
      return;
    }
    if (sourceCourses.length === 0) {
      setErrorMessage(`第 ${sourceWeek} 周暂无排课记录，无法执行复制`);
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const nowIso = new Date().toISOString();
      const newTargetCourses: Course[] = [];

      for (const sc of coursesToApply) {
        const clonedId = createUuidV4();

        newTargetCourses.push({
          ...sc,
          id: clonedId,
          weeks: [targetWeek],
          weekType: 'all',
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }

      if (newTargetCourses.length > 0) {
        saveCoursesAsDrafts(newTargetCourses);
      }

      // 自动切换到目标周查看
      setCurrentWeek(targetWeek);
      onSuccess?.(targetWeek);
      onClose();
    } catch (err: any) {
      setErrorMessage(err.message || '周次沿用保存失败，请重试');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
      <div
        data-testid="replicate-week-modal"
        className="w-full max-w-lg rounded-xl border border-border bg-card shadow-xl overflow-hidden animate-in fade-in zoom-in-95 duration-150 flex flex-col max-h-[90vh]"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-5 py-4 bg-surface-subtle/50">
          <div className="flex items-center gap-2">
            <Copy className="w-4 h-4 text-primary" strokeWidth={1.75} />
            <h3 className="text-sm font-semibold text-foreground">复制周次 / 应用到指定周</h3>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1 text-muted-foreground hover:bg-surface-subtle hover:text-foreground transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-5 space-y-4 overflow-y-auto">
          {/* Week Selectors */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-medium text-foreground block mb-1.5">
                基准源周次
              </label>
              <select
                data-testid="replicate-source-week-select"
                value={sourceWeek}
                onChange={(e) => setSourceWeek(Number(e.target.value))}
                className="w-full h-9 rounded-lg border border-border bg-background px-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
              >
                {Array.from({ length: totalWeeks }, (_, i) => i + 1).map((w) => (
                  <option key={w} value={w}>
                    第 {w} 周 ({getVisibleCoursesForWeek(w).length} 节)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-xs font-medium text-foreground block mb-1.5">
                目标生效周次
              </label>
              <select
                data-testid="replicate-target-week-select"
                value={targetWeek}
                onChange={(e) => setTargetWeek(Number(e.target.value))}
                className="w-full h-9 rounded-lg border border-border bg-background px-3 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
              >
                {Array.from({ length: totalWeeks }, (_, i) => i + 1).map((w) => (
                  <option key={w} value={w}>
                    第 {w} 周 ({getVisibleCoursesForWeek(w).length} 节已有)
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Quick Flow Tag */}
          <div className="flex items-center justify-center gap-2 p-2.5 rounded-lg bg-surface-subtle text-xs text-muted-foreground">
            <span className="font-medium text-foreground">第 {sourceWeek} 周 ({sourceCourses.length} 节)</span>
            <ArrowRight className="w-3.5 h-3.5 text-primary" />
            <span className="font-semibold text-primary">第 {targetWeek} 周</span>
            <span>({targetExistingCourses.length > 0 ? `已有 ${targetExistingCourses.length} 节` : '当前为空'})</span>
          </div>

          {/* Summary / Conflicts */}
          <div className="space-y-2">
            {conflicts.length > 0 ? (
              <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300 text-xs flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">检测到 {conflicts.length} 处时间重叠冲突：</div>
                  <div className="mt-1 space-y-0.5 text-[11px]">
                    {conflicts.slice(0, 3).map((c, i) => (
                      <div key={i}>
                        拟新增《{c.sc.name}》与已有《{c.tc.name}》（{DAY_OF_WEEK_LABELS[c.tc.dayOfWeek]} {c.tc.startTime}–{c.tc.endTime}）重叠
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-800 dark:text-emerald-300 text-xs flex items-center gap-2">
                <CheckCircle className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span>目标周时段空闲，拟原样沿用 {coursesToApply.length} 节排课（无时间冲突）。</span>
              </div>
            )}

            {duplicateCount > 0 && (
              <div className="text-[11px] text-muted-foreground">
                ℹ️ 目标周已有 {duplicateCount} 门课程与源周完全一致，将自动跳过避免重复。
              </div>
            )}
          </div>

          {/* Source Courses Preview */}
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-foreground">
              源周排课明细（第 {sourceWeek} 周，共 {sourceCourses.length} 节）：
            </div>
            <div className="max-h-36 overflow-y-auto rounded-lg border border-border p-2 space-y-1 bg-background text-[11px]">
              {sourceCourses.length === 0 ? (
                <div className="text-muted-foreground py-2 text-center">暂无排课记录</div>
              ) : (
                sourceCourses.map((c, i) => (
                  <div key={c.id} className="flex items-center justify-between py-0.5">
                    <span className="font-medium text-foreground">{i + 1}. {c.name}</span>
                    <span className="text-muted-foreground">
                      {DAY_OF_WEEK_LABELS[c.dayOfWeek]} {c.startTime}–{c.endTime}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>

          {errorMessage && (
            <div className="text-xs text-red-600 dark:text-red-400 font-medium">
              {errorMessage}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3.5 bg-surface-subtle/50">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-3 rounded-lg border border-border bg-card text-xs font-medium text-muted-foreground hover:bg-surface-subtle hover:text-foreground transition"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="confirm-replicate-week-btn"
            onClick={handleApply}
            disabled={isSubmitting || sourceCourses.length === 0}
            className="h-8 px-4 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>{isSubmitting ? '正在应用...' : `确认应用到第 ${targetWeek} 周`}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
