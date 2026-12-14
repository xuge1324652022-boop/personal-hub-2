/**
 * Supabase Edge Functions / Worker 调度器核心实现
 * 文件：supabase/functions/_shared/automationDispatcher.ts
 */

import {
  Clock,
  DatabasePort,
  DispatchTickOptions,
  DispatchTickResult,
  ImmutableDigestPayload,
  MailPort,
  ScheduledRunCandidate,
} from './types.ts';
import { IsolatedDryRunDatabasePort } from './isolatedDryRunDatabasePort.ts';
import {
  getLocalIsoDate,
  getLocalTimeString,
} from './timezoneService.ts';
import {
  aggregateDigestData,
  renderDeterministicDigest,
} from './digestRenderer.ts';

export interface DispatcherOptions {
  clock?: Clock;
  db: DatabasePort;
  mailer: MailPort;
  defaultFromEmail?: string;
  fromEmailForUser?: (userId: string) => string | undefined;
  maxAttempts?: number;
  dryRun?: boolean;
}

export class AutomationDispatcher {
  private clock: Clock;
  private db: DatabasePort;
  private mailer: MailPort;
  private defaultFromEmail: string;
  private fromEmailForUser?: (userId: string) => string | undefined;
  private maxAttempts: number;
  public isDryRun: boolean;

  constructor(options: DispatcherOptions) {
    this.clock = options.clock || { now: () => new Date() };
    this.db = options.db;
    this.mailer = options.mailer;
    this.defaultFromEmail = options.defaultFromEmail || 'Personal Hub <onboarding@resend.dev>';
    this.fromEmailForUser = options.fromEmailForUser;
    this.maxAttempts = options.maxAttempts || 3;
    this.isDryRun = options.dryRun ?? false;
    this.db = this.isDryRun
      ? (options.db instanceof IsolatedDryRunDatabasePort
          ? options.db
          : new IsolatedDryRunDatabasePort(options.db, this.clock))
      : options.db;
  }

  /** 每次调度先清理过期租约，再排期、领取和推进可投递的晨报。 */
  async tick(options?: DispatchTickOptions): Promise<DispatchTickResult> {
    const stats: DispatchTickResult = {
      scannedRules: 0,
      scheduledRuns: 0,
      claimedRuns: 0,
      sentRuns: 0,
      dryRunRuns: 0,
      uncertainRuns: 0,
      failedTerminalRuns: 0,
      retryableRuns: 0,
      sweptUncertain: 0,
      sweptTerminal: 0,
      missedRuns: 0,
      errors: [],
    };

    if (options?.signal?.aborted) {
      console.log('[Dispatcher] 调度开始前检测到中止信号，提前退出');
      return stats;
    }

    const now = this.clock.now();

    const sweepRes = await this.db.sweepExpired();
    stats.sweptUncertain = sweepRes.uncertainCount;
    stats.sweptTerminal = sweepRes.terminalCount;

    if (options?.signal?.aborted) {
      console.log('[Dispatcher] 扫尾后检测到中止信号，提前退出');
      return stats;
    }

    // 用规则所在时区确定当日运行，主邮箱与额外收件人分别登记以便独立记录投递结果。
    const enabledRules = await this.db.scanEnabledRules();
    stats.scannedRules = enabledRules.length;

    for (const rule of enabledRules) {
      if (options?.signal?.aborted) {
        console.log('[Dispatcher] 规则扫描中检测到中止信号，提前终止规则排期');
        break;
      }

      const isDailyDigest = (rule.ruleType || rule.rule_type) === 'daily_digest';
      if (!rule.enabled || !isDailyDigest) continue;

      const sendTime = rule.sendTime || rule.send_time || '07:00';
      const userId = rule.userId || rule.user_id || '';
      const evalRes = this.evaluateRuleWindow(sendTime, rule.timezone, now);
      if (!evalRes.shouldDispatch) continue;

      const dailyRun: ScheduledRunCandidate = {
        userId,
        ruleId: rule.id,
        localDate: evalRes.targetLocalDate,
        kind: 'daily_digest',
        delayedDispatch: evalRes.isDelayed,
      };
      if ((await this.db.createScheduledRun(dailyRun)).created) stats.scheduledRuns++;

      // Failure to enqueue a copy must not delay the primary delivery.
      try {
        const recipients = await this.db.listAdditionalRecipients?.(userId) ?? [];
        const primaryEmail = (rule.recipientEmail || rule.recipient_email || '').trim().toLowerCase();
        for (const email of new Set(recipients)) {
          if (options?.signal?.aborted) break;
          if (email === primaryEmail) continue;
          if ((await this.db.createScheduledRun({ ...dailyRun, additionalRecipientEmail: email })).created) {
            stats.scheduledRuns++;
          }
        }
      } catch {
        stats.errors.push('额外收件人的晨报排期未完成');
      }
    }

    // 数据库分配租约，多个调度器可并行运行而不会同时处理同一条投递记录。
    while (true) {
      if (options?.signal?.aborted) {
        console.log('[Dispatcher] 任务领取前检测到中止信号，终止循环');
        break;
      }

      const claimed = await this.db.claimRun();
      if (!claimed) break;

      stats.claimedRuns++;
      const runId = claimed.id;
      const leaseToken = claimed.leaseToken;

      if (options?.signal?.aborted) {
        console.log(`[Dispatcher] 任务 ${runId} 领取后检测到中止信号，终止推进，租约将在过期后安全回收`);
        break;
      }

      try {
        const targetRule = enabledRules.find((r) => r.id === claimed.ruleId);

        if (!targetRule?.enabled || (targetRule.userId || targetRule.user_id) !== claimed.userId) {
          if (await this.db.advanceStatus(runId, 'claimed', 'missed', leaseToken, {errorMessage:'规则已停用或归属不匹配'})) stats.missedRuns++;
          continue;
        }
        {
          const targetSendTime = targetRule.sendTime || targetRule.send_time || '07:00';
          const deadlineCheck = this.checkTaskPastDeadline(
            claimed.localDate,
            targetSendTime,
            targetRule.timezone,
            now
          );

          if (deadlineCheck.isPastDeadline) {
            console.log(
              `[Dispatcher] 任务逾期超过 60 分钟 (runId: ${runId}, 延误: ${deadlineCheck.delayMinutes} 分钟)，原子标记 missed 弃发防打扰！`
            );
            const casMissed = await this.db.advanceStatus(
              runId,
              'claimed',
              'missed',
              leaseToken,
              {
                errorMessage: `任务逾期已超过 60 分钟 (延误 ${deadlineCheck.delayMinutes} 分钟)，自动弃发并标记 missed`,
              }
            );
            if (casMissed) {
              stats.missedRuns++;
            }
            continue;
          }
        }

        if (options?.signal?.aborted) {
          console.log(`[Dispatcher] 任务 ${runId} 推进 rendering 前检测到中止信号，终止推进`);
          break;
        }

        const advanceToRendering = await this.db.advanceStatus(
          runId,
          'claimed',
          'rendering',
          leaseToken
        );
        if (!advanceToRendering) {
          continue;
        }

        let payload: ImmutableDigestPayload;
        const existingReport = await this.db.getRenderedReport(runId);

        const extraEmail = claimed.additionalRecipientEmail;
        {
          const userContext = await this.db.fetchUserContext(claimed.userId);
          const primaryEmail = (targetRule?.recipientEmail || targetRule?.recipient_email || '').trim();
          const recipientEmail = extraEmail ?? primaryEmail;
          const accountEmail = userContext.userEmail.trim().toLowerCase();
          const primaryValid = userContext.emailConfirmed === true &&
            Boolean(accountEmail) && primaryEmail.toLowerCase() === accountEmail;
          const snapshotValid = !existingReport || (existingReport.userId === claimed.userId &&
            existingReport.runId === runId && existingReport.payload.to.trim().toLowerCase() === recipientEmail.toLowerCase());
          const isRecipientValid = snapshotValid && primaryValid && (!extraEmail || (
            extraEmail !== accountEmail &&
            (!existingReport || existingReport.payload.to === extraEmail) &&
            (await this.db.listAdditionalRecipients?.(claimed.userId))?.includes(extraEmail)
          ));

          if (!isRecipientValid) {
            const casOk = await this.db.advanceStatus(
              runId,
              'rendering',
              'failed_terminal',
              leaseToken,
              { errorMessage: extraEmail ? '额外收件邮箱未获授权或已停用' : '收件人邮箱未经验证或非本人已确认主邮箱，安全拦截' }
            );
            if (casOk) stats.failedTerminalRuns++;
            continue;
          }

          if (existingReport) {
            payload = existingReport.payload;
          } else {
            const digestData = aggregateDigestData({
              courses: userContext.courses,
              tasks: userContext.tasks,
              localDate: claimed.localDate,
              timezone: targetRule?.timezone || 'Asia/Shanghai',
              semester: userContext.semester,
              includeSchedule: targetRule?.includeSchedule ?? targetRule?.include_schedule ?? true,
              includeTasks: targetRule?.includeTasks ?? targetRule?.include_tasks ?? true,
              nickname: '同学',
            });

            const rendered = renderDeterministicDigest(digestData);

            payload = {
              idempotencyKey: `phub_digest_${runId}`,
              from: this.fromEmailForUser?.(claimed.userId) || this.defaultFromEmail,
              to: recipientEmail,
              subject: rendered.subject,
              bodyText: rendered.bodyText,
              bodyHtml: rendered.bodyHtml,
            };

            const saveSuccess = await this.db.saveRenderedReport({
              runId,
              userId: claimed.userId,
              leaseToken,
              payload,
            });

            if (!saveSuccess) {
              console.error(
                `[Dispatcher] 保存不可变快照失败 (runId: ${runId})，安全阻断：绝不进入 sending，绝不调用 mailer！`
              );
              continue;
            }
          }
        }

        if (options?.signal?.aborted) {
          console.log(`[Dispatcher] 任务 ${runId} 推进 sending 前检测到中止信号，终止推进`);
          break;
        }

        const advanceToSending = await this.db.advanceStatus(
          runId,
          'rendering',
          'sending',
          leaseToken
        );
        if (!advanceToSending) {
          continue;
        }

        // 核心安全铁律：已进入 sending 状态但检测到取消信号或超时
        // 绝不调用 mailer 发信，且必须原子推进至 uncertain 保护态，防止状态悬挂与后续重复发信！
        if (options?.signal?.aborted) {
          console.log(
            `[Dispatcher] 任务 ${runId} 已推进至 sending 但检测到中止信号，绝不发信，原子转入 uncertain 保护态！`
          );
          const casOk = await this.db.advanceStatus(
            runId,
            'sending',
            'uncertain',
            leaseToken,
            { errorMessage: '任务进入 sending 阶段后检测到取消或超时信号，为防重复外发，原子推进为 uncertain' }
          );
          if (casOk) stats.uncertainRuns++;
          break;
        }

        const ruleStillEnabled = targetRule.enabled &&
          (targetRule.userId || targetRule.user_id) === claimed.userId &&
          (!this.db.canDeliverRule || await this.db.canDeliverRule(claimed.ruleId, claimed.userId, payload.to.trim()));
        if (!ruleStillEnabled) {
          if (await this.db.advanceStatus(runId, 'sending', 'missed', leaseToken, {errorMessage:'规则已停用或归属不匹配'})) stats.missedRuns++;
          continue;
        }
        {
          const targetSendTime = targetRule.sendTime || targetRule.send_time || '07:00';
          const preSendCheck = this.checkTaskPastDeadline(
            claimed.localDate,
            targetSendTime,
            targetRule.timezone,
            this.clock.now()
          );
          if (preSendCheck.isPastDeadline) {
            console.log(
              `[Dispatcher] 发信前核查发现任务已逾期超过 60 分钟，原子标记 missed 弃发防打扰！`
            );
            const casMissed = await this.db.advanceStatus(
              runId,
              'sending',
              'missed',
              leaseToken,
              {
                errorMessage: `发信前检测到任务已逾期超过 60 分钟，自动弃发并标记 missed`,
              }
            );
            if (casMissed) {
              stats.missedRuns++;
            }
            continue;
          }
        }

        // Recheck close to the provider call, including when reusing a report on retry.
        if (extraEmail && !(await this.db.listAdditionalRecipients?.(claimed.userId))?.includes(extraEmail)) {
          const rejected = await this.db.advanceStatus(runId, 'sending', 'failed_terminal', leaseToken, {
            errorMessage: '额外收件邮箱已停用',
          });
          if (rejected) stats.failedTerminalRuns++;
          continue;
        }

        let mailResult;
        try {
          mailResult = await this.mailer.send(payload, { userId: claimed.userId, signal: options?.signal });
        } catch (mailEx: any) {
          console.error(`[Dispatcher] 任务 ${runId} 发信底层抛出异常，原子转入 uncertain 保护态:`, mailEx);
          const casOk = await this.db.advanceStatus(
            runId,
            'sending',
            'uncertain',
            leaseToken,
            { errorMessage: `发送异常: ${mailEx.message}` }
          );
          if (casOk) stats.uncertainRuns++;
          continue;
        }

        if (mailResult.status === 'uncertain') {
          const casOk = await this.db.advanceStatus(
            runId,
            'sending',
            'uncertain',
            leaseToken,
            { errorMessage: mailResult.errorMessage }
          );
          if (casOk) stats.uncertainRuns++;
        } else if (mailResult.status === 'retryable_failed') {
          if (claimed.attemptCount < this.maxAttempts) {
            const backoffMinutes = [1, 5, 15][claimed.attemptCount - 1] || 15;
            const nextAttemptAt = new Date(this.clock.now().getTime() + backoffMinutes * 60 * 1000);

            const casOk = await this.db.advanceStatus(
              runId,
              'sending',
              'retryable_failed',
              leaseToken,
              {
                errorMessage: mailResult.errorMessage,
                nextAttemptAt,
              }
            );
            if (casOk) stats.retryableRuns++;
          } else {
            const casOk = await this.db.advanceStatus(
              runId,
              'sending',
              'failed_terminal',
              leaseToken,
              { errorMessage: `超过最大尝试限制 (${this.maxAttempts}次): ${mailResult.errorMessage}` }
            );
            if (casOk) stats.failedTerminalRuns++;
          }
        } else if (mailResult.status === 'failed_terminal') {
          const casOk = await this.db.advanceStatus(
            runId,
            'sending',
            'failed_terminal',
            leaseToken,
            { errorMessage: mailResult.errorMessage }
          );
          if (casOk) stats.failedTerminalRuns++;
        } else if (mailResult.status === 'accepted' && mailResult.providerMessageId) {
          const isDryRunResult =
            this.isDryRun || mailResult.providerMessageId.startsWith('resend_dryrun_');

          if (isDryRunResult) {
            stats.dryRunRuns++;
            if (this.db instanceof IsolatedDryRunDatabasePort) {
              await this.db.finalizeSent(
                runId,
                leaseToken,
                mailResult.providerMessageId
              );
            }
            console.log(
              `[Dispatcher] 演练模式模拟发信受理 (runId: ${runId}, dryRunId: ${mailResult.providerMessageId})，在独立演练记录中流转，正式表零写入`
            );
          } else {
            const finalized = await this.db.finalizeSent(
              runId,
              leaseToken,
              mailResult.providerMessageId
            );
            if (finalized) {
              stats.sentRuns++;
            } else {
              console.error(
                `[Dispatcher] Provider 已接收 (${mailResult.providerMessageId}) 但 DB 写回失败，为防止重复轰炸，任务留在 sending 等待对账！`
              );
            }
          }
        }
      } catch (err: any) {
        const errorMsg = err.message || String(err);
        console.error(`[Dispatcher] 任务 ${runId} 出现异常:`, err);
        stats.errors.push(`任务 ${runId} 异常: ${errorMsg}`);

        // 核心安全防护：若任务在 sending 阶段崩溃或发生未捕获异常，坚决推进为 uncertain，绝不允许再次重试发信
        let advancedToUncertain = false;
        try {
          advancedToUncertain = await this.db.advanceStatus(
            runId,
            'sending',
            'uncertain',
            leaseToken,
            { errorMessage: `发送阶段异常中断 (原子标记 uncertain 防重复发信): ${errorMsg}` }
          );
          if (advancedToUncertain) {
            stats.uncertainRuns++;
            continue;
          }
        } catch {
          // 不是 sending 状态，继续走常规 rendering 阶段退避
        }

        try {
          if (claimed.attemptCount < this.maxAttempts) {
            const backoffMinutes = [1, 5, 15][claimed.attemptCount - 1] || 15;
            const nextAttemptAt = new Date(this.clock.now().getTime() + backoffMinutes * 60 * 1000);
            const casOk = await this.db.advanceStatus(
              runId,
              'rendering',
              'retryable_failed',
              leaseToken,
              {
                errorMessage: `数据或渲染异常，进入退避重试: ${errorMsg}`,
                nextAttemptAt,
              }
            );
            if (casOk) stats.retryableRuns++;
          } else {
            const casOk = await this.db.advanceStatus(
              runId,
              'rendering',
              'failed_terminal',
              leaseToken,
              { errorMessage: `数据或渲染异常超过最大尝试上限: ${errorMsg}` }
            );
            if (casOk) stats.failedTerminalRuns++;
          }
        } catch (casErr: any) {
          console.error(`[Dispatcher] 推进任务失败状态异常:`, casErr);
          stats.errors.push(`推进任务 ${runId} 失败状态异常: ${casErr.message}`);
        }
      }
    }

    return stats;
  }

  public evaluateRuleWindow(
    targetSendTime: string,
    timezone: string,
    now: Date
  ): {
    shouldDispatch: boolean;
    isDelayed: boolean;
    targetLocalDate: string;
    delayMinutes: number;
  } {
    const localTimeStr = getLocalTimeString(now, timezone);
    const localIsoDate = getLocalIsoDate(now, timezone);

    const [curHour, curMin] = localTimeStr.split(':').map(Number);
    const [targetHour, targetMin] = targetSendTime.split(':').map(Number);

    const curMinutes = curHour * 60 + curMin;
    const targetMinutes = targetHour * 60 + targetMin;

    let diffMinutes = curMinutes - targetMinutes;
    let targetLocalDate = localIsoDate;

    if (diffMinutes < 0 && targetMinutes >= 23 * 60 && curMinutes < 60) {
      diffMinutes = (24 * 60 - targetMinutes) + curMinutes;
      const yesterday = new Date(now.getTime() - 24 * 3600 * 1000);
      targetLocalDate = getLocalIsoDate(yesterday, timezone);
    }

    if (diffMinutes < 0) {
      return {
        shouldDispatch: false,
        isDelayed: false,
        targetLocalDate,
        delayMinutes: diffMinutes,
      };
    }

    if (diffMinutes >= 60) {
      return {
        shouldDispatch: false,
        isDelayed: true,
        targetLocalDate,
        delayMinutes: diffMinutes,
      };
    }

    if (diffMinutes < 5) {
      return {
        shouldDispatch: true,
        isDelayed: false,
        targetLocalDate,
        delayMinutes: diffMinutes,
      };
    }

    return {
      shouldDispatch: true,
      isDelayed: true,
      targetLocalDate,
      delayMinutes: diffMinutes,
    };
  }

  public checkTaskPastDeadline(
    taskLocalDate: string,
    targetSendTime: string,
    timezone: string,
    now: Date,
    maxDelayMinutes: number = 60
  ): { isPastDeadline: boolean; delayMinutes: number } {
    const curLocalDate = getLocalIsoDate(now, timezone);
    const curLocalTime = getLocalTimeString(now, timezone);

    const [curH, curM] = curLocalTime.split(':').map(Number);
    const [targetH, targetM] = targetSendTime.split(':').map(Number);
    const curMinutes = curH * 60 + curM;
    const targetMinutes = targetH * 60 + targetM;

    if (curLocalDate === taskLocalDate) {
      const diff = curMinutes - targetMinutes;
      return {
        isPastDeadline: diff >= maxDelayMinutes,
        delayMinutes: diff,
      };
    }

    const yesterday = new Date(now.getTime() - 24 * 3600 * 1000);
    const yesterdayLocalDate = getLocalIsoDate(yesterday, timezone);

    if (yesterdayLocalDate === taskLocalDate && targetH >= 20 && curH < 4) {
      const diff = (24 * 60 - targetMinutes) + curMinutes;
      return {
        isPastDeadline: diff >= maxDelayMinutes,
        delayMinutes: diff,
      };
    }

    if (curLocalDate > taskLocalDate) {
      return {
        isPastDeadline: true,
        delayMinutes: 1440,
      };
    }

    return {
      isPastDeadline: false,
      delayMinutes: -1,
    };
  }
}
