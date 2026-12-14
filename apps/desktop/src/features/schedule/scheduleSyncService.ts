/** 通过 Supabase 同步课表和学期，保持调课版本检查与兼容行为。 */

import { formatCloudReadError, withCloudRequestDeadline } from '../auth/cloudRequestDeadline';
import { SupabaseClient } from '@supabase/supabase-js';
import { getSupabase } from '../auth/supabaseClient';
import {
  Course,
  CourseSchema,
  SemesterConfig,
  SemesterConfigSchema,
  validateSemesterFields,
} from './types';

// 乐观锁版本参数的降级缓存：仅在云端明确返回 PGRST202（00010 迁移未应用）时置位。
// 进程内缓存避免每次调课都多打一次注定失败的请求；迁移应用后重启应用即可恢复带版本提交。
let rescheduleVersionGuardUnsupported = false;

function isPgrst202(err: { code?: string; message?: string } | null | undefined): boolean {
  // 只认 PostgREST 错误码，不匹配错误文案：文案匹配会把其他 404/网络错误误判为
  // 「云端未升级」，从而静默旁路乐观锁
  return err?.code === 'PGRST202';
}

// Supabase public.courses 表行结构定义 (包含 description 与 semester_id)
export interface CourseRow {
  id: string;
  user_id: string;
  semester_id?: string | null;
  name: string;
  teacher?: string | null;
  classroom?: string | null;
  day_of_week: number;
  start_time: string;
  end_time: string;
  weeks: number[];
  week_type: 'all' | 'odd' | 'even';
  color?: string | null;
  description?: string | null;
  created_at: string;
  updated_at: string;
}

// Supabase public.semesters 表行结构定义
export interface SemesterRow {
  id: string;
  user_id: string;
  name: string;
  start_date: string;
  total_weeks: number;
  timezone: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

// 契约转换：CourseRow -> Course 实体
export function toCourseEntity(row: CourseRow): Course {
  const entity: Course = {
    id: row.id,
    userId: row.user_id,
    semesterId: row.semester_id || undefined,
    name: row.name,
    teacher: row.teacher || undefined,
    classroom: row.classroom || undefined,
    dayOfWeek: row.day_of_week,
    startTime: row.start_time.slice(0, 5), // 截取 HH:mm
    endTime: row.end_time.slice(0, 5),
    weeks: Array.isArray(row.weeks) ? row.weeks : [1],
    weekType: row.week_type || 'all',
    color: row.color || undefined,
    description: row.description || undefined, // 完整保留课程备注
    source: 'import',
    version: 1,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
  };

  const parsed = CourseSchema.safeParse(entity);
  if (!parsed.success) {
    throw new Error(`云端课程数据契约解析失败 [ID: ${row.id}]: ${parsed.error.message}`);
  }
  return parsed.data;
}

// 契约转换：Course 实体 -> CourseRow 格式
export function toCourseRow(course: Course, userId: string): Omit<CourseRow, 'created_at' | 'updated_at'> {
  return {
    id: course.id,
    user_id: userId,
    semester_id: course.semesterId || null,
    name: course.name,
    teacher: course.teacher || null,
    classroom: course.classroom || null,
    day_of_week: course.dayOfWeek,
    start_time: `${course.startTime}:00`,
    end_time: `${course.endTime}:00`,
    weeks: course.weeks,
    week_type: course.weekType,
    color: course.color || null,
    description: course.description || null, // 完整写入备注
  };
}

export class ScheduleSyncService {
  /**
   * 同步学期配置到云端 semesters 表
   * 核心防线：严格校验落库结果，失败时抛出错误，中止课表草稿清空
   */
  static async syncSemesterConfig(
    userId: string,
    semester: SemesterConfig,
    clientOverride?: SupabaseClient | null
  ): Promise<string> {
    const supabase = clientOverride || getSupabase();
    if (!supabase) {
      throw new Error('未配置 Supabase 客户端，无法同步学期配置');
    }

    const validation = validateSemesterFields({
      name: semester.name,
      startDate: semester.startDate,
      totalWeeks: semester.totalWeeks,
    });
    if (!validation.valid) {
      throw new Error(
        validation.errors.startDate ||
          validation.errors.name ||
          validation.errors.totalWeeks ||
          '学期配置无效，请先补齐第一周周一日期后再提交'
      );
    }

    const row = {
      id: semester.id,
      user_id: userId,
      name: validation.normalizedName,
      start_date: validation.normalizedStartDate,
      total_weeks: semester.totalWeeks || 20,
      timezone: semester.timezone,
      is_active: true,
      updated_at: new Date().toISOString(),
    };

    const { data, error } = await supabase
      .from('semesters')
      .upsert([row], { onConflict: 'id' })
      .select('id');

    if (error) {
      console.error('[ScheduleSyncService] 同步学期配置失败:', error);
      throw new Error(`云端学期配置持久化失败: [${(error as any).code || 'ERROR'}] ${error.message}`);
    }

    if (!data || data.length === 0) {
      throw new Error('学期配置写入云端后受安全策略拦截，影响行数为 0');
    }

    return data[0].id;
  }

  /**
   * 从云端拉取当前用户的活跃学期配置
   */
  static async fetchRemoteSemesterConfig(
    userId: string,
    clientOverride?: SupabaseClient | null
  ): Promise<SemesterConfig | null> {
    const supabase = clientOverride || getSupabase();
    if (!supabase) return null;

    const { data, error, status } = await withCloudRequestDeadline(async (signal) => {
      const query = supabase
        .from('semesters')
        .select('*')
        .eq('user_id', userId)
        .eq('is_active', true)
        .order('updated_at', { ascending: false })
        .limit(1);
      query.abortSignal?.(signal);
      return await query;
    }, '课表学期读取超时，本地记录已保留。');
    if (error) throw new Error(formatCloudReadError(error, '拉取云端学期配置失败', status));
    if (!data || data.length === 0) return null;

    const row = data[0] as SemesterRow;
    const parsed = SemesterConfigSchema.safeParse({
      id: row.id,
      userId: row.user_id,
      name: row.name,
      startDate: row.start_date,
      totalWeeks: row.total_weeks,
      timezone: row.timezone,
      isActive: row.is_active,
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
    });

    return parsed.success ? parsed.data : null;
  }

  /**
   * 从云端拉取当前用户的权威课程列表
   */
  static async fetchRemoteCourses(
    userId: string,
    clientOverride?: SupabaseClient | null
  ): Promise<Course[]> {
    const supabase = clientOverride || getSupabase();
    if (!supabase) return [];

    const { data, error, status } = await withCloudRequestDeadline(async (signal) => {
      const query = supabase
        .from('courses')
        .select('*')
        .eq('user_id', userId)
        .order('day_of_week', { ascending: true });
      query.abortSignal?.(signal);
      return await query;
    }, '云端课表读取超时，本地记录已保留。');

    if (error) {
      console.error('[ScheduleSyncService] 拉取云端课程失败:', error);
      throw new Error(formatCloudReadError(error, '拉取云端课程失败', status));
    }

    if (!data || !Array.isArray(data)) return [];
    return data.map((row) => toCourseEntity(row as CourseRow));
  }

  /**
   * 向云端创建新课程
   * 严禁任何降级删除 description / semester_id 的假成功逻辑！缺字段或策略拒绝必须真实报错
   */
  static async createRemoteCourse(
    course: Course,
    userId: string,
    clientOverride?: SupabaseClient | null
  ): Promise<boolean> {
    const supabase = clientOverride || getSupabase();
    if (!supabase) return false;

    const row = toCourseRow(course, userId);

    const { data, error } = await supabase
      .from('courses')
      .insert([row])
      .select('id');

    if (error) {
      console.error('[ScheduleSyncService] 云端创建课程失败:', error);
      if (
        (error as any).code === '23505' ||
        (typeof error.message === 'string' && error.message.toLowerCase().includes('duplicate key'))
      ) {
        const err = new Error(`主键约束冲突: ${error.message}`);
        (err as any).code = '23505';
        throw err;
      }
      const err = new Error(`云端写入课程失败: [${(error as any).code || 'ERROR'}] ${error.message}`);
      (err as any).code = (error as any).code;
      throw err;
    }

    return Boolean(data && data.length > 0);
  }

  /**
   * 向云端更新已有课程（严格校验影响行数 > 0）
   */
  static async updateRemoteCourse(
    course: Course,
    userId: string,
    clientOverride?: SupabaseClient | null
  ): Promise<boolean> {
    const supabase = clientOverride || getSupabase();
    if (!supabase) return false;

    const row = toCourseRow(course, userId);

    const { data, error } = await supabase
      .from('courses')
      .update(row)
      .eq('id', course.id)
      .eq('user_id', userId)
      .select('id');

    if (error) {
      console.error('[ScheduleSyncService] 云端更新课程失败:', error);
      const err = new Error(`云端更新课程失败: [${(error as any).code || 'ERROR'}] ${error.message}`);
      (err as any).code = (error as any).code;
      throw err;
    }

    return Boolean(data && data.length > 0);
  }

  /**
   * 从云端删除课程（严格校验影响行数 > 0）
   */
  static async deleteRemoteCourse(
    courseId: string,
    userId: string,
    clientOverride?: SupabaseClient | null
  ): Promise<boolean> {
    const supabase = clientOverride || getSupabase();
    if (!supabase) return false;

    const { data, error } = await supabase
      .from('courses')
      .delete()
      .eq('id', courseId)
      .eq('user_id', userId)
      .select('id');

    if (error) {
      console.error('[ScheduleSyncService] 云端删除课程失败:', error);
      return false;
    }

    return Boolean(data && data.length > 0);
  }

  /**
   * 单周/多周调课原子写入 RPC
   * 将原课程周次更新与新调课记录插入放进同一个数据库事务
   * 任一步失败整笔回滚，并保留同一审批请求的幂等重试
   */
  static async rescheduleCourseAtomic(
    params: {
      userId: string;
      sourceCourseId: string;
      sourceUpdatedWeeks: number[];
      movedCourse: Course | null;
      sourceCourse?: Course | null;
    },
    clientOverride?: SupabaseClient | null
  ): Promise<{ success: boolean; error?: string }> {
    const supabase = clientOverride || getSupabase();
    if (!supabase) {
      return { success: false, error: '未配置 Supabase 客户端，无法提交云端调课事务' };
    }

    try {
      // P1 问题 4 修复：原位调课（movedCourse 为空）时，将 updatedSourceCourse 完整实体（含新星期、时段、教室）传入 RPC
      const targetPayloadCourse = params.movedCourse || params.sourceCourse;
      const movedPayload = targetPayloadCourse
        ? toCourseRow(targetPayloadCourse, params.userId)
        : null;

      // 乐观锁：默认携带客户端所见版本提交。只有当云端明确返回 PGRST202
      // （函数签名不含该参数，即 00010 迁移未应用）时才降级为旧参数形态并缓存降级结果；
      // 匿名探测/其他网络错误不触发降级，避免迁移后乐观锁被静默旁路。
      let versionGuardUnsupported = rescheduleVersionGuardUnsupported;
      const baseArgs: Record<string, unknown> = {
        p_source_course_id: params.sourceCourseId,
        p_source_updated_weeks: params.sourceUpdatedWeeks,
        p_moved_course: movedPayload,
        p_user_id: params.userId,
      };
      const withVersionArgs: Record<string, unknown> = {
        ...baseArgs,
        p_expected_source_version: params.sourceCourse?.version ?? null,
      };

      let { error } = versionGuardUnsupported
        ? await supabase.rpc('reschedule_course_atomic', baseArgs)
        : await supabase.rpc('reschedule_course_atomic', withVersionArgs);

      if (error && isPgrst202(error)) {
        versionGuardUnsupported = true;
        rescheduleVersionGuardUnsupported = true;
        const retry = await supabase.rpc('reschedule_course_atomic', baseArgs);
        error = retry.error;
      }

      if (error) {
        console.error('[ScheduleSyncService] 调课原子事务执行失败:', error);
        return {
          success: false,
          error: error.message || '调课事务执行失败已全量回滚',
        };
      }

      return { success: true };
    } catch (err: any) {
      console.error('[ScheduleSyncService] 调课原子事务通信异常:', err);
      return {
        success: false,
        error: err.message || '网络通信异常，调课事务未提交',
      };
    }
  }

  /**
   * 双向同步课表草稿与权威快照
   * 返回 successfullyPushedMap 以供精确版本回执核验，绝不误清飞行期间新修改或新导入的草稿
   */
  static async syncCourses(
    userId: string,
    draftCourses: Course[],
    semesterConfig?: SemesterConfig,
    clientOverride?: SupabaseClient | null
  ): Promise<{
    success: boolean;
    syncedCourses: Course[];
    remainingDrafts: Course[];
    successfullyPushedMap: Map<string, string>; // courseId -> updatedAt (精确版本核验)
    pushedCount: number;
    error?: string;
  }> {
    const supabase = clientOverride || getSupabase();
    if (!supabase) {
      return {
        success: false,
        syncedCourses: [],
        remainingDrafts: draftCourses,
        successfullyPushedMap: new Map(),
        pushedCount: 0,
        error: '云端凭据未配置，保持本地草稿模式',
      };
    }

    try {
      // 1. 同步学期配置到云端
      // 核心防线：若提供了学期配置，必须成功持久化！学期写入失败时立即中止并保留全部课表草稿
      let confirmedSemesterId: string | null = null;
      if (semesterConfig) {
        try {
          confirmedSemesterId = await this.syncSemesterConfig(userId, semesterConfig, supabase);
        } catch (semErr: any) {
          console.error('[ScheduleSyncService] 学期写入失败，中止课表提交并完整保留草稿:', semErr);
          return {
            success: false,
            syncedCourses: [],
            remainingDrafts: draftCourses,
            successfullyPushedMap: new Map(),
            pushedCount: 0,
            error: `学期配置写入云端失败: ${semErr.message || '未知错误'}`,
          };
        }
      }

      // 2. 拉取当前云端权威课程
      const remoteCourses = await this.fetchRemoteCourses(userId, supabase);
      const remoteMap = new Map<string, Course>();
      for (const rc of remoteCourses) {
        remoteMap.set(rc.id, rc);
      }

      const remainingDrafts: Course[] = [];
      const successfullyPushedMap = new Map<string, string>();
      let pushedCount = 0;

      // 3. 遍历本地待提交草稿
      for (const draft of draftCourses) {
        const draftWithSemester = confirmedSemesterId
          ? { ...draft, semesterId: confirmedSemesterId }
          : draft;

        let pushSuccess = false;

        if (remoteMap.has(draft.id)) {
          // 云端已有记录 -> UPDATE
          try {
            pushSuccess = await this.updateRemoteCourse(draftWithSemester, userId, supabase);
          } catch {
            pushSuccess = false;
          }
          if (pushSuccess) {
            remoteMap.set(draft.id, draftWithSemester);
            successfullyPushedMap.set(draft.id, draft.updatedAt);
          }
        } else {
          // 云端尚无记录 -> INSERT
          try {
            pushSuccess = await this.createRemoteCourse(draftWithSemester, userId, supabase);
            if (pushSuccess) {
              remoteMap.set(draft.id, draftWithSemester);
              successfullyPushedMap.set(draft.id, draft.updatedAt);
            }
          } catch (err: any) {
            // 仅在 23505 主键冲突时转 UPDATE
            if (err.code === '23505') {
              try {
                pushSuccess = await this.updateRemoteCourse(draftWithSemester, userId, supabase);
                if (pushSuccess) {
                  remoteMap.set(draft.id, draftWithSemester);
                  successfullyPushedMap.set(draft.id, draft.updatedAt);
                }
              } catch {
                pushSuccess = false;
              }
            } else {
              pushSuccess = false;
            }
          }
        }

        if (pushSuccess) {
          pushedCount++;
        } else {
          // 写入失败：草稿 100% 保留在未提交中
          remainingDrafts.push(draft);
        }
      }

      const overallSuccess = remainingDrafts.length === 0;

      return {
        success: overallSuccess,
        syncedCourses: Array.from(remoteMap.values()),
        remainingDrafts,
        successfullyPushedMap,
        pushedCount,
        error: overallSuccess ? undefined : `存在 ${remainingDrafts.length} 门课程未能成功写入云端，已完整保留在草稿中`,
      };
    } catch (err: any) {
      console.error('[ScheduleSyncService] 课表同步异常:', err);
      return {
        success: false,
        syncedCourses: [],
        remainingDrafts: draftCourses,
        successfullyPushedMap: new Map(),
        pushedCount: 0,
        error: err.message || '网络连接失败',
      };
    }
  }
}
