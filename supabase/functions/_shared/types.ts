/**
 * Supabase Edge Functions / Worker 共享纯类型定义
 * 文件：supabase/functions/_shared/types.ts
 */

export interface Clock {
  now(): Date;
}

export type AutomationRunStatus =
  | 'scheduled'
  | 'claimed'
  | 'rendering'
  | 'sending'
  | 'sent'
  | 'retryable_failed'
  | 'failed_terminal'
  | 'uncertain'
  | 'missed';

export interface AutomationRule {
  id: string;
  userId: string;
  ruleType: 'daily_digest';
  enabled: boolean;
  sendTime: string;
  timezone: string;
  recipientEmail: string;
  includeSchedule: boolean;
  includeTasks: boolean;
  aiSummaryEnabled?: boolean;
  createdAt?: string;
  updatedAt?: string;

  user_id?: string;
  rule_type?: 'daily_digest';
  send_time?: string;
  recipient_email?: string;
  include_schedule?: boolean;
  include_tasks?: boolean;
  ai_summary_enabled?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface ScheduledRunCandidate {
  userId: string;
  ruleId: string;
  localDate: string; // YYYY-MM-DD
  kind: 'daily_digest';
  delayedDispatch?: boolean;
  additionalRecipientEmail?: string;
}

export interface ClaimedRunRecord {
  id: string;
  userId: string;
  ruleId: string;
  localDate: string;
  kind: 'daily_digest';
  status: 'claimed';
  attemptCount: number;
  leaseToken: string;
  leaseExpiresAt: Date;
  additionalRecipientEmail?: string;
}

export interface DigestCourseItem {
  name: string;
  teacher?: string;
  classroom?: string;
  startTime: string;
  endTime: string;
  description?: string;
}

export interface DigestTaskItem {
  id: string;
  title: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  dueDate?: string;
  status: 'todo' | 'doing';
}

export interface DigestData {
  userNickname?: string;
  localDate: string; // YYYY-MM-DD
  dayOfWeekName: string; // 如 "周一"
  weekNumber?: number;
  weekType?: 'odd' | 'even';
  courses: DigestCourseItem[];
  tasks: DigestTaskItem[];
  generatedAt: string;
  aiSummary?: string;
  healthSummaryLines?: string[];
}

export interface SemesterConfig {
  id: string;
  name: string;
  startDate: string;
  endDate?: string;
  totalWeeks?: number;
  [key: string]: any;
}

export interface Course {
  id: string;
  name: string;
  teacher?: string;
  classroom?: string;
  dayOfWeek: number;
  startSection?: number;
  sectionCount?: number;
  startWeek?: number;
  endWeek?: number;
  weeks?: number[];
  weekType?: 'all' | 'odd' | 'even';
  startTime?: string;
  endTime?: string;
  description?: string;
  semesterId?: string;
  timeSlot?: {
    startTime: string;
    endTime: string;
  };
  [key: string]: any;
}

export interface Task {
  id: string;
  title: string;
  status: 'todo' | 'doing' | 'done' | 'cancelled';
  priority?: 'low' | 'medium' | 'high' | 'urgent';
  dueDate?: string;
  rawDueDate?: string;
  needsReview?: boolean;
  [key: string]: any;
}

export interface UserContextData {
  userId: string;
  userEmail: string;
  emailConfirmed: boolean;
  semester: SemesterConfig | null;
  courses: Course[];
  tasks: Task[];
}

export interface ImmutableDigestPayload {
  idempotencyKey: string;
  from: string;
  to: string;
  subject: string;
  bodyText: string;
  bodyHtml: string;
}

export interface MailSendResult {
  success: boolean;
  providerMessageId?: string;
  status: 'accepted' | 'uncertain' | 'retryable_failed' | 'failed_terminal';
  errorMessage?: string;
  statusCode?: number;
}

export interface SweepResult {
  uncertainCount: number;
  terminalCount: number;
}

export interface AdvanceStatusOptions {
  errorMessage?: string;
  nextAttemptAt?: Date;
}

export interface DatabasePort {
  scanEnabledRules(): Promise<AutomationRule[]>;
  canDeliverRule?(ruleId:string,userId:string,recipient:string): Promise<boolean>;
  listAdditionalRecipients?(userId: string): Promise<string[]>;
  createScheduledRun(candidate: ScheduledRunCandidate): Promise<{ created: boolean; runId?: string }>;
  claimRun(workerId?: string): Promise<ClaimedRunRecord | null>;
  advanceStatus(
    runId: string,
    expectedStatus: AutomationRunStatus,
    newStatus: AutomationRunStatus,
    leaseToken: string,
    options?: AdvanceStatusOptions
  ): Promise<boolean>;
  sweepExpired(): Promise<SweepResult>;
  fetchUserContext(userId: string): Promise<UserContextData>;
  saveRenderedReport(report: {
    runId: string;
    userId: string;
    leaseToken: string;
    payload: ImmutableDigestPayload;
  }): Promise<boolean>;
  getRenderedReport(runId: string): Promise<{
    runId: string;
    userId: string;
    payload: ImmutableDigestPayload;
    status: string;
  } | null>;
  finalizeSent(runId: string, leaseToken: string, providerMessageId: string): Promise<boolean>;
}

export interface MailSendOptions {
  userId?: string;
  signal?: AbortSignal;
}

export interface MailPort {
  send(payload: ImmutableDigestPayload, options?: MailSendOptions): Promise<MailSendResult>;
}

export interface DispatchTickOptions {
  signal?: AbortSignal;
}

export interface DispatchTickResult {
  scannedRules: number;
  scheduledRuns: number;
  claimedRuns: number;
  sentRuns: number;
  dryRunRuns: number;
  uncertainRuns: number;
  failedTerminalRuns: number;
  retryableRuns: number;
  sweptUncertain: number;
  sweptTerminal: number;
  missedRuns: number;
  errors: string[];
}
