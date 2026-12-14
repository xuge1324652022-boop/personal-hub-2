/**
 * Supabase Edge Functions / Worker 共享数据库适配器
 * 文件：supabase/functions/_shared/supabaseDatabasePort.ts
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AdvanceStatusOptions,
  AutomationRunStatus,
  AutomationRule,
  ClaimedRunRecord,
  DatabasePort,
  ImmutableDigestPayload,
  ScheduledRunCandidate,
  SweepResult,
  UserContextData,
} from './types.ts';

export class SupabaseDatabasePort implements DatabasePort {
  private client: SupabaseClient;

  constructor(client: SupabaseClient) {
    this.client = client;
  }

  async canDeliverRule(ruleId:string,userId:string,recipient:string): Promise<boolean> {
    const normalized = recipient.trim().toLowerCase();
    if (!normalized) return false;
    const {data,error} = await this.client.from('automation_rules').select('recipient_email')
      .eq('id',ruleId).eq('user_id',userId).eq('enabled',true).maybeSingle();
    if (error) throw new Error('无法复核发信规则');
    if (!data) return false;
    if (data.recipient_email?.trim().toLowerCase() === normalized) return true;
    const extra = await this.client.from('automation_recipients').select('email')
      .eq('user_id',userId).eq('email',normalized).eq('enabled',true).maybeSingle();
    if (extra.error?.code === 'PGRST205' || extra.error?.code === '42P01') return false;
    if (extra.error) throw new Error('无法复核额外收件人状态');
    return !!extra.data;
  }

  async scanEnabledRules(): Promise<AutomationRule[]> {
    const { data, error } = await this.client
      .from('automation_rules')
      .select('*')
      .eq('enabled', true);

    if (error) {
      throw new Error(`[SupabaseDatabasePort] 扫描启用规则数据库故障: ${error.message}`);
    }

    if (!Array.isArray(data)) {
      return [];
    }

    return data.map((row: any) => ({
      id: row.id,
      userId: row.user_id,
      ruleType: row.rule_type || 'daily_digest',
      enabled: Boolean(row.enabled),
      sendTime: (row.send_time || '07:00:00').slice(0, 5),
      timezone: row.timezone || 'Asia/Shanghai',
      recipientEmail: row.recipient_email || '',
      includeSchedule: row.include_schedule ?? true,
      includeTasks: row.include_tasks ?? true,
      aiSummaryEnabled: row.ai_summary_enabled ?? false,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      user_id: row.user_id,
      rule_type: row.rule_type || 'daily_digest',
      send_time: (row.send_time || '07:00:00').slice(0, 5),
      recipient_email: row.recipient_email || '',
      include_schedule: row.include_schedule ?? true,
      include_tasks: row.include_tasks ?? true,
      ai_summary_enabled: row.ai_summary_enabled ?? false,
      created_at: row.created_at,
      updated_at: row.updated_at,
    }));
  }

  async listAdditionalRecipients(userId: string): Promise<string[]> {
    const { data, error } = await this.client
      .from('automation_recipients')
      .select('email')
      .eq('user_id', userId)
      .eq('enabled', true)
      .order('email');
    // Workers may be deployed before the additional-recipient migration.
    if (error?.code === 'PGRST205' || error?.code === '42P01') return [];
    if (error) throw new Error('无法读取已验证的额外晨报收件人');
    return (data ?? []).map((row) => row.email);
  }

  async createScheduledRun(
    candidate: ScheduledRunCandidate
  ): Promise<{ created: boolean; runId?: string }> {
    const { data, error } = await this.client
      .from('automation_runs')
      .insert({
        user_id: candidate.userId,
        rule_id: candidate.ruleId,
        local_date: candidate.localDate,
        kind: candidate.kind,
        ...(candidate.additionalRecipientEmail && { additional_recipient_email: candidate.additionalRecipientEmail }),
        status: 'scheduled',
        attempt_count: 0,
      })
      .select('id')
      .maybeSingle();

    if (error) {
      if (error.code === '23505') {
        return { created: false };
      }
      throw new Error(`[SupabaseDatabasePort] 创建 scheduled 任务失败: ${error.message}`);
    }

    return { created: true, runId: data?.id };
  }

  async claimRun(workerId: string = 'worker-1'): Promise<ClaimedRunRecord | null> {
    const args = { p_worker_id: workerId };
    let { data, error } = await this.client.rpc('claim_automation_delivery', args);
    if (error?.code === 'PGRST202' || error?.code === '42883') {
      ({ data, error } = await this.client.rpc('claim_automation_run', args));
    }

    if (error) {
      throw new Error(`[SupabaseDatabasePort] 领取任务 RPC 执行异常: ${error.message}`);
    }

    if (!data || (Array.isArray(data) && data.length === 0)) {
      return null;
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row || !row.id) return null;

    return {
      id: row.id,
      userId: row.user_id,
      ruleId: row.rule_id,
      localDate: typeof row.local_date === 'string' ? row.local_date : row.local_date.toISOString().split('T')[0],
      kind: row.kind,
      status: 'claimed',
      attemptCount: row.attempt_count,
      leaseToken: row.lease_token,
      leaseExpiresAt: new Date(row.lease_expires_at),
      ...(row.additional_recipient_email && { additionalRecipientEmail: row.additional_recipient_email }),
    };
  }

  async advanceStatus(
    runId: string,
    expectedStatus: AutomationRunStatus,
    newStatus: AutomationRunStatus,
    leaseToken: string,
    options?: AdvanceStatusOptions
  ): Promise<boolean> {
    const { data, error } = await this.client.rpc('advance_automation_run_status', {
      p_run_id: runId,
      p_expected_status: expectedStatus,
      p_new_status: newStatus,
      p_lease_token: leaseToken,
      p_error_message: options?.errorMessage || null,
      p_next_attempt_at: options?.nextAttemptAt ? options.nextAttemptAt.toISOString() : null,
    });

    if (error) {
      console.warn(`[SupabaseDatabasePort] 状态推进 CAS 失败 (${expectedStatus} -> ${newStatus}):`, error);
      return false;
    }

    return Boolean(data);
  }

  async sweepExpired(): Promise<SweepResult> {
    const { data, error } = await this.client.rpc('sweep_expired_automation_runs');

    if (error) {
      throw new Error(`[SupabaseDatabasePort] 租约巡检 RPC 异常: ${error.message}`);
    }

    if (!data) {
      return { uncertainCount: 0, terminalCount: 0 };
    }

    const row = Array.isArray(data) ? data[0] : data;
    return {
      uncertainCount: row?.uncertain_count || 0,
      terminalCount: row?.terminal_count || 0,
    };
  }

  async fetchUserContext(userId: string): Promise<UserContextData> {
    let userEmail = '';
    let emailConfirmed = false;

    const { data: userData, error: userError } = await this.client.auth.admin.getUserById(userId);
    if (userError || !userData?.user) throw new Error('无法核实收件人账号');
    userEmail = userData.user.email || '';
    emailConfirmed = Boolean(userData.user.email_confirmed_at);

    let semester = null;
    const { data: semData, error: semErr } = await this.client
      .from('semesters')
      .select('*')
      .eq('user_id', userId)
      .eq('is_active', true)
      .maybeSingle();

    if (semErr) {
      throw new Error(`[SupabaseDatabasePort] 查询当前学期失败 (userId: ${userId}): ${semErr.message}`);
    }

    if (semData) {
      semester = {
        id: semData.id,
        name: semData.name,
        startDate: semData.start_date,
        endDate: semData.end_date,
        totalWeeks: semData.total_weeks,
      };
    }

    const { data: coursesData, error: coursesErr } = await this.client
      .from('courses')
      .select('*')
      .eq('user_id', userId);

    if (coursesErr) {
      throw new Error(`[SupabaseDatabasePort] 查询课程列表失败 (userId: ${userId}): ${coursesErr.message}`);
    }

    const courses = (coursesData || []).map((c: any) => {
      const startTime = (c.start_time || '').slice(0, 5);
      const endTime = (c.end_time || '').slice(0, 5);
      return {
        id: c.id,
        semesterId: c.semester_id ?? undefined,
        name: c.name,
        teacher: c.teacher ?? undefined,
        classroom: c.classroom ?? undefined,
        dayOfWeek: c.day_of_week,
        startTime,
        endTime,
        startSection: c.start_section || 1,
        sectionCount: c.section_count || 2,
        startWeek: c.start_week || 1,
        endWeek: c.end_week || 20,
        weeks: Array.isArray(c.weeks) ? c.weeks : undefined,
        weekType: c.week_type || 'all',
        description: c.description ?? undefined,
        timeSlot: {
          startTime,
          endTime,
        },
      };
    });

    const { data: tasksData, error: tasksErr } = await this.client
      .from('tasks')
      .select('*')
      .eq('user_id', userId)
      .in('status', ['todo', 'doing']);

    if (tasksErr) {
      throw new Error(`[SupabaseDatabasePort] 查询未完成任务失败 (userId: ${userId}): ${tasksErr.message}`);
    }

    const tasks = (tasksData || []).map((t: any) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      dueDate: t.due_date,
    }));

    return {
      userId,
      userEmail,
      emailConfirmed,
      semester,
      courses,
      tasks: tasks as any,
    };
  }

  async saveRenderedReport(report: {
    runId: string;
    userId: string;
    leaseToken: string;
    payload: ImmutableDigestPayload;
  }): Promise<boolean> {
    const { data, error } = await this.client.rpc('save_automation_report', {
      p_run_id: report.runId,
      p_user_id: report.userId,
      p_lease_token: report.leaseToken,
      p_idempotency_key: report.payload.idempotencyKey,
      p_from_email: report.payload.from,
      p_to_email: report.payload.to,
      p_subject: report.payload.subject,
      p_body_text: report.payload.bodyText,
      p_body_html: report.payload.bodyHtml,
    });

    if (error) {
      console.warn('[SupabaseDatabasePort] 保存日报快照 RPC (save_automation_report) 失败:', error);
      return false;
    }

    return Boolean(data);
  }

  async getRenderedReport(runId: string): Promise<{
    runId: string;
    userId: string;
    payload: ImmutableDigestPayload;
    status: string;
  } | null> {
    const { data, error } = await this.client
      .from('daily_reports')
      .select('*')
      .eq('run_id', runId)
      .maybeSingle();

    if (error) throw new Error('无法读取晨报快照');
    if (!data) return null;

    return {
      runId: data.run_id,
      userId: data.user_id,
      status: data.status,
      payload: {
        idempotencyKey: data.idempotency_key || `phub_digest_${data.run_id}`,
        from: data.from_email || '',
        to: data.to_email || '',
        subject: data.subject,
        bodyText: data.body_text,
        bodyHtml: data.body_html,
      },
    };
  }

  async finalizeSent(
    runId: string,
    leaseToken: string,
    providerMessageId: string
  ): Promise<boolean> {
    const { data, error } = await this.client.rpc('finalize_automation_run_sent', {
      p_run_id: runId,
      p_lease_token: leaseToken,
      p_provider_message_id: providerMessageId,
    });

    if (error) {
      console.warn('[SupabaseDatabasePort] finalizeSent RPC 失败:', error);
      return false;
    }

    return Boolean(data);
  }
}
