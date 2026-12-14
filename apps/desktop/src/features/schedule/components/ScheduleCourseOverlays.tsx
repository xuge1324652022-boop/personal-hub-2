/** 处理课表课程详情、编辑浮层和周次标签。 */

import { AppleModal } from '@/design-system/AppleModal';
import React from 'react';
import { Plus, RefreshCw, Trash2, X } from 'lucide-react';
import type { Course } from '../types';

export interface ScheduleContextMenuState {
  isOpen: boolean;
  x: number;
  y: number;
  dayOfWeek: number;
  course: Course | null;
}

interface ScheduleCourseOverlaysProps {
  currentWeek: number;
  daysWithDates: Array<{ dayOfWeek: number; dateStr: string }>;
  // 编辑时间
  editingCourse: Course | null;
  editStartTime: string;
  editEndTime: string;
  editScope: 'single' | 'all';
  editError: string;
  onChangeEditStartTime: (v: string) => void;
  onChangeEditEndTime: (v: string) => void;
  onChangeEditScope: (v: 'single' | 'all') => void;
  onCloseEdit: () => void;
  onSaveEdit: () => void;
  // 查看详情
  viewingCourseDetail: Course | null;
  onCloseDetail: () => void;
  // 右键菜单
  contextMenu: ScheduleContextMenuState;
  contextMenuRef: React.RefObject<HTMLDivElement>;
  onContextAdd: () => void;
  onContextDelete: () => void;
  // 新增课程
  isAddModalOpen: boolean;
  addDayOfWeek: number;
  addCourseName: string;
  addStartTime: string;
  addEndTime: string;
  addClassroom: string;
  addTeacher: string;
  addError: string;
  onChangeAddName: (v: string) => void;
  onChangeAddStart: (v: string) => void;
  onChangeAddEnd: (v: string) => void;
  onChangeAddClassroom: (v: string) => void;
  onChangeAddTeacher: (v: string) => void;
  onCloseAdd: () => void;
  onSaveAdd: () => void;
  // 删除单节
  deletingCourseInfo: { course: Course; dayOfWeek: number } | null;
  isDeletingWeek: boolean;
  deleteWeekError: string;
  onCloseDeleteWeek: () => void;
  onConfirmDeleteWeek: () => void;
}

export const ScheduleCourseOverlays: React.FC<ScheduleCourseOverlaysProps> = ({
  currentWeek,
  daysWithDates,
  editingCourse,
  editStartTime,
  editEndTime,
  editScope,
  editError,
  onChangeEditStartTime,
  onChangeEditEndTime,
  onChangeEditScope,
  onCloseEdit,
  onSaveEdit,
  viewingCourseDetail,
  onCloseDetail,
  contextMenu,
  contextMenuRef,
  onContextAdd,
  onContextDelete,
  isAddModalOpen,
  addDayOfWeek,
  addCourseName,
  addStartTime,
  addEndTime,
  addClassroom,
  addTeacher,
  addError,
  onChangeAddName,
  onChangeAddStart,
  onChangeAddEnd,
  onChangeAddClassroom,
  onChangeAddTeacher,
  onCloseAdd,
  onSaveAdd,
  deletingCourseInfo,
  isDeletingWeek,
  deleteWeekError,
  onCloseDeleteWeek,
  onConfirmDeleteWeek,
}) => {
  return (
    <>
      {editingCourse && (
        <AppleModal
          data-testid="schedule-course-edit-modal"
          label="修改课程时间"
          onClose={onCloseEdit}
          backdropClassName="bg-black/35" dismissOnBackdrop={false}
        >
          <div className="apple-vibrancy-popover apple-modal-card-in w-full max-w-sm rounded-[20px] p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-border/60 pb-3">
              <h3 className="text-[15px] font-semibold text-foreground">修改课程时间</h3>
              <button
                type="button"
                data-testid="schedule-edit-cancel-btn"
                onClick={onCloseEdit}
                className="p-1 rounded-full text-muted-foreground hover:text-foreground"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <span className="text-muted-foreground block mb-1">课程名称</span>
                <p className="font-semibold text-foreground text-sm">{editingCourse.name}</p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-muted-foreground block font-medium">开始时间</label>
                  <input
                    type="time"
                    data-testid="schedule-edit-start-time"
                    value={editStartTime}
                    onChange={(e) => onChangeEditStartTime(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-[10px] border border-border bg-background text-xs font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-muted-foreground block font-medium">结束时间</label>
                  <input
                    type="time"
                    data-testid="schedule-edit-end-time"
                    value={editEndTime}
                    onChange={(e) => onChangeEditEndTime(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-[10px] border border-border bg-background text-xs font-mono"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-muted-foreground block font-medium">调课范围</label>
                <div className="flex flex-col gap-2 pt-1">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer text-xs">
                    <input
                      type="radio"
                      name="editScope"
                      data-testid="schedule-edit-scope-single"
                      checked={editScope === 'single'}
                      onChange={() => onChangeEditScope('single')}
                      className="text-primary focus:ring-0"
                    />
                    <span>仅当前周（第 {currentWeek} 周单节调课）</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer text-xs">
                    <input
                      type="radio"
                      name="editScope"
                      data-testid="schedule-edit-scope-all"
                      checked={editScope === 'all'}
                      onChange={() => onChangeEditScope('all')}
                      className="text-primary focus:ring-0"
                    />
                    <span>所有周次（共 {editingCourse.weeks.length} 周）</span>
                  </label>
                </div>
              </div>

              {editError && (
                <p className="text-[11px] text-red-600 dark:text-red-400 font-medium">{editError}</p>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/60">
                <button
                  type="button"
                  data-testid="schedule-edit-cancel-btn"
                  onClick={onCloseEdit}
                  className="apple-pressable px-3.5 py-1.5 rounded-[10px] border border-border text-xs text-muted-foreground hover:text-foreground"
                >
                  取消
                </button>
                <button
                  type="button"
                  data-testid="schedule-edit-save-btn"
                  onClick={onSaveEdit}
                  className="apple-pressable px-3.5 py-1.5 rounded-[10px] bg-primary text-primary-foreground text-xs font-semibold shadow-sm transition"
                >
                  保存修改
                </button>
              </div>
            </div>
          </div>
        </AppleModal>
      )}

      {viewingCourseDetail && (
        <AppleModal
          data-testid="schedule-course-detail-modal"
          label="课程详情"
          onClose={onCloseDetail}
          backdropClassName="bg-black/35" dismissOnBackdrop={false}
        >
          <div className="apple-vibrancy-popover apple-modal-card-in rounded-[20px] max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-border/60 pb-3">
              <h3 data-testid="schedule-detail-title" className="text-[16px] font-semibold text-foreground">
                课程详情
              </h3>
              <button
                type="button"
                data-testid="schedule-detail-close-btn"
                onClick={onCloseDetail}
                className="p-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <span className="text-muted-foreground block">课程名称</span>
                <span data-testid="schedule-detail-name" className="text-sm font-semibold text-foreground">
                  {viewingCourseDetail.name}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <span className="text-muted-foreground block">上课时间</span>
                  <span data-testid="schedule-detail-time" className="font-mono text-foreground">
                    {viewingCourseDetail.startTime} - {viewingCourseDetail.endTime}
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground block">教室</span>
                  <span data-testid="schedule-detail-classroom" className="text-foreground">
                    {viewingCourseDetail.classroom || '未排教室'}
                  </span>
                </div>
              </div>
              <div>
                <span className="text-muted-foreground block">教师</span>
                <span data-testid="schedule-detail-teacher" className="text-foreground">
                  {viewingCourseDetail.teacher || '未指定教师'}
                </span>
              </div>
            </div>
            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={onCloseDetail}
                className="apple-pressable px-4 py-1.5 rounded-[10px] bg-surface-subtle border border-border text-xs font-medium text-foreground transition"
              >
                关闭
              </button>
            </div>
          </div>
        </AppleModal>
      )}

      {contextMenu.isOpen && (
        <div
          ref={contextMenuRef}
          data-testid="schedule-context-menu"
          style={{
            position: 'fixed',
            left: `${contextMenu.x}px`,
            top: `${contextMenu.y}px`,
            zIndex: 60,
          }}
          className="apple-vibrancy-popover apple-context-menu-in min-w-[140px] rounded-[12px] p-1.5 text-xs space-y-0.5"
        >
          <button
            type="button"
            data-testid="schedule-menu-add-course"
            onClick={onContextAdd}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] text-foreground hover:bg-primary hover:text-primary-foreground transition text-left group"
          >
            <Plus className="w-3.5 h-3.5 text-primary group-hover:text-primary-foreground" strokeWidth={1.85} />
            <span>新增课程</span>
          </button>

          {contextMenu.course && (
            <button
              type="button"
              data-testid="schedule-menu-delete-week"
              onClick={onContextDelete}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] text-destructive hover:bg-destructive/12 transition text-left"
            >
              <Trash2 className="w-3.5 h-3.5" strokeWidth={1.85} />
              <span>删除本节</span>
            </button>
          )}
        </div>
      )}

      {isAddModalOpen && (
        <AppleModal
          data-testid="schedule-create-course-modal"
          label="新增课程"
          onClose={onCloseAdd}
          backdropClassName="bg-black/35" dismissOnBackdrop={false}
        >
          <div className="apple-vibrancy-popover apple-modal-card-in w-full max-w-sm rounded-[20px] p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-border/60 pb-3">
              <div>
                <h3 className="text-[15px] font-semibold text-foreground">新增课程</h3>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  默认加入：第 {currentWeek} 周 ·{' '}
                  {['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'][addDayOfWeek] || '周一'}
                </p>
              </div>
              <button
                type="button"
                data-testid="schedule-create-cancel-x-btn"
                onClick={onCloseAdd}
                className="p-1.5 rounded-full text-muted-foreground hover:text-foreground"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="text-muted-foreground block mb-1 font-medium">
                  课程名称 <span className="text-destructive">*</span>
                </label>
                <input
                  type="text"
                  data-testid="schedule-create-course-name"
                  value={addCourseName}
                  onChange={(e) => onChangeAddName(e.target.value)}
                  placeholder="请输入课程名称"
                  className="w-full px-3 py-1.5 rounded-[10px] border border-border bg-background text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/35"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-muted-foreground block font-medium">
                    开始时间 <span className="text-destructive">*</span>
                  </label>
                  <input
                    type="time"
                    data-testid="schedule-create-start-time"
                    value={addStartTime}
                    onChange={(e) => onChangeAddStart(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-[10px] border border-border bg-background text-xs font-mono text-foreground"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-muted-foreground block font-medium">
                    结束时间 <span className="text-destructive">*</span>
                  </label>
                  <input
                    type="time"
                    data-testid="schedule-create-end-time"
                    value={addEndTime}
                    onChange={(e) => onChangeAddEnd(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-[10px] border border-border bg-background text-xs font-mono text-foreground"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-muted-foreground block font-medium">教室</label>
                  <input
                    type="text"
                    data-testid="schedule-create-classroom"
                    value={addClassroom}
                    onChange={(e) => onChangeAddClassroom(e.target.value)}
                    placeholder="选填，如：东一 203"
                    className="w-full px-2.5 py-1.5 rounded-[10px] border border-border bg-background text-xs text-foreground"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-muted-foreground block font-medium">教师</label>
                  <input
                    type="text"
                    data-testid="schedule-create-teacher"
                    value={addTeacher}
                    onChange={(e) => onChangeAddTeacher(e.target.value)}
                    placeholder="选填，如：王老师"
                    className="w-full px-2.5 py-1.5 rounded-[10px] border border-border bg-background text-xs text-foreground"
                  />
                </div>
              </div>

              <div className="text-[11px] text-muted-foreground bg-foreground/[0.03] p-2.5 rounded-[10px] border border-border/60">
                提示：本表单仅将课程添加至当前正在浏览的<strong>第 {currentWeek} 周</strong>。保存后存为本地草稿，可随时批量同步至云端。
              </div>

              {addError && (
                <div
                  data-testid="schedule-create-error"
                  className="p-2 rounded-[10px] bg-destructive/10 border border-destructive/20 text-destructive text-[11px] font-medium"
                >
                  {addError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/60">
                <button
                  type="button"
                  data-testid="schedule-create-cancel-btn"
                  onClick={onCloseAdd}
                  className="apple-pressable px-3.5 py-1.5 rounded-[10px] border border-border text-xs text-muted-foreground hover:text-foreground"
                >
                  取消
                </button>
                <button
                  type="button"
                  data-testid="schedule-create-save-btn"
                  onClick={onSaveAdd}
                  className="apple-pressable px-3.5 py-1.5 rounded-[10px] bg-primary text-primary-foreground text-xs font-semibold shadow-sm transition"
                >
                  保存为草稿
                </button>
              </div>
            </div>
          </div>
        </AppleModal>
      )}

      {deletingCourseInfo && (
        <AppleModal
          data-testid="schedule-delete-week-modal"
          label="确认删除本节课程"
          onClose={onCloseDeleteWeek}
          dismissible={!isDeletingWeek} backdropClassName="bg-black/35" dismissOnBackdrop={false}
        >
          <div className="apple-vibrancy-popover apple-modal-card-in w-full max-w-sm rounded-[20px] p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-border/60 pb-3">
              <h3 className="text-sm font-semibold text-destructive flex items-center gap-1.5">
                <Trash2 className="w-4 h-4" />
                <span>确认删除本节课程</span>
              </h3>
              <button
                type="button"
                data-testid="schedule-delete-week-close-btn"
                onClick={() => {
                  if (!isDeletingWeek) {
                    onCloseDeleteWeek();
                  }
                }}
                className="p-1.5 rounded-full text-muted-foreground hover:text-foreground"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <span className="text-muted-foreground block mb-0.5 font-medium">课程名称</span>
                <p
                  data-testid="schedule-delete-week-course-name"
                  className="font-semibold text-foreground text-sm"
                >
                  {deletingCourseInfo.course.name}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2 bg-foreground/[0.03] p-2.5 rounded-[12px] border border-border/60">
                <div>
                  <span className="text-muted-foreground block text-[11px]">周次</span>
                  <span
                    data-testid="schedule-delete-week-number"
                    className="font-mono font-medium text-foreground"
                  >
                    第 {currentWeek} 周
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground block text-[11px]">公历日期</span>
                  <span
                    data-testid="schedule-delete-week-date"
                    className="font-mono font-medium text-foreground"
                  >
                    {daysWithDates.find((d) => d.dayOfWeek === deletingCourseInfo.dayOfWeek)?.dateStr ||
                      '当天'}
                  </span>
                </div>
                <div className="col-span-2 pt-1 border-t border-border/50">
                  <span className="text-muted-foreground block text-[11px]">上课时间</span>
                  <span
                    data-testid="schedule-delete-week-time"
                    className="font-mono font-medium text-foreground"
                  >
                    {deletingCourseInfo.course.startTime} - {deletingCourseInfo.course.endTime}
                  </span>
                </div>
              </div>

              {deletingCourseInfo.course.weeks.length > 1 ? (
                <p className="text-[11px] text-muted-foreground">
                  注意：该课程在多个周次开课（共 {deletingCourseInfo.course.weeks.length} 周）。此操作
                  <strong>仅移除第 {currentWeek} 周这一节</strong>，其余周次（共{' '}
                  {deletingCourseInfo.course.weeks.length - 1} 周）将完整保留。
                </p>
              ) : (
                <p className="text-[11px] text-amber-600 dark:text-amber-400">
                  注意：该课程仅在当前周开课，移除后将从课表中完全删除。
                </p>
              )}

              {deleteWeekError && (
                <div
                  data-testid="schedule-delete-week-error"
                  className="p-2 rounded-[10px] bg-destructive/10 border border-destructive/20 text-destructive text-[11px] font-medium"
                >
                  {deleteWeekError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-border/60">
                <button
                  type="button"
                  data-testid="schedule-delete-week-cancel-btn"
                  disabled={isDeletingWeek}
                  onClick={onCloseDeleteWeek}
                  className="apple-pressable px-3.5 py-1.5 rounded-[10px] border border-border text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
                >
                  取消
                </button>
                <button
                  type="button"
                  data-testid="schedule-delete-week-confirm-btn"
                  disabled={isDeletingWeek}
                  onClick={onConfirmDeleteWeek}
                  className="apple-pressable px-3.5 py-1.5 rounded-[10px] bg-destructive text-destructive-foreground text-xs font-semibold transition disabled:opacity-50 flex items-center gap-1.5"
                >
                  {isDeletingWeek ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>正在删除…</span>
                    </>
                  ) : (
                    <span>确认删除本节</span>
                  )}
                </button>
              </div>
            </div>
          </div>
        </AppleModal>
      )}
    </>
  );
};
