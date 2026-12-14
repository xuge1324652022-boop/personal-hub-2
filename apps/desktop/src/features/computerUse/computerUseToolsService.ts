/** 把助手的自动操作请求解析为工具调用和待确认动作。 */

import { getLocalIsoDate } from '@/shared/dateTime';
import type { NotepadWindowItem } from './computerUseService';
import type { SupportedPage } from './inAppComputerUseService';

export interface ComputerUseIntent {
  matched: boolean;
  targetApp: 'notepad' | 'in_app';
  page?: SupportedPage;
  action?: string;
  isReadOnly?: boolean;
  targetSummary?: string;
  changeDetails?: string;
  impactScope?: string;
  payload?: Record<string, any>;
  testText?: string;
  stepDelayMs?: number;
}

/**
 * 从用户指令里提取可匹配的课程简称，去掉周次、星期和括号修饰。
 */
function normalizeCourseMention(name: string): string {
  if (!name) return '';
  return name
    .replace(/[《》「」“”"']/g, '')
    .replace(/\s*[(（][^）)]*[)）]/g, '') // 剥离 (基线课次) 等括号内容
    .replace(/(?:第\s*\d+\s*周|周[一二三四五六日天1-7]|星期[一二三四五六日天]|礼拜[一二三四五六日天]|周次)/g, '') // 剥离周次/星期
    .trim();
}

/**
 * 课程名称双向安全比对（支持包含关系与归一化精准匹配）
 */
export function isCourseNameMatch(nameA: string, nameB: string): boolean {
  if (!nameA || !nameB) return false;
  if (nameA === nameB) return true;
  if (nameA.includes(nameB) || nameB.includes(nameA)) return true;
  const normA = normalizeCourseMention(nameA);
  const normB = normalizeCourseMention(nameB);
  if (normA && normB && (normA === normB || normA.includes(normB) || normB.includes(normA))) {
    return true;
  }
  return false;
}

export function parseComputerUseIntent(userText: string): ComputerUseIntent {
  const text = userText.trim();

  // 1. 记事本原型意图
  const isNotepad = /(记事本|notepad)/i.test(text);
  const isNotepadAction = /(computer\s*use|自动化|ui\s*automation|输入|写入|打字|读回|校验|测试|操作)/i.test(text);

  if (isNotepad && isNotepadAction) {
    let customText: string | undefined;
    const quoteMatch = text.match(/[「“"']([^」”"']+)[」”"']/);
    if (quoteMatch && quoteMatch[1].trim()) {
      customText = quoteMatch[1].trim();
    }
    const isSlow = /(慢速|慢点|延迟|长延时|测试停止|主动停止|点击停止|停止|切换窗口|切窗)/i.test(text);

    return {
      matched: true,
      targetApp: 'notepad',
      testText: customText,
      stepDelayMs: isSlow ? 1500 : undefined,
    };
  }

  const isSlow = /(慢速|慢点|延迟|长延时|测试停止|主动停止|点击停止|停止)/i.test(text);

  // 2. Personal Hub 全站业务板块 Computer Use 意图识别

  // 2.1 系统设置 (SettingsPage)
  if (/(设置|系统设置|偏好|外观|主题|颜色模式|深色模式|浅色模式)/i.test(text)) {
    const isReadOnlyTheme =
      /(查看|只查看|查询|看一下|当前).*主题|主题.*(是什么|当前|查看|只看)/i.test(text) &&
      !/(切换|设为|改|深色|浅色|暗色|护眼)/i.test(text);

    if (isReadOnlyTheme) {
      return {
        matched: true,
        targetApp: 'in_app',
        page: 'settings',
        action: 'view_theme_preference',
        isReadOnly: true,
        targetSummary: '系统偏好设置 · 界面外观模式',
        changeDetails: '只读查看当前系统外观主题',
        impactScope: '界面查看（无持久化改动，零改动风险）',
        payload: {},
        stepDelayMs: isSlow ? 1200 : 200,
      };
    }

    const isDark = /(深色|dark|暗色|护眼)/i.test(text);
    return {
      matched: true,
      targetApp: 'in_app',
      page: 'settings',
      action: 'update_theme_preference',
      isReadOnly: false,
      targetSummary: '系统偏好设置 · 界面外观模式',
      changeDetails: `将全局颜色模式切换为「${isDark ? '深色模式 (dark)' : '浅色模式 (light)'}」并持久化`,
      impactScope: 'Personal Hub 全站界面显示外观（即时生效且永久保存）',
      payload: { theme: isDark ? 'dark' : 'light' },
      stepDelayMs: isSlow ? 3000 : 200,
    };
  }

  // 2.2 AI 助手 (ChatPage)
  if (/(ai\s*助手|会话|切换模型|切换到|换成.*模型|新建会话|图片附件|附件预览|图片上传)/i.test(text)) {
    let targetModel = 'deepseek-flash';
    if (/(deepseek-chat|chat)/i.test(text)) targetModel = 'deepseek-chat';
    else if (/(gpt-4o-mini|openai)/i.test(text)) targetModel = 'gpt-4o-mini';

    const isSwitchModelOnly =
      /(切换到|切换模型|换成.*模型)\s*([a-zA-Z0-9_.-]+)?/i.test(text) &&
      !/(新建会话|重置会话|上传图片|挂载附件|图片附件)/i.test(text);

    if (isSwitchModelOnly) {
      return {
        matched: true,
        targetApp: 'in_app',
        page: 'chat',
        action: 'switch_model_only',
        isReadOnly: false,
        targetSummary: 'AI 助手 · 切换激活模型',
        changeDetails: `切换当前激活模型为「${targetModel}」，严格保留当前会话记录、草稿与已挂载附件`,
        impactScope: '仅切换激活模型状态，当前会话记录与输入草稿完全保留',
        payload: { model: targetModel, keepSession: true },
        stepDelayMs: isSlow ? 1200 : 200,
      };
    }

    let customImgName = 'user-specified-test.png';
    const quoteMatch = text.match(/[「“"']([^」”"']+\.(png|jpg|jpeg|webp))[」”"']/i);
    if (quoteMatch) {
      customImgName = quoteMatch[1];
    }

    return {
      matched: true,
      targetApp: 'in_app',
      page: 'chat',
      action: 'new_session_and_attach_image',
      isReadOnly: false,
      targetSummary: 'AI 助手 · 对话环境与附件管理',
      changeDetails: `重置为全新空白会话，切换激活模型至「${targetModel}」，并挂载用户指定图片「${customImgName}」至输入区`,
      impactScope: '当前 AI 助手的草稿输入区与已挂载附件状态',
      payload: { model: targetModel, imageName: customImgName },
      stepDelayMs: isSlow ? 1200 : 200,
    };
  }

  // 2.3 总览 (DashboardPage) - 只读链路
  if (/(总览|仪表盘|今天的课程|今日课表|今天.*待办|今日待办|查看今日|打开指定条目)/i.test(text)) {
    return {
      matched: true,
      targetApp: 'in_app',
      page: 'overview',
      action: 'view_today_schedule_and_task_detail',
      isReadOnly: true, // 只读直接执行
      targetSummary: '总览 · 今日课程排期与重点待办',
      changeDetails: '只读查看今日排课与待办列表，并展开指定条目的详情面板',
      impactScope: '界面查看与详情抽屉展开（无持久化改动，零改动风险）',
      stepDelayMs: isSlow ? 1200 : 200,
    };
  }

  // 2.4 待办与项目 (TasksPage) - Computer Use 界面操作链路
  const isTaskStatusUpdate = /(?:标为完成|标记为完成|标记完成|设为完成|勾选完成|完成状态)/i.test(text);
  const hasTaskKeyword = /(待办|任务)/i.test(text);
  const hasTaskCuContext = /(页面|核对|详情|停止|截止日期|完成状态|重新打开|界面|自动化|computer\s*use)/i.test(text);
  const isTaskQuery = /(查询|查一下|查看|看一下|列出|有哪些|想要查询)/i.test(text);

  if ((hasTaskKeyword && hasTaskCuContext && !isTaskQuery) || isTaskStatusUpdate) {
    let customTitle: string | undefined;
    const quoteMatch = text.match(/[「“"']([^」”"']+)[」”"']/);
    if (quoteMatch && quoteMatch[1].trim()) {
      customTitle = quoteMatch[1].trim();
    } else {
      const verbMatch = text.match(/(?:把|将)\s*([^\s,，。]+?)\s*(?:标为完成|标记为完成|标记完成|设为完成|勾选完成)/);
      if (verbMatch && verbMatch[1].trim()) {
        customTitle = verbMatch[1].trim();
      } else {
        const titleMatch = text.match(/(?:新建|创建|新增)?(?:一条)?(?:待办|任务)(?:事项)?[：:\s]*([^\s,，。]+)/);
        if (titleMatch && titleMatch[1].trim()) {
          const candidate = titleMatch[1].trim();
          if (!/(?:页面|核对|详情|停止|截止日期)/.test(candidate)) {
            customTitle = candidate;
          }
        }
      }
    }
    const finalTitle = customTitle || '交实验报告';

    if (isTaskStatusUpdate) {
      return {
        matched: true,
        targetApp: 'in_app',
        page: 'tasks',
        action: 'update_task_status',
        isReadOnly: false,
        targetSummary: `待办与项目 · 更新任务完成状态「${finalTitle}」`,
        changeDetails: `定位待办事项「${finalTitle}」，将其状态更新为「已完成 (done)」，严格保留原截止日期与总待办数不变`,
        impactScope: `仅更新待办「${finalTitle}」的状态属性，总待办数与截止日期保持原样`,
        payload: {
          title: finalTitle,
          status: 'done',
          keepDueDate: true,
        },
        stepDelayMs: isSlow ? 1200 : 200,
      };
    }

    let dueDate: string | undefined;
    const dateMatch = text.match(/(\d{4}-\d{2}-\d{2})/);
    if (dateMatch) {
      dueDate = dateMatch[1];
    } else if (/下周/.test(text)) {
      const nextWeekDate = new Date(Date.now() + 7 * 86400000);
      dueDate = getLocalIsoDate(nextWeekDate);
    }

    return {
      matched: true,
      targetApp: 'in_app',
      page: 'tasks',
      action: 'create_or_update_task',
      isReadOnly: false,
      targetSummary: '待办与项目 · 任务创建与状态调整',
      changeDetails: `新建待办事项「${finalTitle}」${dueDate ? `，设置截止日期为「${dueDate}」` : ''}并核对详情`,
      impactScope: '个人任务列表与云端同步状态',
      payload: {
        title: finalTitle,
        priority: 'high',
        ...(dueDate ? { dueDate } : {}),
      },
      stepDelayMs: isSlow ? 1200 : 200,
    };
  }

  // 2.5 课表／日历 (SchedulePage) - 查看课程详情（只读链路）与定向调课意图
  const isOpenCourseDetail = /(?:打开|查看|显示)\s*(?:《|「|“|")?([^》」”"\s]+?)(?:》|」|”|")?\s*的?详情/i.test(text);
  if (isOpenCourseDetail) {
    const m = text.match(/(?:打开|查看|显示)\s*(?:《|「|“|")?([^》」”"\s]+?)(?:》|」|”|")?\s*的?详情/i);
    const rawName = m ? m[1].trim() : '';
    const courseName = normalizeCourseMention(rawName) || rawName;
    return {
      matched: true,
      targetApp: 'in_app',
      page: 'schedule',
      action: 'open_course_detail',
      isReadOnly: true,
      targetSummary: `课表与日历 · 查看《${courseName}》课程详情`,
      changeDetails: `定位并打开指定课程「${courseName}」详情卡片并权威核对`,
      impactScope: '只读查看课程详情（无持久化改动，零改动风险）',
      payload: { courseName },
      stepDelayMs: isSlow ? 1200 : 200,
    };
  }

  const isRescheduleAction = /(调课|修改.*(时间|课)|调整.*(时间|课)|改课|改到|换课|移动.*课|调整为|课程.*时间)/i.test(text);
  const isPureQuery = /(查一下|查询|查看|看一下|列出|几节课|有什么课)/i.test(text);
  if (isRescheduleAction && !isPureQuery) {
    const timeMatch = text.match(/(\d{1,2}:\d{2})\s*[-–~至到]\s*(\d{1,2}:\d{2})/);
    let startTime: string | undefined;
    let endTime: string | undefined;

    if (timeMatch) {
      startTime = timeMatch[1];
      endTime = timeMatch[2];
    } else {
      const singleMatch = text.match(/(?:改到|改至|调整为|设置为|换到|移动到|在|从)?\s*(\d{1,2}:\d{2})/);
      startTime = singleMatch ? singleMatch[1] : '10:00';
      endTime = undefined; // 严格留空，由后续根据目标课程原时长精准推算，严禁硬编码！
    }

    let targetCourseName: string | undefined;
    const courseQuoteMatch = text.match(/[《「“"']([^》」”"']+)[》」”"']/);
    if (courseQuoteMatch && courseQuoteMatch[1].trim()) {
      targetCourseName = courseQuoteMatch[1].trim();
    } else {
      const verbMatch = text.match(/(?:找到|定位|查看|搜索|修改|调整|改动|更新)\s*(?:指定周次)?(?:周[一二三四五六日天])?(?:的)?\s*([^\s,，。]+?)(?:的)?(?:课程)?(?:时间|课)/);
      if (verbMatch && verbMatch[1].trim()) {
        targetCourseName = verbMatch[1].trim();
      }
    }
    if (!targetCourseName) {
      const commonCourses = ['现代软件工程', '算法分析与设计', '分布式系统架构', '计算机网络', '操作系统'];
      for (const course of commonCourses) {
        if (text.includes(course)) {
          targetCourseName = course;
          break;
        }
      }
    }
    if (targetCourseName) {
      const cleanName = normalizeCourseMention(targetCourseName);
      if (cleanName) {
        targetCourseName = cleanName;
      }
    }

    let targetWeek: number | undefined;
    const weekMatch = text.match(/第\s*(\d+)\s*周/);
    if (weekMatch) {
      targetWeek = parseInt(weekMatch[1], 10);
    }

    return {
      matched: true,
      targetApp: 'in_app',
      page: 'schedule',
      action: 'reschedule_course_in_app',
      isReadOnly: false,
      targetSummary: '课表与日历 · 单节课次调整',
      changeDetails: `定位指定周次课程${targetCourseName ? `「${targetCourseName}」` : ''}，修改上课开始时段为「${startTime}」${endTime ? ` - 「${endTime}」` : '（按原课时长顺延推算）'}并重新保存`,
      impactScope: '当前学期课表排期与日历视图',
      payload: {
        courseName: targetCourseName || undefined,
        weekNumber: targetWeek ?? undefined,
        startTime,
        endTime,
      },
      stepDelayMs: isSlow ? 1200 : 200,
    };
  }

  // 2.6 自动化规则 (AutomationsPage)
  if (/(自动化|规则|启停|预览效果|日报规则|晨报规则)/i.test(text)) {
    const isPreviewOnly =
      /(预览.*(?:日报|晨报|自动化)?规则|查看.*(?:日报|晨报|自动化)?规则.*预览|预览效果)/i.test(text) &&
      !/(创建|编辑|修改|启用|停用|关闭|开启|配置|保存|更新)/i.test(text);

    if (isPreviewOnly) {
      return {
        matched: true,
        targetApp: 'in_app',
        page: 'automations',
        action: 'preview_automation_rule',
        isReadOnly: true,
        targetSummary: '自动化规则 · 规则效果预览',
        changeDetails: '只读预览自动化晨报/日报规则聚合效果，严格保持规则配置与状态不变',
        impactScope: '只读预览（无持久化改动，零改动风险）',
        payload: {},
        stepDelayMs: isSlow ? 1200 : 200,
      };
    }

    const timeMatch = text.match(/(\d{1,2}:\d{2})/);
    const sendTime = timeMatch ? timeMatch[1] : undefined;
    const emailMatch = text.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
    const recipientEmail = emailMatch ? emailMatch[1] : undefined;
    const isEnable = !/(停用|关闭|禁用)/i.test(text);

    const changeDetailsParts: string[] = [];
    if (sendTime) changeDetailsParts.push(`调整自动化规则触发时间为「${sendTime}」`);
    if (recipientEmail) changeDetailsParts.push(`配置收件邮箱为「${recipientEmail}」`);
    changeDetailsParts.push('完成执行预览');
    changeDetailsParts.push(`切换为「${isEnable ? '启用' : '停用'}」状态`);

    return {
      matched: true,
      targetApp: 'in_app',
      page: 'automations',
      action: 'configure_automation_rule',
      isReadOnly: false,
      targetSummary: '自动化规则 · 规则配置与启停切换',
      changeDetails: `${changeDetailsParts.join('，')}`,
      impactScope: '后台定时晨报/通知调度器配置',
      payload: {
        ...(sendTime ? { sendTime } : {}),
        enabled: isEnable,
        ...(recipientEmail ? { recipientEmail } : {}),
      },
      stepDelayMs: isSlow ? 1200 : 200,
    };
  }

  // 2.7 健康记录 (HealthPage)
  if (/(健康|训练记录|新增训练|编辑训练|心率|跑步|运动|夜跑|晨跑)/i.test(text)) {
    let customTitle: string | undefined;
    const quoteMatch = text.match(/[「“"']([^」”"']+)[」”"']/);
    if (quoteMatch && quoteMatch[1].trim()) {
      customTitle = quoteMatch[1].trim();
    } else {
      if (/夜跑/.test(text)) customTitle = '夜跑 20 分钟';
      else if (/晨跑/.test(text)) customTitle = '晨跑 10 分钟';
      else {
        const titleMatch = text.match(/(?:新增|记录|添加)?(?:一条)?([^\s,，。]+?(?:跑步|训练|骑行|游泳|健身|运动))/);
        if (titleMatch && titleMatch[1].trim()) {
          customTitle = titleMatch[1].trim();
        }
      }
    }

    let sportType = 'running';
    if (/骑行|单车|自行车/.test(text)) sportType = 'cycling';
    else if (/游泳/.test(text)) sportType = 'swimming';
    else if (/健走|散步|步行/.test(text)) sportType = 'walking';
    else if (/力量|健身|举重/.test(text)) sportType = 'strength';

    // 严禁硬编码 28.5！严格从用户输入提取实际时长
    let durationMin: string | undefined;
    const durMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:分钟|min|mins|分)/i);
    if (durMatch) {
      durationMin = durMatch[1];
    }

    // 严禁硬编码历史日期！严格从输入提取指定日期，若未指定留空
    let customDate: string | undefined;
    const dateMatch = text.match(/(\d{4}-\d{2}-\d{2})/);
    if (dateMatch) {
      customDate = dateMatch[1];
    }

    const changeDetailsParts: string[] = [
      `新增训练记录${customTitle ? `「${customTitle}」` : ''}`,
    ];
    if (durationMin) changeDetailsParts.push(`时长「${durationMin} 分钟」`);
    if (customDate) changeDetailsParts.push(`日期「${customDate}」`);
    changeDetailsParts.push('保存入库并核对');

    return {
      matched: true,
      targetApp: 'in_app',
      page: 'health',
      action: 'record_workout',
      isReadOnly: false,
      targetSummary: '健康记录 · 运动训练数据录入',
      changeDetails: changeDetailsParts.join('，'),
      impactScope: '个人健康历史记录与近期负荷趋势分析',
      payload: {
        title: customTitle || '运动训练记录',
        sportType,
        ...(durationMin ? { durationMin } : {}),
        ...(customDate ? { date: customDate } : {}),
      },
      stepDelayMs: isSlow ? 1200 : 200,
    };
  }


  return {
    matched: false,
    targetApp: 'notepad',
  };
}

export function buildComputerUsePromptMessage(
  windows: NotepadWindowItem[],
  testText: string
): string {
  if (windows.length === 0) {
    return (
      `已就绪 Windows Computer Use 原型（记事本自动化）。\n\n` +
      `拟输入测试文本：「${testText}」\n\n` +
      `当前系统中暂未检测到已打开的记事本窗口。请在下方卡片中点击「启动新记事本」或在 Windows 中打开记事本后点击「刷新窗口」，随后手动选定目标窗口并开始操作。`
    );
  }

  const windowDesc = windows
    .map(
      (w, i) =>
        `${i + 1}. 「${w.title || '无标题'}」 (PID: ${w.pid}, HWND: ${w.hwnd})${
          w.is_active ? ' [当前前台]' : ''
        }`
    )
    .join('\n');

  return (
    `已检测到系统中打开的记事本窗口（共 ${windows.length} 个）：\n\n` +
    `${windowDesc}\n\n` +
    `拟输入测试文本：「${testText}」\n\n` +
    `【安全防护基线】：\n` +
    `1. 操作严格限定在您选定的目标窗口内，绝不波及其他窗口；\n` +
    `2. 前台窗口安全屏障：输入前与每一步均由 Rust 层校验前台窗口，若发生切窗立即在 Rust 层阻断；\n` +
    `3. 停止控制：支持点击下方停止按钮随时中止后续步骤；\n` +
    `4. 权威读回：输入完成后通过 UI Automation 严格全量读回并校验文本一致性。`
  );
}
