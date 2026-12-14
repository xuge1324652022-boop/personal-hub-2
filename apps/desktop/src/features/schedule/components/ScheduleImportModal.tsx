import { useShallow } from 'zustand/react/shallow';
/** 接收课表图片或数据文件，协调识别、人工复核和本机导入。 */

import { useFileDrop } from '@/shared/useFileDrop';
import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  X,
  Upload,
  AlertCircle,
  AlertTriangle,
  CheckCircle,
  FileText,
  Calendar,
  Save,
  Image as ImageIcon,
  Sparkles,
  Plus,
  Trash2,
  Table,
  Layers,
  MapPin,
  RefreshCw,
} from 'lucide-react';
import {
  isValidSemesterStartDate,
  ParsedCourseCandidate,
  TIMEZONE_OPTIONS,
  validateSemesterFields,
  WeekType,
} from '../types';
import { parseScheduleCsv, parseWeeksRule } from '../csvParser';
import { useScheduleStore } from '../scheduleStore';
import { useAiConfigStore } from '../../assistant/aiConfigStore';
import {
  recognizeScheduleFromImage,
  evaluateAllCandidates,
  generateTwoWeeksPreview,
  createEmptyCourseCandidate,
  validateSelectedOrDroppedImageInput,
  prepareScheduleImageFile,
  type ScheduleRecognitionStage,
  type ScheduleRecognitionTimings,
} from '../scheduleRecognitionService';

interface ScheduleImportModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const ScheduleImportModal: React.FC<ScheduleImportModalProps> = ({ isOpen, onClose }) => {
  const { semester, updateSemesterConfig, importConfirmedCourses } = useScheduleStore(useShallow(({ semester, updateSemesterConfig, importConfirmedCourses }) => ({ semester, updateSemesterConfig, importConfirmedCourses })));
  const { baseUrl, model, getApiKey } = useAiConfigStore(useShallow(({ baseUrl, model, getApiKey }) => ({ baseUrl, model, getApiKey })));

  // 导入源类型: 课表图片视觉识别 vs CSV 文件导入
  const [importSource, setImportSource] = useState<'image' | 'csv'>('image');

  // 步骤控制: 1. 上传/选择文件 -> 2. 人工校对与两周预览
  const [step, setStep] = useState<'upload' | 'review'>('upload');

  // 视图 Tab 切换: 'table' (表格行内校对) vs 'two_weeks' (两周实际排课联动预览)
  const [activeTab, setActiveTab] = useState<'table' | 'two_weeks'>('table');

  // 学期配置确认
  const [semesterName, setSemesterName] = useState(semester.name);
  const [firstWeekDate, setFirstWeekDate] = useState(semester.startDate);
  const [timezone, setTimezone] = useState(semester.timezone);

  // 解析候选列表与状态
  const [candidates, setCandidates] = useState<ParsedCourseCandidate[]>([]);
  const [sourceName, setSourceName] = useState<string>('');
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);
  const [isRecognizing, setIsRecognizing] = useState(false);
  const [recognitionStage, setRecognitionStage] = useState<ScheduleRecognitionStage | null>(null);
  const [recognitionDetail, setRecognitionDetail] = useState<string>('');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [lastTimings, setLastTimings] = useState<ScheduleRecognitionTimings | null>(null);
  const { isDragOver, onDragEnter, onDragOver, onDragLeave, getDropData, resetDrag } = useFileDrop(isOpen);
  const [parseError, setParseError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [hasPendingImage, setHasPendingImage] = useState(false);
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);

  const isOpenRef = useRef(isOpen);
  const firstWeekDateInputRef = useRef<HTMLInputElement>(null);
  const recognitionSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const previewObjectUrlRef = useRef<string | null>(null);
  const recognitionStartAtRef = useRef<number>(0);
  const pendingImageRef = useRef<{
    file?: File;
    base64Data?: string;
    fileName: string;
    prepareMs?: number;
  } | null>(null);

  const revokePreviewObjectUrl = () => {
    if (previewObjectUrlRef.current) {
      try {
        URL.revokeObjectURL(previewObjectUrlRef.current);
      } catch {
        // 忽略环境差异
      }
      previewObjectUrlRef.current = null;
    }
  };

  // 弹窗开关切换时同步表单与界面状态（渲染期同步，避免 effect 级联渲染）
  if (prevIsOpen !== isOpen) {
    setPrevIsOpen(isOpen);
    if (isOpen) {
      const latestSemester = useScheduleStore.getState().semester;
      setSemesterName(latestSemester.name || '');
      setFirstWeekDate(latestSemester.startDate || '');
      setTimezone(latestSemester.timezone || 'Asia/Shanghai');
      setSaveError(null);
    } else {
      setIsRecognizing(false);
      setRecognitionStage(null);
      setRecognitionDetail('');
    }
  }

  // 识别进行时每秒刷新等待计时器
  useEffect(() => {
    if (!isRecognizing) {
      return;
    }
    recognitionStartAtRef.current = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - recognitionStartAtRef.current) / 1000)));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isRecognizing]);

  // 同步 isOpen 引用；关闭时中断在途请求，防止陈旧响应打开校对页或覆盖状态
  useEffect(() => {
    isOpenRef.current = isOpen;
    if (isOpen) {
      return;
    }
    recognitionSeqRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
  }, [isOpen]);

  useEffect(() => {
    return () => {
      recognitionSeqRef.current += 1;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      revokePreviewObjectUrl();
    };
  }, []);

  // 动态计算候选列表评估与统计信息
  const { updatedCandidates, summary } = useMemo(() => {
    return evaluateAllCandidates(candidates);
  }, [candidates]);

  const semesterValidation = useMemo(() => {
    return validateSemesterFields({
      name: semesterName,
      startDate: firstWeekDate,
      totalWeeks: semester.totalWeeks || 20,
    });
  }, [semesterName, firstWeekDate, semester.totalWeeks]);

  const isFirstWeekDateValid = isValidSemesterStartDate(firstWeekDate);

  // 动态联动计算两周实际排课展开视图
  const twoWeeksPreview = useMemo(() => {
    return generateTwoWeeksPreview(candidates, firstWeekDate);
  }, [candidates, firstWeekDate]);

  if (!isOpen) return null;

  const STAGE_LABEL_MAP: Record<ScheduleRecognitionStage, string> = {
    preparing: '准备图片',
    sending: '发送请求',
    waiting_response: '等待模型响应',
    parsing: '解析课程结构',
  };

  // 统一关闭向导处理：阻断进行中或即将返回的陈旧请求
  const handleCloseModal = () => {
    recognitionSeqRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    resetDrag();
    setIsRecognizing(false);
    setRecognitionStage(null);
    setRecognitionDetail('');
    onClose();
  };

  // 主动取消当前识别任务，保留已选截图供重试
  const handleCancelRecognition = () => {
    recognitionSeqRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsRecognizing(false);
    setRecognitionStage(null);
    setRecognitionDetail('');
    setParseError('已取消本次课表识别，已保留截图，可点击「重试识别」或重新选择文件');
  };

  // 触发课表图像真实大模型识别
  // P1 核心防线：识别失败绝不加载演示样本，停留在当前界面并展示明确错误与手动重试入口
  const triggerRecognition = async (
    imageBase64: string,
    fileName: string,
    options?: { prepareMs?: number; seq?: number }
  ) => {
    const seq = options?.seq ?? ++recognitionSeqRef.current;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    if (seq !== recognitionSeqRef.current || !isOpenRef.current) return;

    setElapsedSeconds(0);
    setIsRecognizing(true);
    setParseError(null);
    setSaveError(null);
    setLastTimings(null);
    setRecognitionStage('sending');
    setRecognitionDetail('正在校验模型配置并构建识别请求...');

    try {
      const currentApiKey = getApiKey();
      if (!currentApiKey || currentApiKey.trim() === '') {
        throw new Error('未检测到配置的 API Key，无法调用大模型进行真实课表识别。请在设置中配置 API Key，或点击下方“一键载入内置样本”体验。');
      }

      const res = await recognizeScheduleFromImage({
        imageBase64,
        apiKey: currentApiKey,
        baseUrl,
        model,
        signal: controller.signal,
        prepareMs: options?.prepareMs ?? 0,
        onStageChange: (stage, detail) => {
          if (seq !== recognitionSeqRef.current || !isOpenRef.current) return;
          setRecognitionStage(stage);
          setRecognitionDetail(detail);
        },
      });

      if (seq !== recognitionSeqRef.current || !isOpenRef.current) return;

      if (res.candidates.length === 0) {
        setParseError('未从课表截图中提取到任何有效课程，请确保图片清晰包含排课信息');
        setIsRecognizing(false);
        setRecognitionStage(null);
        return;
      }

      setCandidates(res.candidates);
      setSourceName(fileName);
      setLastTimings(res.timings || null);
      setIsRecognizing(false);
      setRecognitionStage(null);
      setStep('review');
    } catch (err: any) {
      if (seq !== recognitionSeqRef.current || !isOpenRef.current) return;
      console.error('[ScheduleImportModal] 真实课表识别失败:', err);
      const errMsg = err?.message || '未知错误';
      // P1 防线：坚决显示真实错误，绝不偷偷替换为样本数据！
      setParseError(errMsg.includes('已取消') ? errMsg : `课表识别失败: ${errMsg}`);
      setIsRecognizing(false);
      setRecognitionStage(null);
      // 停留在 upload 步骤，绝不放行至 review
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
    }
  };

  // 文件选择与 Windows 资源管理器拖拽共用同一校验、预览及识别入口
  const processImageInput = async (input: FileList | DataTransfer | null | undefined) => {
    if (isRecognizing) {
      setParseError('当前正在识别课表，请等待完成或先点击「取消识别」后再上传新图片');
      return;
    }

    const validation = validateSelectedOrDroppedImageInput(input);
    if (!validation.ok) {
      setParseError(validation.error);
      setSaveError(null);
      return;
    }

    const file = validation.file;
    const seq = ++recognitionSeqRef.current;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;

    setSourceName(file.name);
    setParseError(null);
    setSaveError(null);
    setLastTimings(null);
    pendingImageRef.current = { file, fileName: file.name };
    setHasPendingImage(true);

    // 选中/放下后立即显示本地预览
    revokePreviewObjectUrl();
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      try {
        const objUrl = URL.createObjectURL(file);
        previewObjectUrlRef.current = objUrl;
        setPreviewImageUrl(objUrl);
      } catch {
        // 回退使用准备阶段产出的 DataURL
      }
    }

    setElapsedSeconds(0);
    setIsRecognizing(true);
    setRecognitionStage('preparing');
    setRecognitionDetail(`正在读取并准备图片 (${file.name})...`);

    try {
      const prepared = await prepareScheduleImageFile(file);
      if (seq !== recognitionSeqRef.current || !isOpenRef.current) return;

      if (!previewObjectUrlRef.current) {
        setPreviewImageUrl(prepared.dataUrl);
      }

      pendingImageRef.current = {
        file,
        base64Data: prepared.dataUrl,
        fileName: file.name,
        prepareMs: prepared.prepareMs,
      };

      await triggerRecognition(prepared.dataUrl, file.name, {
        prepareMs: prepared.prepareMs,
        seq,
      });
    } catch (err: any) {
      if (seq !== recognitionSeqRef.current || !isOpenRef.current) return;
      setIsRecognizing(false);
      setRecognitionStage(null);
      setParseError(`课表识别失败: ${err?.message || '读取图片文件失败'}`);
    }
  };

  // 处理点击选择图片文件
  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    void processImageInput(files);
    e.target.value = '';
  };

  const handleDropZoneDrop = (e: React.DragEvent<HTMLDivElement>) => {
    void processImageInput(getDropData(e));
  };

  // 手动重试：保留原图片直接重新发起一次识别，绝不自动重复发送
  const handleRetryRecognition = async () => {
    const pending = pendingImageRef.current;
    if (!pending || isRecognizing) return;

    if (pending.base64Data) {
      await triggerRecognition(pending.base64Data, pending.fileName, {
        prepareMs: pending.prepareMs ?? 0,
      });
      return;
    }

    if (pending.file) {
      const seq = ++recognitionSeqRef.current;
      setElapsedSeconds(0);
      setIsRecognizing(true);
      setRecognitionStage('preparing');
      setRecognitionDetail(`正在重新准备图片 (${pending.file.name})...`);
      try {
        const prepared = await prepareScheduleImageFile(pending.file);
        if (seq !== recognitionSeqRef.current || !isOpenRef.current) return;
        pendingImageRef.current = {
          file: pending.file,
          base64Data: prepared.dataUrl,
          fileName: pending.file.name,
          prepareMs: prepared.prepareMs,
        };
        await triggerRecognition(prepared.dataUrl, pending.file.name, {
          prepareMs: prepared.prepareMs,
          seq,
        });
      } catch (err: any) {
        if (seq !== recognitionSeqRef.current || !isOpenRef.current) return;
        setIsRecognizing(false);
        setRecognitionStage(null);
        setParseError(`课表识别失败: ${err?.message || '重新读取图片失败'}`);
      }
    }
  };


  // 处理 CSV 文件上传
  const handleCsvUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setSourceName(file.name);
    setParseError(null);
    setSaveError(null);

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const text = event.target?.result as string;
        const parsed = parseScheduleCsv(text);
        if (parsed.length === 0) {
          setParseError('CSV 文件未包含有效的课程数据行，请参考标准模板');
          return;
        }
        setCandidates(parsed);
        setStep('review');
      } catch (err: any) {
        setParseError(`文件解析失败: ${err.message}`);
      }
    };
    reader.readAsText(file);
  };


  // 修改候选课程字段
  const updateCandidateField = (index: number, field: keyof ParsedCourseCandidate, value: any) => {
    const next = [...candidates];
    next[index] = { ...next[index], [field]: value };
    setCandidates(next);
  };

  // 用户在表格中修改周数输入框（失焦时解析并验证规则）
  const handleWeeksInputBlur = (index: number, rawInput: string) => {
    const item = candidates[index];
    const { weeks, weekType } = parseWeeksRule(rawInput, item.weekType);
    const next = [...candidates];
    next[index] = {
      ...item,
      weeks,
      weekType,
      rawWeeks: rawInput,
    };
    setCandidates(next);
  };

  // 添加一行空白课程候选
  const handleAddCourse = () => {
    const empty = createEmptyCourseCandidate();
    setCandidates([...candidates, empty]);
  };

  // 删除某条候选
  const removeCandidate = (index: number) => {
    setCandidates(candidates.filter((_, idx) => idx !== index));
  };

  // 人工确认并保存至本地草稿
  // P1 & P2 核心防线：
  // 1. 周次无法解析或起止时间异常的课程阻止提交；
  // 2. 本地写盘失败坚决抛错并阻止向导关闭，防止静默丢数据！
  const handleSubmitConfirm = async () => {
    setSaveError(null);

    // 0. 写入前强制校验学期名称与第一周周一日期，禁止空值或无效日期写入本地草稿
    if (!semesterValidation.valid) {
      setSaveError(
        semesterValidation.errors.startDate ||
          semesterValidation.errors.name ||
          '请先在上方补齐有效的第一周周一日期后再保存草稿！'
      );
      if (semesterValidation.errors.startDate) {
        firstWeekDateInputRef.current?.focus();
      }
      return;
    }

    // 1. 检查是否存在星期未指定、时段异常或周次无法解析的致命错误
    if (summary.hasErrors) {
      const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;
      const invalid = updatedCandidates.find(
        (c) =>
          !c.dayOfWeek ||
          c.dayOfWeek < 1 ||
          c.dayOfWeek > 7 ||
          !c.startTime ||
          !c.endTime ||
          !timeRegex.test(c.startTime) ||
          !timeRegex.test(c.endTime) ||
          c.startTime >= c.endTime ||
          !c.weeks ||
          c.weeks.length === 0
      );
      if (invalid) {
        setSaveError(
          `课程 "${invalid.name}" 存在待核对错误（${invalid.warnings[0] || '星期、上课时段或周次缺失'}），请在表格中完成校对补齐后再提交保存！`
        );
        setActiveTab('table');
        return;
      }
    }

    try {
      // 2. 保存学期与时区配置
      updateSemesterConfig({
        name: semesterValidation.normalizedName,
        startDate: semesterValidation.normalizedStartDate,
        timezone,
      });

      // 3. 转换候选为课程对象加入 Store
      const coursesToImport = candidates.map((c) => ({
        name: c.name,
        teacher: c.teacher,
        classroom: c.classroom,
        dayOfWeek: c.dayOfWeek,
        startTime: c.startTime,
        endTime: c.endTime,
        weeks: c.weeks,
        weekType: c.weekType,
        description: c.description,
        source: 'import' as const,
      }));

      // 4. 调用 Store 真实持久化写盘
      await importConfirmedCourses(coursesToImport);

      // 5. 只有持久化完全成功，才允许关闭向导！
      handleCloseModal();
    } catch (err: any) {
      console.error('[ScheduleImportModal] 保存草稿失败:', err);
      setSaveError(
        `本地持久化写盘失败: ${err.message || '存储配额不足或写盘异常'}。草稿未安全保存，向导已阻止关闭以防丢数据，请清理存储后重试。`
      );
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[2px] p-4">
      <div className="bg-card border border-border rounded-xl shadow-lg w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border bg-background">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-surface-subtle border border-border text-primary">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-semibold text-foreground text-sm">
                  课表识别与人工校对向导
                </h3>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-primary/10 text-primary font-mono">
                  M2 视觉多模态 / 表格校对
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                支持课表截图 AI 识别、待核对字段高亮、表格行内修正、两周实际排课联动预览
              </p>
            </div>
          </div>
          <button
            onClick={handleCloseModal}
            className="p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* 错误提示横幅 */}
          {saveError && (
            <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-red-700 dark:bg-destructive/10 dark:border-destructive/30 dark:text-destructive text-xs flex items-center gap-2.5">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <div className="font-medium">{saveError}</div>
            </div>
          )}

          {step === 'upload' && (
            <div className="space-y-6">
              {/* 导入模式切换 */}
              <div className="flex items-center gap-1.5 p-1 bg-surface-subtle rounded-lg max-w-md mx-auto border border-border">
                <button
                  type="button"
                  onClick={() => setImportSource('image')}
                  className={`flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-md text-xs font-medium transition ${
                    importSource === 'image'
                      ? 'bg-background text-foreground border border-border'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <ImageIcon className="w-4 h-4 text-primary" />
                  <span>课表截图识别 (AI 视觉)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setImportSource('csv')}
                  className={`flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-md text-xs font-medium transition ${
                    importSource === 'csv'
                      ? 'bg-background text-foreground border border-border'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <FileText className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                  <span>CSV 课表文件导入</span>
                </button>
              </div>

              {/* 模式 1: 课表截图识别 */}
              {importSource === 'image' && (
                <div
                  data-testid="schedule-image-dropzone"
                  onDragEnter={onDragEnter}
                  onDragOver={onDragOver}
                  onDragLeave={onDragLeave}
                  onDrop={handleDropZoneDrop}
                  className={`border-2 border-dashed rounded-xl p-8 text-center transition ${
                    isDragOver
                      ? 'border-primary bg-primary/10 ring-2 ring-primary/25'
                      : 'border-border bg-surface-subtle hover:border-primary/50'
                  }`}
                >
                  {previewImageUrl && (
                    <div className="mb-4 max-w-xs mx-auto overflow-hidden rounded-lg border border-border bg-card">
                      <img
                        src={previewImageUrl}
                        alt="课表截图预览"
                        className="w-full h-36 object-cover"
                      />
                      {sourceName && (
                        <div className="px-2.5 py-1 text-[11px] text-muted-foreground truncate border-t border-border bg-background">
                          {sourceName}
                        </div>
                      )}
                    </div>
                  )}

                  {isRecognizing ? (
                    <div className="py-4 space-y-4">
                      <RefreshCw className="w-9 h-9 text-primary mx-auto animate-spin" />
                      <div className="space-y-1.5">
                        <div className="inline-flex items-center gap-2 px-2.5 py-0.5 rounded-full bg-primary/10 text-primary text-[11px] font-medium">
                          <span>阶段: {recognitionStage ? STAGE_LABEL_MAP[recognitionStage] : '识别中'}</span>
                          <span>·</span>
                          <span className="font-mono" data-testid="schedule-recognition-elapsed">
                            已等待 {elapsedSeconds}s
                          </span>
                        </div>
                        <h4 className="text-sm font-medium text-foreground">
                          {recognitionDetail || '正在解析课表图像结构...'}
                        </h4>
                        <p className="text-xs text-muted-foreground">
                          正在识别课程名称、教师、星期、起止时间与单双周规则
                        </p>
                      </div>
                      <div className="pt-1 flex justify-center">
                        <button
                          type="button"
                          onClick={handleCancelRecognition}
                          className="px-3.5 py-1.5 rounded-lg border border-border bg-card text-xs font-medium text-foreground hover:bg-accent transition"
                        >
                          取消识别
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      {!previewImageUrl && (
                        <ImageIcon
                          className={`w-12 h-12 mx-auto mb-3 transition ${
                            isDragOver ? 'text-primary scale-105' : 'text-primary'
                          }`}
                        />
                      )}
                      <h4 className="text-sm font-medium text-foreground">
                        {isDragOver
                          ? '松手即可立即预览并开始识别'
                          : '拖拽课表截图到此处，或点击选择本地截图'}
                      </h4>
                      <p className="text-xs text-muted-foreground mt-1 max-w-md mx-auto">
                        支持从 Windows 文件资源管理器直接拖入单张课表图片 (PNG / JPG / JPEG / WEBP)
                      </p>
                      <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                        <label className="cursor-pointer px-4 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition flex items-center gap-1.5">
                          <Upload className="w-3.5 h-3.5" />
                          <span>{previewImageUrl ? '更换本地课表截图' : '选择本地课表截图'}</span>
                          <input
                            type="file"
                            accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                            onChange={handleImageUpload}
                            className="hidden"
                          />
                        </label>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* 模式 2: CSV 导入 */}
              {importSource === 'csv' && (
                <div className="border-2 border-dashed border-border rounded-xl p-8 text-center hover:border-primary/50 transition bg-surface-subtle">
                  <FileText className="w-12 h-12 text-muted-foreground mx-auto mb-3" />
                  <h4 className="text-sm font-medium text-foreground">
                    上传课表 CSV 数据文件
                  </h4>
                  <p className="text-xs text-muted-foreground mt-1 max-w-md mx-auto">
                    标准 CSV 包含课程名称、任课老师、教室、星期、起止时间、上课周数及单双周
                  </p>
                  <div className="mt-5 flex items-center justify-center gap-3">
                    <label className="cursor-pointer px-4 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition flex items-center gap-1.5">
                      <Upload className="w-3.5 h-3.5" />
                      <span>选择本地 CSV 文件</span>
                      <input
                        type="file"
                        accept=".csv,text/csv"
                        onChange={handleCsvUpload}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>
              )}

              {parseError && (
                <div className="p-3 rounded-lg bg-destructive/10 border border-destructive/20 text-destructive text-xs flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <AlertCircle className="w-4 h-4 flex-shrink-0" />
                    <span className="break-words">{parseError}</span>
                  </div>
                  {importSource === 'image' && hasPendingImage && !isRecognizing && (
                    <button
                      type="button"
                      onClick={() => {
                        void handleRetryRecognition();
                      }}
                      className="flex-shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-background text-foreground border border-border hover:bg-accent font-medium transition"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>重试识别</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {step === 'review' && (
            <div className="space-y-5">
              {/* 1. 学期、第一周公历日期及明确时区确认 */}
              <div className="p-4 rounded-xl border border-border bg-surface-subtle space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                    <Calendar className="w-4 h-4 text-primary" />
                    <span>1. 学期与第一周公历日期确认</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground font-mono">
                    {lastTimings && (
                      <span
                        data-testid="schedule-recognition-timings"
                        className="px-2 py-0.5 rounded bg-primary/10 text-primary"
                      >
                        模型 {lastTimings.model} · 准备 {lastTimings.prepareMs}ms
                        {typeof lastTimings.headersWaitMs === 'number'
                          ? ` · 响应头 ${lastTimings.headersWaitMs}ms`
                          : ''}
                        {typeof lastTimings.bodyReadMs === 'number'
                          ? ` · 正文 ${lastTimings.bodyReadMs}ms`
                          : ''}
                        {` · 总耗时 ${(lastTimings.totalMs / 1000).toFixed(2)}s`}
                      </span>
                    )}
                    <span>来源: {sourceName}</span>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="text-[11px] text-muted-foreground block mb-1">
                      学期名称
                    </label>
                    <input
                      type="text"
                      value={semesterName}
                      onChange={(e) => {
                        setSemesterName(e.target.value);
                        setSaveError(null);
                      }}
                      className={`w-full px-2.5 py-1.5 text-xs rounded-lg border bg-background focus:ring-1 outline-none ${
                        semesterValidation.errors.name
                          ? 'border-destructive focus:ring-destructive'
                          : 'border-border focus:ring-primary'
                      }`}
                    />
                    {semesterValidation.errors.name && (
                      <p
                        data-testid="import-semester-name-error"
                        className="mt-1 text-[11px] text-destructive flex items-center gap-1"
                      >
                        <AlertCircle className="w-3 h-3 flex-shrink-0" />
                        <span>{semesterValidation.errors.name}</span>
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="text-[11px] text-muted-foreground block mb-1">
                      第一周周一公历日期 (单双周基准)
                    </label>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                      <input
                        ref={firstWeekDateInputRef}
                        data-testid="import-first-week-date-input"
                        type="date"
                        value={firstWeekDate}
                        onChange={(e) => {
                          setFirstWeekDate(e.target.value);
                          setSaveError(null);
                        }}
                        className={`w-full px-2.5 py-1.5 text-xs rounded-lg border bg-background focus:ring-1 outline-none font-mono ${
                          semesterValidation.errors.startDate
                            ? 'border-destructive focus:ring-destructive'
                            : 'border-border focus:ring-primary'
                        }`}
                      />
                    </div>
                    {semesterValidation.errors.startDate ? (
                      <p
                        data-testid="import-first-week-date-error"
                        className="mt-1 text-[11px] text-destructive font-medium flex items-center gap-1"
                      >
                        <AlertCircle className="w-3 h-3 flex-shrink-0" />
                        <span>{semesterValidation.errors.startDate}，请补齐后再保存</span>
                      </p>
                    ) : (
                      semesterValidation.weekdayWarning && (
                        <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
                          {semesterValidation.weekdayWarning}
                        </p>
                      )
                    )}
                  </div>

                  <div>
                    <label className="text-[11px] text-muted-foreground block mb-1">
                      校区时区 (不可推断)
                    </label>
                    <select
                      value={timezone}
                      onChange={(e) => setTimezone(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-border bg-background focus:ring-1 focus:ring-primary outline-none"
                    >
                      {TIMEZONE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* 2. 待核对状态提示横幅 */}
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 p-3 rounded-xl bg-accent/30 border border-border">
                <div className="flex items-center gap-3 text-xs">
                  <span className="font-semibold text-foreground">
                    识别提取结果: {candidates.length} 门课程
                  </span>
                  {summary.missingClassroomCount > 0 && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 text-[11px]">
                      <AlertTriangle className="w-3 h-3" />
                      {summary.missingClassroomCount} 门教室待核对
                    </span>
                  )}
                  {summary.missingDayCount > 0 && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-destructive/10 text-destructive border border-destructive/20 text-[11px]">
                      <AlertCircle className="w-3 h-3" />
                      {summary.missingDayCount} 门星期待指定 (阻断提交)
                    </span>
                  )}
                  {summary.missingTimeCount > 0 && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-destructive/10 text-destructive border border-destructive/20 text-[11px]">
                      <AlertCircle className="w-3 h-3" />
                      {summary.missingTimeCount} 门时段待指定 (阻断提交)
                    </span>
                  )}
                  {summary.invalidWeeksCount > 0 && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-destructive/10 text-destructive border border-destructive/20 text-[11px]">
                      <AlertCircle className="w-3 h-3" />
                      {summary.invalidWeeksCount} 门周次待指定 (阻断提交)
                    </span>
                  )}
                  {summary.hasErrors === false && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 text-[11px]">
                      <CheckCircle className="w-3 h-3" />
                      校验全部合格，随时可保存草稿
                    </span>
                  )}
                </div>

                {/* 视图切换 Tabs */}
                <div className="flex items-center gap-1 bg-surface-subtle p-1 rounded-lg border border-border">
                  <button
                    type="button"
                    onClick={() => setActiveTab('table')}
                    className={`flex items-center gap-1.5 px-3 py-1 rounded text-xs font-medium transition ${
                      activeTab === 'table'
                        ? 'bg-background text-foreground border border-border font-semibold'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Table className="w-3.5 h-3.5" />
                    <span>表格校对 ({candidates.length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('two_weeks')}
                    className={`flex items-center gap-1.5 px-3 py-1 rounded text-xs font-medium transition ${
                      activeTab === 'two_weeks'
                        ? 'bg-background text-foreground border border-border font-semibold'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    <span>两周排课联动预览 (单双周)</span>
                  </button>
                </div>
              </div>

              {/* 3. 视图 A: 表格行内人工校对 */}
              {activeTab === 'table' && (
                <div className="space-y-3">
                  <div className="border border-border rounded-xl overflow-x-auto bg-card">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-surface-subtle border-b border-border text-[11px] text-muted-foreground">
                        <tr>
                          <th className="py-2.5 px-3 font-medium min-w-[140px]">课程名称</th>
                          <th className="py-2.5 px-3 font-medium min-w-[90px]">任课老师</th>
                          <th className="py-2.5 px-3 font-medium min-w-[130px]">
                            <span className="flex items-center gap-1">
                              教室地点
                              <span className="text-[10px] text-amber-700 dark:text-amber-400 font-normal">(空值醒目)</span>
                            </span>
                          </th>
                          <th className="py-2.5 px-3 font-medium min-w-[70px]">星期</th>
                          <th className="py-2.5 px-3 font-medium min-w-[125px]">上课时段</th>
                          <th className="py-2.5 px-3 font-medium min-w-[90px]">周数校正</th>
                          <th className="py-2.5 px-3 font-medium min-w-[75px]">单双周</th>
                          <th className="py-2.5 px-3 font-medium min-w-[110px]">备注</th>
                          <th className="py-2.5 px-3 font-medium min-w-[140px]">核对提示</th>
                          <th className="py-2.5 px-3 font-medium text-right min-w-[60px]">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {updatedCandidates.map((cand, idx) => {
                          const isClassroomMissing = !cand.classroom || cand.classroom.trim() === '';
                          const isWeeksInvalid = !cand.weeks || cand.weeks.length === 0;
                          const isDayInvalid = !cand.dayOfWeek || cand.dayOfWeek < 1 || cand.dayOfWeek > 7;
                          const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;
                          const isTimeInvalid =
                            !cand.startTime ||
                            !cand.endTime ||
                            !timeRegex.test(cand.startTime) ||
                            !timeRegex.test(cand.endTime) ||
                            cand.startTime >= cand.endTime;

                          return (
                            <tr key={cand.tempId} className="hover:bg-accent/30 transition">
                              {/* 课程名称 */}
                              <td className="py-2 px-3">
                                <input
                                  type="text"
                                  value={cand.name}
                                  onChange={(e) => updateCandidateField(idx, 'name', e.target.value)}
                                  className="w-full px-2 py-1 text-xs rounded border border-border bg-background focus:ring-1 focus:ring-primary outline-none"
                                />
                              </td>

                              {/* 任课老师 */}
                              <td className="py-2 px-3">
                                <input
                                  type="text"
                                  value={cand.teacher || ''}
                                  placeholder="选填"
                                  onChange={(e) => updateCandidateField(idx, 'teacher', e.target.value)}
                                  className="w-full px-2 py-1 text-xs rounded border border-border bg-background"
                                />
                              </td>

                              {/* 教室地点 (缺失时醒目黄色高亮) */}
                              <td className="py-2 px-3">
                                <div className="relative">
                                  <input
                                    type="text"
                                    value={cand.classroom || ''}
                                    placeholder="待核对/未指定"
                                    onChange={(e) => updateCandidateField(idx, 'classroom', e.target.value)}
                                    className={`w-full px-2 py-1 text-xs rounded border transition ${
                                      isClassroomMissing
                                        ? 'border-amber-500 bg-amber-500/15 text-amber-900 dark:text-amber-200 placeholder:text-amber-500 font-medium'
                                        : 'border-border bg-background'
                                    }`}
                                  />
                                </div>
                              </td>

                              {/* 星期 (未指定时醒目红框警示，绝不静默默认) */}
                              <td className="py-2 px-3">
                                <select
                                  value={cand.dayOfWeek || 0}
                                  onChange={(e) => updateCandidateField(idx, 'dayOfWeek', Number(e.target.value))}
                                  className={`w-full px-1.5 py-1 text-xs rounded border transition ${
                                    isDayInvalid
                                      ? 'border-destructive bg-destructive/15 text-destructive font-bold'
                                      : 'border-border bg-background'
                                  }`}
                                >
                                  <option value={0}>待指定</option>
                                  <option value={1}>周一</option>
                                  <option value={2}>周二</option>
                                  <option value={3}>周三</option>
                                  <option value={4}>周四</option>
                                  <option value={5}>周五</option>
                                  <option value={6}>周六</option>
                                  <option value={7}>周日</option>
                                </select>
                              </td>

                              {/* 上课时段 (未指定或非法时醒目红框警示) */}
                              <td className="py-2 px-3">
                                <div className={`flex items-center gap-1 p-0.5 rounded ${isTimeInvalid ? 'bg-destructive/10' : ''}`}>
                                  <input
                                    type="text"
                                    value={cand.startTime || ''}
                                    placeholder="08:00"
                                    onChange={(e) => updateCandidateField(idx, 'startTime', e.target.value)}
                                    className={`w-13 px-1 py-1 text-xs text-center rounded border font-mono ${
                                      !cand.startTime || !timeRegex.test(cand.startTime)
                                        ? 'border-destructive bg-destructive/15 text-destructive'
                                        : 'border-border bg-background'
                                    }`}
                                  />
                                  <span className="text-muted-foreground">-</span>
                                  <input
                                    type="text"
                                    value={cand.endTime || ''}
                                    placeholder="09:35"
                                    onChange={(e) => updateCandidateField(idx, 'endTime', e.target.value)}
                                    className={`w-13 px-1 py-1 text-xs text-center rounded border font-mono ${
                                      !cand.endTime || !timeRegex.test(cand.endTime) || cand.startTime >= cand.endTime
                                        ? 'border-destructive bg-destructive/15 text-destructive'
                                        : 'border-border bg-background'
                                    }`}
                                  />
                                </div>
                              </td>

                              {/* 周数校正 */}
                              <td className="py-2 px-3">
                                <input
                                  type="text"
                                  defaultValue={
                                    cand.weeks.length > 0
                                      ? `${cand.weeks[0]}-${cand.weeks[cand.weeks.length - 1]}`
                                      : cand.rawWeeks || ''
                                  }
                                  placeholder="例: 1-16"
                                  onBlur={(e) => handleWeeksInputBlur(idx, e.target.value)}
                                  className={`w-full px-2 py-1 text-xs rounded border font-mono ${
                                    isWeeksInvalid
                                      ? 'border-destructive bg-destructive/15 text-destructive font-bold'
                                      : 'border-border bg-background'
                                  }`}
                                />
                              </td>

                              {/* 单双周 */}
                              <td className="py-2 px-3">
                                <select
                                  value={cand.weekType}
                                  onChange={(e) => updateCandidateField(idx, 'weekType', e.target.value as WeekType)}
                                  className="w-full px-1.5 py-1 text-xs rounded border border-border bg-background"
                                >
                                  <option value="all">全周</option>
                                  <option value="odd">单周</option>
                                  <option value="even">双周</option>
                                </select>
                              </td>

                              {/* 备注 */}
                              <td className="py-2 px-3">
                                <input
                                  type="text"
                                  value={cand.description || ''}
                                  placeholder="选填"
                                  onChange={(e) => updateCandidateField(idx, 'description', e.target.value)}
                                  className="w-full px-2 py-1 text-xs rounded border border-border bg-background"
                                />
                              </td>

                              {/* 待核对提示 */}
                              <td className="py-2 px-3">
                                {cand.warnings.length > 0 ? (
                                  <div className="flex flex-col gap-0.5">
                                    {cand.warnings.map((w, wIdx) => (
                                      <span
                                        key={wIdx}
                                        className={`inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded whitespace-nowrap ${
                                          w.includes('必须') || w.includes('周次')
                                            ? 'text-destructive bg-destructive/10'
                                            : 'text-amber-600 dark:text-amber-400 bg-amber-500/10'
                                        }`}
                                      >
                                        <AlertCircle className="w-2.5 h-2.5 flex-shrink-0" />
                                        <span>{w}</span>
                                      </span>
                                    ))}
                                  </div>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-[10px] text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded">
                                    <CheckCircle className="w-2.5 h-2.5 flex-shrink-0" />
                                    完全就绪
                                  </span>
                                )}
                              </td>

                              {/* 操作 */}
                              <td className="py-2 px-3 text-right">
                                <button
                                  type="button"
                                  onClick={() => removeCandidate(idx)}
                                  className="p-1 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition"
                                  title="移除此课程"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  <div className="flex items-center justify-between pt-1">
                    <button
                      type="button"
                      onClick={handleAddCourse}
                      className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-dashed border-border text-xs text-muted-foreground hover:text-foreground hover:border-primary/50 transition"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>添加一门课程候选</span>
                    </button>
                    <span className="text-[11px] text-muted-foreground">
                      可在表格内直接编辑教室、修改上课时段或修正周数
                    </span>
                  </div>
                </div>
              )}

              {/* 4. 视图 B: 两周实际排课联动预览 (单周 vs 双周) */}
              {activeTab === 'two_weeks' && (
                <div className="space-y-4">
                  <div className="p-3 rounded-lg bg-primary/5 border border-primary/20 flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2">
                      <Layers className="w-4 h-4 text-primary" />
                      <span className="font-medium text-foreground">
                        {isFirstWeekDateValid
                          ? `学期两周对照预览（基于第一周周一 ${twoWeeksPreview.firstWeekMondayDate}）`
                          : `尚未填写有效首周日期，暂以 ${twoWeeksPreview.firstWeekMondayDate} 预览排课结构，请先在上方补齐日期`}
                      </span>
                    </div>
                    <span className="text-muted-foreground text-[11px]">
                      全周课在两周均展现；单周课仅出现于第 1 周；双周课仅出现于第 2 周
                    </span>
                  </div>

                  {/* 两周并列对比网格 */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    {/* 第 1 周 (单周) */}
                    <div className="border border-border rounded-xl p-4 bg-card space-y-3">
                      <div className="flex items-center justify-between pb-2 border-b border-border">
                        <div className="flex items-center gap-2">
                          <span className="w-2.5 h-2.5 rounded-full bg-blue-500"></span>
                          <span className="font-semibold text-xs text-foreground">
                            第 1 周 (单周)
                          </span>
                        </div>
                        <span className="text-[11px] font-mono text-muted-foreground">
                          {twoWeeksPreview.week1.days[0].dateStr} ~ {twoWeeksPreview.week1.days[6].dateStr}
                        </span>
                      </div>

                      <div className="space-y-2">
                        {twoWeeksPreview.week1.days.map((day) => (
                          <div
                            key={day.dayOfWeek}
                            className="p-2.5 rounded-lg border border-border bg-surface-subtle space-y-1.5"
                          >
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="font-semibold text-foreground">
                                {day.dayName}
                              </span>
                              <span className="text-muted-foreground font-mono">
                                {day.dateStr}
                              </span>
                            </div>

                            {day.courses.length === 0 ? (
                              <p className="text-[10px] text-muted-foreground italic pl-2">
                                今日无课
                              </p>
                            ) : (
                              <div className="space-y-1 pl-1">
                                {day.courses.map((c) => (
                                  <div
                                    key={c.tempId}
                                    className={`p-1.5 rounded border text-[11px] flex items-center justify-between ${
                                      c.isConflicted
                                        ? 'border-destructive/40 bg-destructive/10'
                                        : 'border-border bg-card'
                                    }`}
                                  >
                                    <div className="flex items-center gap-2">
                                      <span className="font-mono text-xs text-primary font-medium">
                                        {c.startTime}-{c.endTime}
                                      </span>
                                      <span className="font-medium text-foreground">
                                        {c.name}
                                      </span>
                                      {c.weekType === 'odd' && (
                                        <span className="text-[9px] px-1 rounded bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-500/10 dark:text-amber-400 dark:border-amber-500/20">
                                          单周
                                        </span>
                                      )}
                                    </div>

                                    <div className="flex items-center gap-2 text-muted-foreground text-[10px]">
                                      {c.classroom ? (
                                        <span className="flex items-center gap-0.5">
                                          <MapPin className="w-2.5 h-2.5" />
                                          {c.classroom}
                                        </span>
                                      ) : (
                                        <span className="text-amber-700 dark:text-amber-400 font-medium">
                                          [待填教室]
                                        </span>
                                      )}
                                      {c.teacher && <span>{c.teacher}</span>}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* 第 2 周 (双周) */}
                    <div className="border border-border rounded-xl p-4 bg-card space-y-3">
                      <div className="flex items-center justify-between pb-2 border-b border-border">
                        <div className="flex items-center gap-2">
                          <span className="w-2.5 h-2.5 rounded-full bg-purple-500"></span>
                          <span className="font-semibold text-xs text-foreground">
                            第 2 周 (双周)
                          </span>
                        </div>
                        <span className="text-[11px] font-mono text-muted-foreground">
                          {twoWeeksPreview.week2.days[0].dateStr} ~ {twoWeeksPreview.week2.days[6].dateStr}
                        </span>
                      </div>

                      <div className="space-y-2">
                        {twoWeeksPreview.week2.days.map((day) => (
                          <div
                            key={day.dayOfWeek}
                            className="p-2.5 rounded-lg border border-border bg-surface-subtle space-y-1.5"
                          >
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="font-semibold text-foreground">
                                {day.dayName}
                              </span>
                              <span className="text-muted-foreground font-mono">
                                {day.dateStr}
                              </span>
                            </div>

                            {day.courses.length === 0 ? (
                              <p className="text-[10px] text-muted-foreground italic pl-2">
                                今日无课
                              </p>
                            ) : (
                              <div className="space-y-1 pl-1">
                                {day.courses.map((c) => (
                                  <div
                                    key={c.tempId}
                                    className={`p-1.5 rounded border text-[11px] flex items-center justify-between ${
                                      c.isConflicted
                                        ? 'border-destructive/40 bg-destructive/10'
                                        : 'border-border bg-card'
                                    }`}
                                  >
                                    <div className="flex items-center gap-2">
                                      <span className="font-mono text-xs text-purple-600 dark:text-purple-400 font-medium">
                                        {c.startTime}-{c.endTime}
                                      </span>
                                      <span className="font-medium text-foreground">
                                        {c.name}
                                      </span>
                                      {c.weekType === 'even' && (
                                        <span className="text-[9px] px-1 rounded bg-purple-500/10 text-purple-500 border border-purple-500/20">
                                          双周
                                        </span>
                                      )}
                                    </div>

                                    <div className="flex items-center gap-2 text-muted-foreground text-[10px]">
                                      {c.classroom ? (
                                        <span className="flex items-center gap-0.5">
                                          <MapPin className="w-2.5 h-2.5" />
                                          {c.classroom}
                                        </span>
                                      ) : (
                                        <span className="text-amber-700 dark:text-amber-400 font-medium">
                                          [待填教室]
                                        </span>
                                      )}
                                      {c.teacher && <span>{c.teacher}</span>}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-6 py-4 border-t border-border bg-surface-subtle flex items-center justify-between">
          {step === 'review' ? (
            <>
              <button
                type="button"
                onClick={() => setStep('upload')}
                className="px-3 py-1.5 rounded-lg border border-border bg-background text-foreground text-xs hover:bg-accent transition"
              >
                重新选择截图或文件
              </button>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={handleCloseModal}
                  className="px-3 py-1.5 rounded-lg border border-border bg-background text-foreground text-xs hover:bg-accent transition"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleSubmitConfirm}
                  disabled={candidates.length === 0 || summary.hasErrors}
                  className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition disabled:bg-muted disabled:text-muted-foreground disabled:border disabled:border-border disabled:cursor-not-allowed"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>确认校对无误，保存至本地草稿 ({candidates.length})</span>
                </button>
              </div>
            </>
          ) : (
            <div className="ml-auto">
              <button
                type="button"
                onClick={handleCloseModal}
                className="px-4 py-1.5 rounded-lg border border-border bg-background text-foreground text-xs hover:bg-accent transition"
              >
                关闭
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
