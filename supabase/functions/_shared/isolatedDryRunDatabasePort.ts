/**
 * Supabase Edge Functions / Worker 演练隔离数据库适配器
 * 文件：supabase/functions/_shared/isolatedDryRunDatabasePort.ts
 */

import {
  AdvanceStatusOptions,
  AutomationRule,
  AutomationRunStatus,
  ClaimedRunRecord,
  Clock,
  DatabasePort,
  ImmutableDigestPayload,
  ScheduledRunCandidate,
  SweepResult,
  UserContextData,
} from './types.ts';

type DryRunReadPort = Pick<DatabasePort, 'scanEnabledRules' | 'fetchUserContext' | 'listAdditionalRecipients'>;

export class IsolatedDryRunDatabasePort implements DatabasePort {
  private delegateDb: DryRunReadPort;
  private clock: Clock;

  public dryRunRuns = new Map<string, {
    id: string;
    userId: string;
    ruleId: string;
    localDate: string;
    kind: 'daily_digest';
    status: AutomationRunStatus;
    attemptCount: number;
    nextAttemptAt?: Date;
    leaseToken?: string;
    leaseExpiresAt?: Date;
    errorMessage?: string;
    createdAt: Date;
    delayedDispatch?: boolean;
    additionalRecipientEmail?: string;
  }>();

  public dryRunReports = new Map<string, {
    runId: string;
    userId: string;
    payload: ImmutableDigestPayload;
    status: string;
    providerMessageId?: string;
    sentAt?: Date;
  }>();

  private runIdCounter = 1;

  constructor(delegateDb: DryRunReadPort, clock?: Clock) {
    this.delegateDb = delegateDb;
    this.clock = clock || { now: () => new Date() };
  }

  async scanEnabledRules(): Promise<AutomationRule[]> {
    return this.delegateDb.scanEnabledRules();
  }

  async listAdditionalRecipients(userId: string): Promise<string[]> {
    return await this.delegateDb.listAdditionalRecipients?.(userId) ?? [];
  }

  async fetchUserContext(userId: string): Promise<UserContextData> {
    return this.delegateDb.fetchUserContext(userId);
  }

  async createScheduledRun(candidate: ScheduledRunCandidate): Promise<{ created: boolean; runId?: string }> {
    const delivery = candidate.additionalRecipientEmail ?? 'primary';
    const key = [candidate.ruleId, candidate.localDate, candidate.kind, delivery].join(':');
    if (this.dryRunRuns.has(key)) {
      return { created: false, runId: this.dryRunRuns.get(key)!.id };
    }
    const runId = `dryrun-run-${this.runIdCounter++}`;
    this.dryRunRuns.set(key, {
      id: runId,
      userId: candidate.userId,
      ruleId: candidate.ruleId,
      localDate: candidate.localDate,
      kind: candidate.kind,
      status: 'scheduled',
      attemptCount: 0,
      createdAt: this.clock.now(),
      delayedDispatch: candidate.delayedDispatch,
      additionalRecipientEmail: candidate.additionalRecipientEmail,
    });
    return { created: true, runId };
  }

  async claimRun(_workerId?: string): Promise<ClaimedRunRecord | null> {
    const now = this.clock.now();
    for (const [key, run] of this.dryRunRuns.entries()) {
      const isScheduled = run.status === 'scheduled' && run.attemptCount < 3;
      const isRetryable =
        run.status === 'retryable_failed' &&
        run.attemptCount < 3 &&
        (!run.nextAttemptAt || now >= run.nextAttemptAt);
      const isCrashed =
        (run.status === 'claimed' || run.status === 'rendering') &&
        run.attemptCount < 3 &&
        run.leaseExpiresAt !== undefined &&
        now > run.leaseExpiresAt;

      if (isScheduled || isRetryable || isCrashed) {
        run.status = 'claimed';
        run.attemptCount += 1;
        run.leaseToken = `dryrun-lease-${Math.random().toString(36).slice(2, 9)}`;
        run.leaseExpiresAt = new Date(now.getTime() + 5 * 60 * 1000);
        this.dryRunRuns.set(key, run);
        return {
          id: run.id,
          userId: run.userId,
          ruleId: run.ruleId,
          localDate: run.localDate,
          kind: run.kind,
          status: 'claimed',
          attemptCount: run.attemptCount,
          leaseToken: run.leaseToken,
          leaseExpiresAt: run.leaseExpiresAt,
          additionalRecipientEmail: run.additionalRecipientEmail,
        };
      }
    }
    return null;
  }

  async advanceStatus(
    runId: string,
    expectedStatus: AutomationRunStatus,
    newStatus: AutomationRunStatus,
    leaseToken: string,
    options?: AdvanceStatusOptions
  ): Promise<boolean> {
    for (const [key, run] of this.dryRunRuns.entries()) {
      if (run.id === runId && run.status === expectedStatus && run.leaseToken === leaseToken) {
        run.status = newStatus;
        if (options?.errorMessage) run.errorMessage = options.errorMessage;
        if (options?.nextAttemptAt) run.nextAttemptAt = options.nextAttemptAt;
        this.dryRunRuns.set(key, run);
        return true;
      }
    }
    return false;
  }

  async saveRenderedReport(report: {
    runId: string;
    userId: string;
    leaseToken: string;
    payload: ImmutableDigestPayload;
  }): Promise<boolean> {
    if (this.dryRunReports.has(report.runId)) {
      return false;
    }
    this.dryRunReports.set(report.runId, {
      runId: report.runId,
      userId: report.userId,
      payload: report.payload,
      status: 'rendered',
    });
    return true;
  }

  async getRenderedReport(runId: string): Promise<{
    runId: string;
    userId: string;
    payload: ImmutableDigestPayload;
    status: string;
  } | null> {
    const r = this.dryRunReports.get(runId);
    if (!r) return null;
    return {
      runId: r.runId,
      userId: r.userId,
      payload: r.payload,
      status: r.status,
    };
  }

  async finalizeSent(runId: string, leaseToken: string, providerMessageId: string): Promise<boolean> {
    for (const [key, run] of this.dryRunRuns.entries()) {
      if (run.id === runId && run.leaseToken === leaseToken) {
        run.status = 'sent';
        this.dryRunRuns.set(key, run);
        const report = this.dryRunReports.get(runId);
        if (report) {
          report.status = 'sent';
          report.providerMessageId = providerMessageId;
          report.sentAt = this.clock.now();
        }
        return true;
      }
    }
    return false;
  }

  async sweepExpired(): Promise<SweepResult> {
    return { uncertainCount: 0, terminalCount: 0 };
  }
}
