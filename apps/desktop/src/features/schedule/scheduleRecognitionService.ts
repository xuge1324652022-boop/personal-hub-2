/** 准备课表识别请求，并对模型返回的课程、节次和周次执行结构校验。 */

import { invoke } from '@tauri-apps/api/core';
import { bindAbortToNativeRequest } from '@/shared/nativeRequest';
import { isTauriEnvironment } from '@/shared/tauriEnvironment';
import { addDaysIso } from '../../shared/dateTime';
import { ParsedCourseCandidate, WeekType } from './types';
import { parseWeeksRule, parseExactDayOfWeek } from './csvParser';
import { validateBaseUrlSecurity, buildChatCompletionsUrl } from '../assistant/aiConfigStore';
import {
  validateImageFile,
  validateSelectedOrDroppedImageFile,
  prepareImageFile,
  type ImageInputFileLike,
  type DataTransferItemLike,
  type DataTransferLike,
  type ImageSelectionValidationResult,
  type PreparedImageFile,
} from '../../shared/imageInput';

export type ScheduleRecognitionStage =
  | 'preparing'
  | 'sending'
  | 'waiting_response'
  | 'parsing';

export interface ScheduleRecognitionTimings {
  prepareMs: number;
  headersWaitMs?: number;
  bodyReadMs?: number;
  networkTotalMs: number;
  totalMs: number;
  networkMode?: string;
  model: string;
  requestBytes: number;
}

export interface ScheduleRecognitionOptions {
  imageBase64: string;
  apiKey: string;
  baseUrl?: string;
  model?: string;
  signal?: AbortSignal;
  timeoutSeconds?: number;
  prepareMs?: number;
  onStageChange?: (stage: ScheduleRecognitionStage, detail: string) => void;
}

export interface WeekDaySchedule {
  dayOfWeek: number; // 1: 周一 ... 7: 周日
  dayName: string; // '周一' ... '周日'
  dateStr: string; // YYYY-MM-DD
  courses: Array<ParsedCourseCandidate & { isConflicted?: boolean; conflictReason?: string }>;
}

export interface WeekScheduleData {
  weekNumber: number;
  weekType: 'odd' | 'even';
  label: string; // '第 1 周 (单周)' 或 '第 2 周 (双周)'
  days: WeekDaySchedule[];
}

export interface TwoWeeksPreviewData {
  firstWeekMondayDate: string;
  week1: WeekScheduleData;
  week2: WeekScheduleData;
}

export interface ScheduleRecognitionSummary {
  totalCourses: number;
  highConfidenceCount: number;
  needsReviewCount: number; // medium 或 low 的数量
  missingClassroomCount: number;
  missingDayCount: number;
  missingTimeCount: number;
  invalidWeeksCount: number;
  hasErrors: boolean; // 是否包含阻止提交的致命错误（星期未指定、时间未指定或颠倒、周次无效）
}

export interface ScheduleRecognitionResult {
  candidates: ParsedCourseCandidate[];
  summary: ScheduleRecognitionSummary;
  rawResponse?: string;
  source: 'ai_vision' | 'sample_fallback';
  timings?: ScheduleRecognitionTimings;
}

export type { ImageInputFileLike, DataTransferItemLike, DataTransferLike, ImageSelectionValidationResult };

const SCHEDULE_IMAGE_VALIDATION_OPTIONS = {
  subjectLabel: '课表图片',
  actionVerb: '识别',
} as const;

/**
 * 校验单个课表图片文件是否满足 PNG / JPG / JPEG / WEBP 要求
 */
export function validateScheduleImageFile<T extends ImageInputFileLike>(
  file: T | null | undefined
): ImageSelectionValidationResult<T> {
  return validateImageFile(file, SCHEDULE_IMAGE_VALIDATION_OPTIONS);
}

/**
 * 统一解析点击选择或拖拽放入的图片输入（文件选择与拖拽严格共用）
 */
export function validateSelectedOrDroppedImageInput(
  input: ArrayLike<File> | DataTransferLike | null | undefined
): ImageSelectionValidationResult<File> {
  return validateSelectedOrDroppedImageFile(input, SCHEDULE_IMAGE_VALIDATION_OPTIONS);
}

export type PreparedScheduleImage = PreparedImageFile;

/**
 * 准备课表图片并统计耗时；仅当图片尺寸超大或超过 1.5MB 时适度压缩，保持小图原像素清晰度
 */
export async function prepareScheduleImageFile(
  file: Blob,
  options?: { maxWidth?: number; maxHeight?: number; compressOverBytes?: number }
): Promise<PreparedScheduleImage> {
  return prepareImageFile(file, {
    ...options,
    subjectLabel: '课表图片',
  });
}


export function isPendingScheduleField(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  return /^(?:(?:教室|上课地点|地点|周次|上课周次|周数)\s*:?\s*)?(?:待定|待确认|未定|未知|未指定|不详|tbd|unknown|n\/a|[-—?])$/i
    .test(value.normalize('NFKC').trim());
}

export function normalizeRecognizedClassroom(value: unknown): string {
  return typeof value === 'string' && !isPendingScheduleField(value) ? value.trim() : '';
}

/**
 * 待核对字段校验引擎：评估单门课程候选并输出警告与置信度
 * P1 防御：
 * 1. 星期缺失/未识别：必须标记警告，置信度降为 low，阻止保存；
 * 2. 上课时段缺失/格式非法：必须标记警告，置信度降为 low，阻止保存；
 * 3. 结束时间早于等于开始时间：必须标记警告，置信度降为 low，阻止保存；
 * 4. 周次缺失/无效：必须标记警告，置信度降为 low，阻止保存；
 * 5. 教室缺失：标记待核对，置信度降为 medium。
 */
export function evaluateCandidateWarnings(candidate: ParsedCourseCandidate): {
  warnings: string[];
  confidence: 'high' | 'medium' | 'low';
} {
  const warnings: string[] = [];
  const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;

  // 1. 星期检查 (致命项：严禁捏造默认值，模糊或非独占星期必须阻断)
  if (!candidate.dayOfWeek || candidate.dayOfWeek < 1 || candidate.dayOfWeek > 7 || !Number.isInteger(candidate.dayOfWeek)) {
    warnings.push(
      `上课星期模糊或未明确指定 (原值: "${candidate.rawDayOfWeek || '未指定'}")，必须人工指定具体星期`
    );
  }

  // 2. 时间起止与格式检查 (致命项：严禁捏造默认值)
  if (!candidate.startTime || !candidate.endTime) {
    warnings.push('上课时段未指定或无法识别，必须人工指定起止时间 (HH:mm)');
  } else if (!timeRegex.test(candidate.startTime) || !timeRegex.test(candidate.endTime)) {
    warnings.push('时间格式必须为 HH:mm (如 08:00)');
  } else if (candidate.startTime >= candidate.endTime) {
    warnings.push('课程结束时间必须晚于开始时间');
  }

  // 3. 周次检查 (致命项：严禁默认 1-16)
  if (!candidate.weeks || candidate.weeks.length === 0) {
    warnings.push(
      `周次规则不明确 (原值: "${candidate.rawWeeks || '未指定'}")，必须人工指定周数`
    );
  }

  // 4. 教室检查
  if (!normalizeRecognizedClassroom(candidate.classroom)) {
    warnings.push('教室信息缺失，需人工核对');
  }

  // 5. 计算置信度
  let confidence: 'high' | 'medium' | 'low' = 'high';
  const hasFatalErrors =
    !candidate.dayOfWeek ||
    candidate.dayOfWeek < 1 ||
    candidate.dayOfWeek > 7 ||
    !candidate.startTime ||
    !candidate.endTime ||
    !timeRegex.test(candidate.startTime) ||
    !timeRegex.test(candidate.endTime) ||
    candidate.startTime >= candidate.endTime ||
    !candidate.weeks ||
    candidate.weeks.length === 0;

  if (hasFatalErrors) {
    confidence = 'low';
  } else if (warnings.length > 0) {
    confidence = 'medium';
  }

  return { warnings, confidence };
}

/**
 * 批量检测候选课程之间的同天同周次时间冲突
 */
export function detectCandidateConflicts(candidates: ParsedCourseCandidate[]): Map<string, string[]> {
  const conflictsMap = new Map<string, string[]>();

  for (let i = 0; i < candidates.length; i++) {
    const a = candidates[i];
    if (!a.dayOfWeek || a.dayOfWeek < 1 || a.dayOfWeek > 7 || !a.startTime || !a.endTime) continue;

    for (let j = i + 1; j < candidates.length; j++) {
      const b = candidates[j];
      if (!b.dayOfWeek || b.dayOfWeek < 1 || b.dayOfWeek > 7 || !b.startTime || !b.endTime) continue;

      // 必须同一天
      if (a.dayOfWeek !== b.dayOfWeek) continue;

      // 检查周次是否有交集，且单双周兼容
      const hasCommonWeek = a.weeks.some((w) => {
        if (!b.weeks.includes(w)) return false;
        // 校验周类型
        const isEven = w % 2 === 0;
        const aMatches = a.weekType === 'all' || (a.weekType === 'even' ? isEven : !isEven);
        const bMatches = b.weekType === 'all' || (b.weekType === 'even' ? isEven : !isEven);
        return aMatches && bMatches;
      });

      if (!hasCommonWeek) continue;

      // 检查时间是否重叠 (max(startA, startB) < min(endA, endB))
      if (a.startTime < b.endTime && b.startTime < a.endTime) {
        const aMsg = `与《${b.name}》在周${a.dayOfWeek} ${b.startTime}-${b.endTime} 时段重叠冲突`;
        const bMsg = `与《${a.name}》在周${b.dayOfWeek} ${a.startTime}-${a.endTime} 时段重叠冲突`;

        const aList = conflictsMap.get(a.tempId) || [];
        aList.push(aMsg);
        conflictsMap.set(a.tempId, aList);

        const bList = conflictsMap.get(b.tempId) || [];
        bList.push(bMsg);
        conflictsMap.set(b.tempId, bList);
      }
    }
  }

  return conflictsMap;
}

/**
 * 重新计算所有候选课程的完整校验与汇总统计
 */
export function evaluateAllCandidates(candidates: ParsedCourseCandidate[]): {
  updatedCandidates: ParsedCourseCandidate[];
  summary: ScheduleRecognitionSummary;
} {
  const conflictsMap = detectCandidateConflicts(candidates);
  const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;

  let highConfidenceCount = 0;
  let needsReviewCount = 0;
  let missingClassroomCount = 0;
  let missingDayCount = 0;
  let missingTimeCount = 0;
  let invalidWeeksCount = 0;
  let hasErrors = false;

  const updatedCandidates = candidates.map((cand) => {
    const { warnings: baseWarnings, confidence: baseConfidence } = evaluateCandidateWarnings(cand);
    const conflicts = conflictsMap.get(cand.tempId) || [];

    const mergedWarnings = [...baseWarnings, ...conflicts];
    let finalConfidence = baseConfidence;
    if (conflicts.length > 0 && finalConfidence === 'high') {
      finalConfidence = 'medium';
    }

    if (!normalizeRecognizedClassroom(cand.classroom)) {
      missingClassroomCount++;
    }
    if (!cand.dayOfWeek || cand.dayOfWeek < 1 || cand.dayOfWeek > 7 || !Number.isInteger(cand.dayOfWeek)) {
      missingDayCount++;
      hasErrors = true;
    }
    if (!cand.startTime || !cand.endTime || !timeRegex.test(cand.startTime) || !timeRegex.test(cand.endTime) || cand.startTime >= cand.endTime) {
      missingTimeCount++;
      hasErrors = true;
    }
    if (!cand.weeks || cand.weeks.length === 0) {
      invalidWeeksCount++;
      hasErrors = true;
    }

    if (finalConfidence === 'high') {
      highConfidenceCount++;
    } else {
      needsReviewCount++;
    }

    return {
      ...cand,
      warnings: mergedWarnings,
      confidence: finalConfidence,
    };
  });

  return {
    updatedCandidates,
    summary: {
      totalCourses: candidates.length,
      highConfidenceCount,
      needsReviewCount,
      missingClassroomCount,
      missingDayCount,
      missingTimeCount,
      invalidWeeksCount,
      hasErrors,
    },
  };
}

const DAY_NAMES = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/**
 * 两周实际排课展开算法：
 * 基于学期第一周周一公历日期，生成第 1 周 (单周) 与 第 2 周 (双周) 的每日排课实例
 */
export function generateTwoWeeksPreview(
  candidates: ParsedCourseCandidate[],
  firstWeekMondayDate: string
): TwoWeeksPreviewData {
  const trimmedDate = typeof firstWeekMondayDate === 'string' ? firstWeekMondayDate.trim() : '';
  const isStrictValidDate = (() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmedDate)) return false;
    const [y, m, d] = trimmedDate.split('-').map(Number);
    return m >= 1 && m <= 12 && d >= 1 && d <= new Date(y, m, 0).getDate();
  })();
  const baseDate = isStrictValidDate ? trimmedDate : '2026-03-02';

  // 内部辅助：为特定周 (1 或 2) 构建 7 天排课
  function buildWeekSchedule(weekNumber: number, weekType: 'odd' | 'even'): WeekScheduleData {
    const isEven = weekNumber % 2 === 0;
    const weekBaseOffset = (weekNumber - 1) * 7;

    const days: WeekDaySchedule[] = [];

    for (let dayIndex = 0; dayIndex < 7; dayIndex++) {
      const dayOfWeek = dayIndex + 1;
      const dateStr = addDaysIso(baseDate, weekBaseOffset + dayIndex);

      // 过滤当天的课程（仅当星期有效时参与排课）
      const dayCandidates = candidates.filter((c) => {
        // 必须为当天
        if (c.dayOfWeek !== dayOfWeek) return false;
        // 必须包含该周数
        if (!c.weeks || !c.weeks.includes(weekNumber)) return false;
        // 单双周判定
        if (c.weekType === 'all') return true;
        if (c.weekType === 'odd' && !isEven) return true;
        if (c.weekType === 'even' && isEven) return true;
        return false;
      });

      // 冲突检测
      const coursesWithConflict = dayCandidates.map((c, idx) => {
        let isConflicted = false;
        let conflictReason = '';

        for (let otherIdx = 0; otherIdx < dayCandidates.length; otherIdx++) {
          if (idx === otherIdx) continue;
          const other = dayCandidates[otherIdx];
          if (c.startTime && other.endTime && other.startTime && c.endTime) {
            if (c.startTime < other.endTime && other.startTime < c.endTime) {
              isConflicted = true;
              conflictReason = `与《${other.name}》时间重叠`;
              break;
            }
          }
        }

        return {
          ...c,
          isConflicted,
          conflictReason,
        };
      });

      // 按开始时间升序排列
      coursesWithConflict.sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''));

      days.push({
        dayOfWeek,
        dayName: DAY_NAMES[dayIndex],
        dateStr,
        courses: coursesWithConflict,
      });
    }

    return {
      weekNumber,
      weekType,
      label: weekNumber === 1 ? '第 1 周 (单周)' : '第 2 周 (双周)',
      days,
    };
  }

  return {
    firstWeekMondayDate: baseDate,
    week1: buildWeekSchedule(1, 'odd'),
    week2: buildWeekSchedule(2, 'even'),
  };
}

/**
 * 创建空白课程候选（供人工校对网格中新增行）
 */
export function createEmptyCourseCandidate(): ParsedCourseCandidate {
  const tempId = `cand-manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    tempId,
    name: '新课程',
    teacher: '',
    classroom: '',
    dayOfWeek: 1,
    startTime: '08:00',
    endTime: '09:35',
    weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
    weekType: 'all',
    rawWeeks: '1-16',
    description: '',
    confidence: 'medium',
    warnings: ['教室信息缺失，需人工核对'],
  };
}

/**
 * 课表多模态视觉识别 System Prompt
 * 纯粹的结构化要求，绝不提前剧透任何课程答案！
 */
export const SCHEDULE_VISION_SYSTEM_PROMPT = `你是一个专业的大学课表结构化提取助手。
你的任务是从用户上传的课表截图中提取出所有课程条目，并严格按照指定 JSON 格式输出。

输出格式要求：
请输出一个合法的 JSON 对象，不要输出任何额外的问候或多余解释。格式如下：
{
  "courses": [
    {
      "name": "课程名称",
      "teacher": "任课老师姓名（图中未注明则为空字符串）",
      "classroom": "上课教室（图中未注明则为空字符串）",
      "dayOfWeek": 1, // 星期几：1代表周一，2代表周二，...，7代表周日（图中无法判断则为 null）
      "startTime": "08:00", // 上课开始时间，HH:mm 格式（无法判断则为 null）
      "endTime": "09:35",   // 上课结束时间，HH:mm 格式（无法判断则为 null）
      "rawWeeks": "1-16周", // 原始填写的周次文本
      "weeks": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], // 展开的周数数组 (1-30，无法判断则为空数组 [])
      "weekType": "all", // 单双周类型: "all" (全周), "odd" (单周), "even" (双周)
      "description": "备注说明（选填）"
    }
  ]
}

提取准则：
1. 仔细分析课表的顶部星期列与左侧节次标尺，区分周一至周日（dayOfWeek 为 1 至 7），切勿将相邻列错位。
2. 逐格核对每个课程色块顶部和底部跨越的行号：若课表中只有节次（如 01-02 节、06-09 节），请按完整跨越节次与常见作息映射 HH:mm 时间（第 01-02 节 08:00-09:35，第 01-04 节 08:00-11:35，第 03-04 节 10:00-11:35，第 03-05 节 10:00-12:15，第 06-07 节 14:00-15:35，第 06-09 节 14:00-17:35，第 08-09 节 16:00-17:35，切勿将连续四节错截为两节）。
3. 严格识别单双周规则（如“2-16(双)”为 weekType: "even"，“1-15(单)”为 weekType: "odd"）。
4. 严禁捏造或臆测不存在的信息；明确写“教室待定”等占位文字时，classroom 返回空字符串。若课程卡片本身未标注学期总周次范围，或明示“周次待定”，请将 rawWeeks 置空字符串、weeks 置为空数组 []，由人工校对。`;

/**
 * 从模型响应文本中提取合法 JSON 对象
 */
export function extractJsonFromModelResponse(text: string): any {
  if (!text || typeof text !== 'string') {
    throw new Error('模型返回正文为空');
  }

  const trimmed = text.trim();

  // 1. 尝试直接解析
  try {
    return JSON.parse(trimmed);
  } catch {
    // 2. 尝试从 markdown 代码块中提取 ```json ... ```
    const codeBlockMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
    if (codeBlockMatch && codeBlockMatch[1]) {
      try {
        return JSON.parse(codeBlockMatch[1].trim());
      } catch {
        // 继续向下
      }
    }

    // 3. 尝试匹配第一个 { ... }
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      const candidateStr = trimmed.substring(firstBrace, lastBrace + 1);
      return JSON.parse(candidateStr);
    }

    throw new Error('无法从模型返回中提取出有效的 JSON 对象');
  }
}


/**
 * 课表图像结构化识别主入口
 * P1 核心防线：
 * 1. 密钥检查：真实图片识别绝不偷梁换柱回退到样本数据；缺少 API Key 坚决抛错阻止；
 * 2. 端点安全：在发出任何网络请求前强制校验 HTTPS 协议，阻止向外部明文 HTTP 端点发送密钥；
 * 3. 字段严谨：模型漏识别的星期、起止时间绝不静默补成有效值，严格标记待核对并阻断保存！
 */
function sanitizeModelErrorSnippet(rawBody: string, maxLen = 280): string {
  const cleaned = (rawBody || '').trim().replace(/\s+/g, ' ');
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}...` : cleaned;
}

function buildVisionHttpError(status: number, rawBody: string, model: string): Error {
  const snippet = sanitizeModelErrorSnippet(rawBody);
  const lower = rawBody.toLowerCase();
  if (
    status === 402 ||
    (status >= 400 &&
      status < 500 &&
      status !== 401 &&
      status !== 403 &&
      (lower.includes('insufficient balance') || rawBody.includes('余额不足')))
  ) {
    return new Error(
      `大模型识别请求失败 (HTTP ${status}): 账户余额不足，请为当前模型账号充值或在「系统设置」中更换可用 API Key。详情: ${snippet || 'Insufficient Balance'}`
    );
  }
  const isVisionUnsupported =
    status >= 400 &&
    status < 500 &&
    (lower.includes('image_url') ||
      lower.includes('multimodal') ||
      lower.includes('vision') ||
      lower.includes('does not support image') ||
      lower.includes('image input') ||
      lower.includes('unknown variant `image_url`'));

  if (isVisionUnsupported) {
    return new Error(
      `大模型识别请求失败 (HTTP ${status}): 当前模型 (${model}) 或端点不支持图片输入，请在「系统设置」中切换支持视觉输入的模型（如 deepseek-flash、gpt-4o）。详情: ${snippet}`
    );
  }
  return new Error(`大模型识别请求失败 (HTTP ${status}): ${snippet || '请求被服务端拒绝'}`);
}

/**
 * 课表图像结构化识别主入口
 * P1 核心防线：
 * 1. 密钥检查：真实图片识别绝不偷梁换柱回退到样本数据；缺少 API Key 坚决抛错阻止；
 * 2. 强制端点安全校检与分阶段耗时观测；绝不将超时请求自动重发；
 */
export async function recognizeScheduleFromImage(
  options: ScheduleRecognitionOptions
): Promise<ScheduleRecognitionResult> {
  const {
    imageBase64,
    apiKey,
    baseUrl,
    model,
    signal,
    timeoutSeconds,
    prepareMs = 0,
    onStageChange,
  } = options;
  const totalStartMs = Date.now();

  // 1. 密钥强制检查：真实图片识别绝不允许缺少密钥
  if (!apiKey || apiKey.trim() === '') {
    throw new Error('未配置 API Key，无法进行课表图片真实大模型识别。如需离线体验，请点击“一键载入内置样本”。');
  }

  // 2. 图片数据检查
  if (!imageBase64 || imageBase64.trim() === '') {
    throw new Error('未检测到课表图片数据，请先选择要上传的课表截图');
  }

  const effectiveBaseUrl = baseUrl || 'https://api.deepseek.com';
  const effectiveModel = (model || 'deepseek-flash').trim() || 'deepseek-flash';
  const effectiveTimeoutSeconds =
    typeof timeoutSeconds === 'number' && timeoutSeconds > 0 ? Math.round(timeoutSeconds) : 150;

  // 3. P1 安全核心防线：在发出任何网络请求前，强制核验端点安全性！
  const securityCheck = validateBaseUrlSecurity(effectiveBaseUrl);
  if (!securityCheck.valid) {
    throw new Error(`端点安全校验拦截: ${securityCheck.error || '外部 API 端点必须使用安全的 HTTPS 协议！'}`);
  }

  const targetUrl = buildChatCompletionsUrl(effectiveBaseUrl);

  // 4. 组装符合 OpenAI / DeepSeek Vision 标准的图片 Base64 Data URL
  let imageUrl = imageBase64.trim();
  if (!imageUrl.startsWith('data:') && !imageUrl.startsWith('http')) {
    imageUrl = `data:image/png;base64,${imageUrl}`;
  }

  const messages = [
    {
      role: 'system',
      content: SCHEDULE_VISION_SYSTEM_PROMPT,
    },
    {
      role: 'user',
      content: [
        {
          type: 'text',
          text: '请仔细识别并提取这张课表截图中的所有课程信息。请提取每门课的课程名、教师、教室、星期(1-7)、开始时间(HH:mm)、结束时间(HH:mm)、上课周数与单双周。未注明的字段不要臆造。严格按 JSON 格式返回。',
        },
        {
          type: 'image_url',
          image_url: {
            url: imageUrl,
          },
        },
      ],
    },
  ];

  // DeepSeek-V4.1-Flash 默认 effort=high 会推理 60s+；设置 reasoning_effort='low' 可稳定在 20-30s 内精准出表
  const payloadObj: Record<string, any> = {
    model: effectiveModel,
    messages,
    temperature: 0.1,
    stream: false,
  };
  if (/^deepseek-flash/i.test(effectiveModel)) {
    payloadObj.reasoning_effort = 'low';
  }
  const requestBodyStr = JSON.stringify(payloadObj);
  const requestBytes = requestBodyStr.length;

  let jsonRes: any = null;
  let headersWaitMs: number | undefined;
  let bodyReadMs: number | undefined;
  let networkTotalMs = 0;
  let networkMode: string | undefined;

  // 0. 前置取消守卫
  if (signal?.aborted) {
    throw new Error('识别任务已取消');
  }

  onStageChange?.('sending', `正在向模型 (${effectiveModel}) 发送课表图片...`);

  // 【核心架构增强】：在桌面端环境优先调用 Rust 原生智能网络桥接，避免 WebView2 代理挂死
  if (isTauriEnvironment()) {
    const reqId = `ocr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let unbindAbort: (() => void) | undefined;
    try {

      unbindAbort = bindAbortToNativeRequest(invoke, reqId, signal);

      if (signal?.aborted) {
        throw new Error('识别任务已取消');
      }

      onStageChange?.('waiting_response', `已发送图片，正在等待模型 (${effectiveModel}) 响应与返回正文...`);
      if (signal?.aborted) {
        throw new Error('识别任务已取消');
      }

      const nativePostRes = await invoke<{
        status_code: number;
        body: string;
        elapsed_ms: number;
        headers_wait_ms?: number;
        body_read_ms?: number;
        network_mode: string;
      }>('native_http_post', {
        url: targetUrl,
        apiKey: apiKey.trim(),
        body: requestBodyStr,
        timeoutSeconds: effectiveTimeoutSeconds,
        requestId: reqId,
      });

      if (signal?.aborted) {
        throw new Error('识别任务已取消');
      }

      headersWaitMs = nativePostRes.headers_wait_ms;
      bodyReadMs = nativePostRes.body_read_ms;
      networkTotalMs = nativePostRes.elapsed_ms;
      networkMode = nativePostRes.network_mode;

      if (nativePostRes.status_code !== 200) {
        throw buildVisionHttpError(nativePostRes.status_code, nativePostRes.body, effectiveModel);
      }

      onStageChange?.('parsing', '已收到模型响应，正在解析课程表结构...');
      jsonRes = JSON.parse(nativePostRes.body);
    } catch (nativeErr: any) {
      const msg = nativeErr?.message || String(nativeErr || '未知网络错误');
      if (signal?.aborted || msg.includes('识别任务已取消') || msg.includes('操作已主动停止')) {
        throw new Error('识别任务已取消', { cause: nativeErr });
      }
      if (msg.includes('HTTP')) {
        throw nativeErr instanceof Error ? nativeErr : new Error(msg, { cause: nativeErr });
      }
      throw new Error(`原生课表识别网络请求失败 (已阻断自动重复发送): ${msg}`, { cause: nativeErr });
    } finally {
      unbindAbort?.();
    }
  }

  if (!jsonRes) {
    const fetchController = new AbortController();
    let timedOut = false;
    const onCallerAbort = () => fetchController.abort();
    if (signal) {
      if (signal.aborted) {
        throw new Error('识别任务已取消');
      }
      signal.addEventListener('abort', onCallerAbort, { once: true });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      fetchController.abort();
    }, effectiveTimeoutSeconds * 1000);

    const fetchStart = Date.now();
    try {
      onStageChange?.('waiting_response', `已发送图片，正在等待模型 (${effectiveModel}) 响应...`);
      const response = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey.trim()}`,
        },
        body: requestBodyStr,
        signal: fetchController.signal,
      });
      headersWaitMs = Date.now() - fetchStart;

      const bodyStart = Date.now();
      if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        bodyReadMs = Date.now() - bodyStart;
        networkTotalMs = Date.now() - fetchStart;
        throw buildVisionHttpError(response.status, errorText || response.statusText, effectiveModel);
      }

      const bodyText = await response.text();
      bodyReadMs = Date.now() - bodyStart;
      networkTotalMs = Date.now() - fetchStart;
      networkMode = 'web_fetch';
      onStageChange?.('parsing', '已收到模型响应，正在解析课程表结构...');
      jsonRes = JSON.parse(bodyText);
    } catch (fetchErr: any) {
      const msg = fetchErr?.message || String(fetchErr || '');
      if (signal?.aborted) {
        throw new Error('识别任务已取消', { cause: fetchErr });
      }
      if (timedOut || fetchErr?.name === 'AbortError') {
        throw new Error(
          `原生课表识别网络请求失败 (已阻断自动重复发送): 请求超时: 等待或读取模型响应正文超过 ${effectiveTimeoutSeconds} 秒 (${msg || 'AbortError'})`,
          { cause: fetchErr }
        );
      }
      throw fetchErr;
    } finally {
      clearTimeout(timer);
      if (signal) {
        signal.removeEventListener('abort', onCallerAbort);
      }
    }
  }

  const content = jsonRes.choices?.[0]?.message?.content;
  if (!content || typeof content !== 'string' || content.trim() === '') {
    throw new Error('大模型未返回有效的消息内容 (choices[0].message.content 为空)');
  }

  const candidates = parseScheduleRecognitionCandidates(content);
  const { updatedCandidates, summary } = evaluateAllCandidates(candidates);
  const totalMs = Date.now() - totalStartMs + prepareMs;

  const timings: ScheduleRecognitionTimings = {
    prepareMs,
    headersWaitMs,
    bodyReadMs,
    networkTotalMs,
    totalMs,
    networkMode,
    model: effectiveModel,
    requestBytes,
  };

  console.info('[ScheduleVision] 识别完成（已脱敏）', {
    model: timings.model,
    networkMode: timings.networkMode,
    prepareMs: timings.prepareMs,
    headersWaitMs: timings.headersWaitMs,
    bodyReadMs: timings.bodyReadMs,
    networkTotalMs: timings.networkTotalMs,
    totalMs: timings.totalMs,
    requestBytes: timings.requestBytes,
    courseCount: updatedCandidates.length,
  });

  return {
    candidates: updatedCandidates,
    summary,
    rawResponse: content,
    source: 'ai_vision',
    timings,
  };
}

export function parseScheduleRecognitionCandidates(content: string): ParsedCourseCandidate[] {
  const parsedJson = extractJsonFromModelResponse(content);
  const rawCourses = Array.isArray(parsedJson.courses) ? parsedJson.courses : [];

  const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;

  // 5. P1 核心防线：转换候选条目，严禁静默把缺失字段捏造为有效值！
  return rawCourses.map((c: any, idx: number) => {
    const tempId = `ai-cand-${Date.now()}-${idx}`;

    // 星期解析：严格精确匹配单一星期，严禁将模糊星期（如“星期一或三”、“Monday or Wednesday”、“unknown1”）捏造成有效星期！
    const dayParseRes = parseExactDayOfWeek(c.dayOfWeek);
    const dayOfWeek = dayParseRes.isValid ? dayParseRes.dayOfWeek : 0;
    const rawDayOfWeek = dayParseRes.rawDay;

    // 时间解析：必须是有效的 HH:mm，绝不能把未识别或空的字段静默填成 '08:00' 和 '09:35'！
    const startTime = typeof c.startTime === 'string' && timeRegex.test(c.startTime.trim())
      ? c.startTime.trim()
      : '';
    const endTime = typeof c.endTime === 'string' && timeRegex.test(c.endTime.trim())
      ? c.endTime.trim()
      : '';

    // 周数解析：
    const rawWeeks = String(c.rawWeeks || (Array.isArray(c.weeks) ? c.weeks.join(',') : '')).trim();
    const parsedWeeksResult = rawWeeks ? parseWeeksRule(rawWeeks, c.weekType) : { weeks: [], weekType: 'all' as WeekType, rawWeeks: '', isValid: false };

    const explicitWeeks = Array.isArray(c.weeks)
      ? c.weeks.filter((week: unknown): week is number => typeof week === 'number' && Number.isInteger(week) && week >= 1 && week <= 30)
      : [];
    const itemWeeks = isPendingScheduleField(rawWeeks)
      ? []
      : explicitWeeks.length > 0 ? explicitWeeks : parsedWeeksResult.weeks;

    const itemWeekType = (c.weekType === 'odd' || c.weekType === 'even' ? c.weekType : parsedWeeksResult.weekType) as WeekType;

    const item: ParsedCourseCandidate = {
      tempId,
      name: String(c.name || `课程 ${idx + 1}`),
      teacher: c.teacher ? String(c.teacher).trim() : '',
      classroom: normalizeRecognizedClassroom(c.classroom),
      dayOfWeek,
      rawDayOfWeek,
      startTime,
      endTime,
      weeks: itemWeeks,
      weekType: itemWeekType,
      rawWeeks: rawWeeks || parsedWeeksResult.rawWeeks,
      description: c.description ? String(c.description) : undefined,
      confidence: 'high',
      warnings: [],
    };

    return item;
  });
}


