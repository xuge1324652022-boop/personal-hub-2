import { useTaskStore } from '../tasks/taskStore';
import { useAuthStore } from '../auth/authStore';
import { useModuleRegistryStore } from '@/modules/moduleRegistryStore';
import { addDaysIso, getLocalIsoDate } from '@/shared/dateTime';
import { executeTaskList, formatTaskListMessage } from './taskToolsService';

const priorityRank = { urgent: 0, high: 1, medium: 2, low: 3 };

// Only the current user's plain-text command can enter this path. Never parse
// model output, attachments or history as an instruction to write.
export function directTaskReply(raw: string, userId: string | null): string | undefined {
  if (/[\r\n]/.test(raw.trim())) return;
  const text = raw.trim().replace(/[。！!]+$/, '').trim();
  const query = text.replace(/[？?]$/, '').replace(/^(?:请)?(?:帮我)?/, '');
  const list = /^(?:查一下|查询|查看|看看|列出|显示)?(?:我的|我)?(?:还有哪些|还有多少|有哪些|有多少)?(?:未完成的?|所有的?|紧急的?|今天的?)?(?:待办|任务)(?:事项|清单|列表)?(?:有哪些|还有多少|有多少)?$/.test(query);
  const rank = /^(?:今天|现在)?(?:我)?(?:应该|该)?先做什么$|^(?:把|给|帮我)?(?:我的)?(?:待办|任务)(?:按优先级排序|排个序|排序|先做哪个|怎么安排)$/.test(query);
  const create = text.match(/^(?:请)?(?:帮我|给我)?(?:直接)?(?:添加|新增|新建|创建|加)(?:一个|一条|个)?(紧急|重要|普通|低优先级)?(?:待办事项|待办|任务)[：:\s]*(.*)$/);
  const complete = text.match(/^(?:请)?(?:帮我)?(?:把|将)(?:待办|任务)[：:\s]*[「“]?(.+?)[」”]?(?:标记为完成|标为完成|标记完成)$/);
  if (!list && !rank && !create && !complete) return;
  if (!useModuleRegistryStore.getState().isModuleEnabled('tasks')) return '待办模块已停用，请先在模块管理中启用。';
  const store = useTaskStore.getState();
  if (!store.isInitialized || store.currentUserId !== userId || (useAuthStore.getState().user?.id ?? null) !== userId) {
    return '待办账号尚未就绪，请稍后重试。';
  }
  const today = getLocalIsoDate();
  if (list || rank) {
    const tasks = store.tasks.filter(t =>
      (query.includes('所有') || t.status !== 'done') &&
      (!query.includes('紧急') || t.priority === 'urgent') &&
      (rank || !query.includes('今天') || t.dueDate === today));
    if (rank) tasks.sort((a,b) => {
      const bucket = (date?: string) => !date ? 3 : date < today ? 0 : date === today ? 1 : 2;
      return bucket(a.dueDate) - bucket(b.dueDate) ||
        priorityRank[a.priority] - priorityRank[b.priority] ||
        (a.dueDate ?? '').localeCompare(b.dueDate ?? '');
    });
    const result = executeTaskList({limit: rank ? 5 : 30}, userId, { ...store, tasks });
    const first = result.tasks[0];
    const lead = rank && first ? '建议先做「' + first.title + '」。按逾期、今日到期、后续截止和优先级排序。\n\n' : '';
    return lead + formatTaskListMessage(result);
  }

  if (/[？?，,；;。！!、]|如果|假如|要是|除非|先别|不要|不用|暂不|先不|预览|草稿|确认后|是否|能否|然后|并且|同时|批量|多个|分别|再加|没课|有空|无课|没有课|的话|等我|示例|例子|怎么|如何|可不可以|可以吗|好吗|行吗|需要吗|吗$|能不能|可否|先问|未确认|不要执行|不执行|暂时|前提|若|不保存|别保存|先确认|之前先|只要|只做|先给我|请先|别加|条件|等到|[\n\r]/.test(text)) return;
  try {
    if (complete) {
      const title = complete[1].trim();
      const hits = store.tasks.filter(t => t.title === title && t.status !== 'done');
      if (hits.length !== 1) return hits.length ? '有多条同名待办，请补充截止日期。' : '未找到标题完全匹配的未完成待办，未做修改。';
      store.updateTask(hits[0].id, {status:'done'});
      return useTaskStore.getState().tasks.some(t => t.id === hits[0].id && t.status === 'done')
        ? '已在本机将「' + title + '」标记为完成。' : '未能确认完成状态，请检查待办列表。';
    }
    if (!create) return;
    const titleText = create[2].trim();
    if (!titleText) return '待办标题是什么？';
    if (!/[：:\s]/.test(text) && !/^(?:今天|明天|后天)/.test(titleText) && !/(?:一个|一条|个)(?:紧急|重要|普通|低优先级)?待办/.test(text)) return;
    if (/^(?:列表|清单|模板|功能|模块|页面|接口|按钮|管理)|[0-9一二三四五六七八九十两]+(?:个|条)待办|提醒|每周|每天|重复|定时|下周|周[一二三四五六日天]|星期|月\d|[0-9]点|\d[:：]\d|上午|下午|晚上/.test(titleText)) return;
    const date = /^(今天|明天|后天)\s*/.exec(titleText);
    const title = titleText.slice(date?.[0].length ?? 0).trim().replace(/^[：:]\s*/, '');
    if (!title || title.length > 100 || /今天|明天|后天|截止|\d{4}-\d/.test(title)) return;
    const dueDate = date ? addDaysIso(today, ['今天','明天','后天'].indexOf(date[1])) : undefined;
    const priority = create[1] === '紧急' ? 'urgent' : create[1] === '重要' ? 'high' : create[1] === '低优先级' ? 'low' : 'medium';
    if (store.tasks.some(t => t.status !== 'done' && t.title === title && t.dueDate === dueDate)) {
      return '已存在同名、同截止日期的待办「' + title + '」，未重复创建。';
    }
    const saved = store.addTask({ title, dueDate, priority, source:'ai' });
    const verified = useTaskStore.getState().tasks.some(t => t.id === saved.id && t.title === title && t.dueDate === dueDate);
    if (!verified) return '未能核实写入结果，请检查待办列表。';
    return '已在本机添加待办「' + title + '」' + (dueDate ? '，截止日期为 ' + dueDate : '') + '。';
  } catch {
    return '待办操作未能确认，请检查本机存储和待办列表。';
  }
}
