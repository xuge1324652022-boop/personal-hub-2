/** 外部 Agent 用量同步应合并并发请求并丢弃旧账号的回执。 */
import assert from 'node:assert/strict';
import { agentWorkbenchRepository as repo, type CreditUsagePayload } from '../agentWorkbenchRepository';
import { useAgentWorkbenchStore as store } from '../agentWorkbenchStore';
import {
  computeCreditProgress,
  formatErrorMessage,
  formatExpiryReminder,
  summarizeCreditSync,
  summarizeTraeBurnRate,
} from '../components/AgentCreditUsage';

async function checkUsageIsolation() {
  const original = repo.syncUsage;
  const originalStats = repo.getTokenStats;
  let calls = 0;
  let statsCalls = 0;
  const refreshFlags: boolean[] = [];
  const deferred: Array<() => void> = [];
  repo.syncUsage = async (_profileId, refreshAccount = false) => {
    const syncedAt = ++calls;
    refreshFlags.push(refreshAccount);
    await new Promise<void>(resolve => deferred.push(resolve));
    return { syncedAt, importedCount: 0, updatedCount: 0, coverage: [], accountUsage: [], localDailyUsage: {} };
  };
  repo.getTokenStats = async () => {
    statsCalls += 1;
    return {
      totalInputTokens: 0,
      totalCachedTokens: 0,
      totalOutputTokens: 0,
      totalReasoningTokens: 0,
      totalTokens: 0,
      recordsCount: 0,
      estimatedCount: 0,
      unknownUsageCount: 0,
    };
  };
  try {
    const { syncAuthProfile, syncUsage } = store.getState();
    syncAuthProfile('A');
    const old = syncUsage();
    assert.equal(store.getState().isSyncingUsage, true);
    assert.equal(store.getState().isManualSyncingUsage, false);
    await syncUsage();
    assert.equal(calls, 1);
    syncAuthProfile('B');
    syncAuthProfile('A');
    const current = syncUsage();
    deferred[0]();
    await old;
    assert.equal(store.getState().usageSync, null);
    assert.equal(store.getState().isSyncingUsage, true);
    deferred[1]();
    await current;
    assert.equal(store.getState().usageSync?.syncedAt, 2);
    assert.equal(store.getState().usageRevision, 1);
    assert.equal(statsCalls, 1);

    // 再次空轮询不递增 usageRevision，也不重复查 getTokenStats
    const idleSync = syncUsage(false);
    deferred[2]();
    await idleSync;
    assert.equal(store.getState().usageRevision, 1);
    assert.equal(statsCalls, 1);

    // 后台同步期间手动点击 syncUsage(true) 会排队接力执行，不丢点击
    const bgSync = syncUsage(false);
    const manualQueued = syncUsage(true);
    assert.equal(store.getState().isManualSyncingUsage, true);
    deferred[3]();
    await bgSync;
    assert.equal(calls, 5);
    assert.equal(refreshFlags[4], true);
    deferred[4]();
    await manualQueued;
    assert.equal(store.getState().isManualSyncingUsage, false);
    assert.equal(store.getState().usageRevision, 2);

    syncAuthProfile('B');
    assert.equal(store.getState().tokenStats, null);
    assert.equal(store.getState().usageSync, null);
    assert.equal(store.getState().usageRevision, 0);
  } finally {
    repo.syncUsage = original;
    repo.getTokenStats = originalStats;
  }
}

function makeUsage(
  statuses: Partial<Record<'qoder' | 'minimax' | 'trae', 'updated' | 'unchanged' | 'stale' | 'already_running' | 'missing' | 'error'>>
): CreditUsagePayload {
  const mk = (status: 'updated' | 'unchanged' | 'stale' | 'already_running' | 'missing' | 'error' = 'unchanged') => ({
    status,
    sourceObservedAt: null,
    checkedAt: 1,
    detail: '',
    hint: null,
  });
  return {
    traeSyncError: statuses.trae === 'error',
    trae: { usedMinor: 0, records: 0, firstDay: null, lastDay: null, balance: null, lastSyncedAt: null },
    qoder: null,
    platforms: {
      qoder: mk(statuses.qoder),
      minimax: mk(statuses.minimax),
      trae: mk(statuses.trae),
    },
  };
}

function checkCreditSyncSummary() {
  const updated = summarizeCreditSync(makeUsage({ qoder: 'updated', minimax: 'stale', trae: 'stale' }), '15:00:00');
  assert.equal(updated.phase, 'success');
  assert.match(updated.message ?? '', /已更新 Qoder/);
  assert.match(updated.message ?? '', /MiniMax 待更新/);
  assert.match(updated.message ?? '', /TRAE 待导出/);

  const staleOnly = summarizeCreditSync(makeUsage({ qoder: 'already_running', minimax: 'stale' }), '15:00:00');
  assert.equal(staleOnly.phase, 'warning');
  assert.match(staleOnly.message ?? '', /Qoder 运行中未重启/);

  const errored = summarizeCreditSync(makeUsage({ qoder: 'updated', trae: 'error' }), '15:00:00');
  assert.equal(errored.phase, 'error');
  assert.match(errored.message ?? '', /TRAE 读取失败/);

  const none = summarizeCreditSync(makeUsage({}), '15:00:00');
  assert.equal(none.phase, 'unchanged');
  assert.match(none.message ?? '', /暂无更新/);

  assert.equal(formatErrorMessage(new Error('Error: 账号归属校验失败'), '兜底'), '账号归属校验失败');
  assert.equal(formatErrorMessage('', '兜底'), '兜底');
}

function checkCreditDerivedMetrics() {
  assert.equal(computeCreditProgress(10, 0), null);
  assert.equal(computeCreditProgress(null, 100), null);
  const full = computeCreditProgress(120, 100);
  assert.deepEqual(full, { usedPercent: 100, expiredPercent: 0 });
  const withExpired = computeCreditProgress(2000, 3000, 400);
  assert.ok(withExpired);
  assert.ok(Math.abs(withExpired.usedPercent - 66.6667) < 0.01);
  assert.ok(Math.abs(withExpired.expiredPercent - 20) < 0.01);

  const now = Date.UTC(2026, 11, 15, 8, 0, 0);
  const day = 24 * 60 * 60 * 1000;
  assert.equal(formatExpiryReminder(null, now), null);
  assert.equal(formatExpiryReminder({ expiresAt: now - 1, remainingMinor: 100 }, now), null);
  assert.equal(formatExpiryReminder({ expiresAt: now + day, remainingMinor: 0 }, now), null);

  const urgent = formatExpiryReminder({ expiresAt: now + 3 * day, remainingMinor: 12324 }, now);
  assert.ok(urgent?.urgent);
  assert.match(urgent.text, /123\.24 积分于 12\/18 到期（约 3 天）/);

  const crossYear = formatExpiryReminder({ expiresAt: now + 30 * day, remainingMinor: 5000 }, now);
  assert.equal(crossYear?.urgent, false);
  assert.match(crossYear?.text ?? '', /2027\/01\/14/);

  assert.equal(summarizeTraeBurnRate(undefined), null);
  assert.equal(
    summarizeTraeBurnRate({ usedMinor: 100, records: 1, firstDay: '2026-10-01', lastDay: '2026-10-01', balance: null, lastSyncedAt: null }),
    null
  );
  assert.deepEqual(
    summarizeTraeBurnRate({
      usedMinor: 100,
      records: 1,
      firstDay: '2026-10-01',
      lastDay: '2026-10-01',
      balance: { availableMinor: 500, observedAt: now, source: 'manual' },
      lastSyncedAt: now,
      recent7dUsedMinor: 0,
      recent30dUsedMinor: 0,
    }),
    { rateText: '近 30 天暂无导入消耗' }
  );

  const from7d = summarizeTraeBurnRate({
    usedMinor: 7000,
    records: 7,
    firstDay: '2026-12-01',
    lastDay: '2026-12-15',
    balance: { availableMinor: 5000, observedAt: now, source: 'manual' },
    lastSyncedAt: now,
    recent7dUsedMinor: 7000, // 日均 10
    recent30dUsedMinor: 15000, // 日均 5
  });
  assert.equal(from7d?.rateText, '近 7 天日均 10 · 近 30 天日均 5');
  assert.equal(from7d?.estimateText, '按近 7 天约可用 5 天（估算）');

  const from30d = summarizeTraeBurnRate({
    usedMinor: 30000,
    records: 10,
    firstDay: '2026-11-20',
    lastDay: '2026-12-04',
    balance: { availableMinor: 1000, observedAt: now, source: 'manual' },
    lastSyncedAt: now,
    recent7dUsedMinor: 0,
    recent30dUsedMinor: 30000, // 日均 10
  });
  assert.equal(from30d?.rateText, '近 7 天 0 · 近 30 天日均 10');
  assert.equal(from30d?.estimateText, '按近 30 天约可用 1 天（估算）');

  const zeroBalance = summarizeTraeBurnRate({
    usedMinor: 30000,
    records: 10,
    firstDay: '2026-11-20',
    lastDay: '2026-12-04',
    balance: { availableMinor: 0, observedAt: now, source: 'manual' },
    lastSyncedAt: now,
    recent7dUsedMinor: 0,
    recent30dUsedMinor: 30000,
  });
  assert.equal(zeroBalance?.estimateText, undefined);

  const capped = summarizeTraeBurnRate({
    usedMinor: 30,
    records: 1,
    firstDay: '2026-12-10',
    lastDay: '2026-12-10',
    balance: { availableMinor: 500000, observedAt: now, source: 'manual' },
    lastSyncedAt: now,
    recent7dUsedMinor: 7,
    recent30dUsedMinor: 30,
  });
  assert.equal(capped?.estimateText, '按近 7 天预计可用 > 999 天（估算）');
}

Promise.resolve()
  .then(checkUsageIsolation)
  .then(checkCreditSyncSummary)
  .then(checkCreditDerivedMetrics)
  .catch(err => { console.error(err); process.exitCode = 1; });
