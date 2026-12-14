-- Personal Hub Database Schema (Supabase PostgreSQL)
-- 00004_automation_lease_and_dispatch.sql
-- M3 第二单元：自动化调度租约 (Lease & Token)、退避重试、不可变 Payload 与受控 RPC 迁移草案
-- 【注意】：本文件为第二单元迁移草案，尚未在远端数据库执行，当前严禁在生产环境应用！

-- 1. 扩充 automation_runs 租约与重试控制字段，扩充 status CHECK 约束支持 missed 终态
ALTER TABLE public.automation_runs 
  ADD COLUMN IF NOT EXISTS lease_token UUID DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ DEFAULT NULL;

-- 允许 status 包含 missed 终态 (超过 60 分钟弃发防打扰)
ALTER TABLE public.automation_runs DROP CONSTRAINT IF EXISTS automation_runs_status_check;
ALTER TABLE public.automation_runs ADD CONSTRAINT automation_runs_status_check CHECK (
  status IN ('scheduled', 'claimed', 'rendering', 'sending', 'sent', 'retryable_failed', 'failed_terminal', 'uncertain', 'missed')
);

-- 调度索引：加速待领取与巡检扫描
CREATE INDEX IF NOT EXISTS automation_runs_claim_idx 
  ON public.automation_runs(status, next_attempt_at, lease_expires_at, attempt_count);

-- 2. 扩充 daily_reports 不可变完整 Payload 与幂等追溯字段
ALTER TABLE public.daily_reports 
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS from_email TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS to_email TEXT DEFAULT NULL;

-- 幂等键快速检索索引 (24小时生命周期)
CREATE INDEX IF NOT EXISTS daily_reports_idempotency_idx 
  ON public.daily_reports(idempotency_key);

-- -----------------------------------------------------------------
-- 3. 受控原子操作 RPC 函数 (SECURITY DEFINER + search_path 固定)
-- 核心安全原则：
-- - 严禁 anon / authenticated 普通客户端直接调用；
-- - 仅授权 service_role（云端 Dispatcher / Edge Function 后台）；
-- - 固定 search_path 杜绝 SQL 注入与模式劫持；
-- - 强校验同属同一用户的 rule / run / report，杜绝越权污染。
-- -----------------------------------------------------------------

-- 3.1 原子领取候选任务 (claim_automation_run)
-- 支持全新任务、退避到期的重试任务以及租约超期的崩溃任务；累计领取达到 3 次绝不重新领取
-- 核心核验：必须同属同一 user_id 的 rule 与 run
CREATE OR REPLACE FUNCTION public.claim_automation_run(
  p_worker_id TEXT DEFAULT 'default-worker'
)
RETURNS TABLE (
  id UUID,
  user_id UUID,
  rule_id UUID,
  local_date DATE,
  kind TEXT,
  status TEXT,
  attempt_count INT,
  lease_token UUID,
  lease_expires_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_target_id UUID;
BEGIN
  -- 1. 悲观行锁争抢唯一候选任务 (FOR UPDATE OF r SKIP LOCKED)
  -- 严格核验：关联规则必须存在且同属该 user_id
  SELECT r.id INTO v_target_id
  FROM public.automation_runs r
  JOIN public.automation_rules ar ON ar.id = r.rule_id AND ar.user_id = r.user_id
  WHERE 
    -- ① 待调度新任务 (尚未领取过)
    (r.status = 'scheduled' AND r.attempt_count < 3)
    -- ② 失败可重试任务 (达到退避门槛，且未超累计 3 次上限)
    OR (r.status = 'retryable_failed' AND r.attempt_count < 3 AND (r.next_attempt_at IS NULL OR NOW() >= r.next_attempt_at))
    -- ③ 崩溃回收任务 (claimed 或 rendering 超期，且未超累计 3 次上限)
    OR (r.status IN ('claimed', 'rendering') AND r.lease_expires_at IS NOT NULL AND r.lease_expires_at < NOW() AND r.attempt_count < 3)
  ORDER BY r.created_at ASC
  LIMIT 1
  FOR UPDATE OF r SKIP LOCKED;

  -- 若无可用候选任务，直接退出返回空集合
  IF v_target_id IS NULL THEN
    RETURN;
  END IF;

  -- 2. 原子推进为 claimed，授予 5 分钟租约，自增 attempt_count (总计最多 3 次)
  RETURN QUERY
  UPDATE public.automation_runs ar
  SET 
    status = 'claimed',
    claimed_at = NOW(),
    lease_token = gen_random_uuid(),
    lease_expires_at = NOW() + INTERVAL '5 minutes',
    attempt_count = ar.attempt_count + 1,
    error_message = NULL,
    updated_at = NOW()
  WHERE ar.id = v_target_id
  RETURNING 
    ar.id,
    ar.user_id,
    ar.rule_id,
    ar.local_date,
    ar.kind,
    ar.status,
    ar.attempt_count,
    ar.lease_token,
    ar.lease_expires_at;
END;
$$;

-- 3.2 受控 CAS 状态推进 (advance_automation_run_status)
-- 严格合法状态转移矩阵 + 期望前置状态 + lease_token + 租约未过期 + rule/run 同属同一 user_id
CREATE OR REPLACE FUNCTION public.advance_automation_run_status(
  p_run_id UUID,
  p_expected_status TEXT,
  p_new_status TEXT,
  p_lease_token UUID,
  p_error_message TEXT DEFAULT NULL,
  p_next_attempt_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID;
  v_rule_id UUID;
  v_updated_count INT;
BEGIN
  -- 1. 严格受控状态转移矩阵校验 (禁止任意跳转或终态回退至 scheduled 等)
  IF NOT (
    (p_expected_status = 'claimed' AND p_new_status = 'rendering') OR
    (p_expected_status = 'claimed' AND p_new_status = 'missed') OR
    (p_expected_status = 'rendering' AND p_new_status = 'sending') OR
    (p_expected_status = 'rendering' AND p_new_status = 'failed_terminal') OR
    (p_expected_status = 'rendering' AND p_new_status = 'retryable_failed') OR
    (p_expected_status = 'rendering' AND p_new_status = 'missed') OR
    (p_expected_status = 'sending' AND p_new_status = 'retryable_failed') OR
    (p_expected_status = 'sending' AND p_new_status = 'failed_terminal') OR
    (p_expected_status = 'sending' AND p_new_status = 'uncertain') OR
    (p_expected_status = 'sending' AND p_new_status = 'missed')
  ) THEN
    RETURN FALSE;
  END IF;

  -- 2. 校验 run 与关联 rule 必须同属同一有效 user_id，且租约处于有效期内
  SELECT r.user_id, r.rule_id INTO v_user_id, v_rule_id
  FROM public.automation_runs r
  WHERE r.id = p_run_id
    AND r.status = p_expected_status
    AND r.lease_token = p_lease_token
    AND r.lease_expires_at IS NOT NULL
    AND r.lease_expires_at >= NOW();

  IF v_user_id IS NULL THEN
    RETURN FALSE;
  END IF;

  PERFORM 1
  FROM public.automation_rules ar
  WHERE ar.id = v_rule_id AND ar.user_id = v_user_id;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  -- 3. 原子执行 CAS 更新
  UPDATE public.automation_runs
  SET 
    status = p_new_status,
    error_message = COALESCE(p_error_message, error_message),
    next_attempt_at = p_next_attempt_at,
    updated_at = NOW()
  WHERE id = p_run_id
    AND status = p_expected_status
    AND lease_token = p_lease_token
    AND lease_expires_at >= NOW();

  GET DIAGNOSTICS v_updated_count = ROW_COUNT;
  RETURN v_updated_count > 0;
END;
$$;

-- 3.3 受控不可变报告快照保存 (save_automation_report)
-- 核心契约：get-or-create，受当前有效 leaseToken 保护，已存在快照严禁覆盖，rule/run/report 强校验同属 user_id
CREATE OR REPLACE FUNCTION public.save_automation_report(
  p_run_id UUID,
  p_user_id UUID,
  p_lease_token UUID,
  p_idempotency_key TEXT,
  p_from_email TEXT,
  p_to_email TEXT,
  p_subject TEXT,
  p_body_text TEXT,
  p_body_html TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rule_id UUID;
  v_run_user_id UUID;
BEGIN
  -- 1. 校验必填入参有效性
  IF p_run_id IS NULL OR p_user_id IS NULL OR p_lease_token IS NULL 
     OR p_idempotency_key IS NULL OR btrim(p_idempotency_key) = ''
     OR p_to_email IS NULL OR btrim(p_to_email) = '' THEN
    RETURN FALSE;
  END IF;

  -- 2. 校验 run 必须处于 rendering 状态、租约有效，且 user_id 严格一致
  SELECT r.user_id, r.rule_id INTO v_run_user_id, v_rule_id
  FROM public.automation_runs r
  WHERE r.id = p_run_id
    AND r.status = 'rendering'
    AND r.lease_token = p_lease_token
    AND r.lease_expires_at IS NOT NULL
    AND r.lease_expires_at >= NOW();

  IF v_run_user_id IS NULL OR v_run_user_id <> p_user_id THEN
    RETURN FALSE;
  END IF;

  -- 3. 校验关联 rule 同属该 user_id
  PERFORM 1
  FROM public.automation_rules ar
  WHERE ar.id = v_rule_id AND ar.user_id = p_user_id;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  -- 4. 受控不可变快照：若已存在该 run_id 的 report，严禁覆盖！
  PERFORM 1
  FROM public.daily_reports dr
  WHERE dr.run_id = p_run_id;

  IF FOUND THEN
    -- 已存在不可变快照，拒绝重复写入或覆盖
    RETURN FALSE;
  END IF;

  -- 5. 写入不可变快照
  INSERT INTO public.daily_reports (
    run_id,
    user_id,
    idempotency_key,
    from_email,
    to_email,
    subject,
    body_text,
    body_html,
    status,
    created_at
  ) VALUES (
    p_run_id,
    p_user_id,
    p_idempotency_key,
    p_from_email,
    p_to_email,
    p_subject,
    p_body_text,
    p_body_html,
    'rendered',
    NOW()
  );

  RETURN TRUE;
END;
$$;

-- 3.4 租约超期扫尾巡检 (sweep_expired_automation_runs)
-- 核心铁律：
-- 1. sending 状态崩溃超期：直接置为 uncertain，严禁盲发重发！
-- 2. claimed / rendering 崩溃超期但 attempt_count >= 3：直接置为 failed_terminal 收敛终态！
CREATE OR REPLACE FUNCTION public.sweep_expired_automation_runs()
RETURNS TABLE (
  uncertain_count INT,
  terminal_count INT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uncertain_count INT := 0;
  v_terminal_count INT := 0;
BEGIN
  -- 1. sending 超期转 uncertain (仅对账核查，严禁自动物理重发)
  UPDATE public.automation_runs
  SET 
    status = 'uncertain',
    error_message = '发信阶段租约过期，邮件服务商受理状态未知，进入 uncertain 保护态禁止盲发',
    updated_at = NOW()
  WHERE status = 'sending'
    AND lease_expires_at IS NOT NULL
    AND lease_expires_at < NOW();
  GET DIAGNOSTICS v_uncertain_count = ROW_COUNT;

  -- 2. 达到最大尝试次数 (attempt_count >= 3) 的超期任务转 failed_terminal
  UPDATE public.automation_runs
  SET 
    status = 'failed_terminal',
    error_message = '累计领取达到最大限制 (3次)，任务终止',
    updated_at = NOW()
  WHERE status IN ('claimed', 'rendering')
    AND lease_expires_at IS NOT NULL
    AND lease_expires_at < NOW()
    AND attempt_count >= 3;
  GET DIAGNOSTICS v_terminal_count = ROW_COUNT;

  RETURN QUERY SELECT v_uncertain_count, v_terminal_count;
END;
$$;

-- 3.5 成功发信原子受控写回 (finalize_automation_run_sent)
-- 核心原子铁律：
-- 1. p_provider_message_id 必须非空且有效；
-- 2. 同一事务行锁校验 rule/run/report 归属同一 user_id；
-- 3. report 必须真实存在且被更新成功；
-- 4. 不满足任一条件全部回滚并返回 FALSE，绝不允许置 run 为 sent 留下假 sent！
CREATE OR REPLACE FUNCTION public.finalize_automation_run_sent(
  p_run_id UUID,
  p_lease_token UUID,
  p_provider_message_id TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID;
  v_rule_id UUID;
  v_report_status TEXT;
  v_updated_report_count INT;
  v_updated_run_count INT;
BEGIN
  -- 1. 严格校验 provider_message_id 非空
  IF p_provider_message_id IS NULL OR btrim(p_provider_message_id) = '' THEN
    RETURN FALSE;
  END IF;

  -- 2. 悲观行锁锁定并校验 run：必须处于 sending 状态且租约有效
  SELECT r.user_id, r.rule_id INTO v_user_id, v_rule_id
  FROM public.automation_runs r
  WHERE r.id = p_run_id
    AND r.status = 'sending'
    AND r.lease_token = p_lease_token
    AND r.lease_expires_at IS NOT NULL
    AND r.lease_expires_at >= NOW()
  FOR UPDATE;

  IF v_user_id IS NULL THEN
    RETURN FALSE;
  END IF;

  -- 3. 校验关联 rule 同属该 user_id
  PERFORM 1
  FROM public.automation_rules ar
  WHERE ar.id = v_rule_id AND ar.user_id = v_user_id;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  -- 4. 悲观行锁锁定并校验 report：报告必须真实存在且归属同一 user_id
  SELECT dr.status INTO v_report_status
  FROM public.daily_reports dr
  WHERE dr.run_id = p_run_id AND dr.user_id = v_user_id
  FOR UPDATE;

  IF v_report_status IS NULL THEN
    -- 核心安全防线：缺失 report 或 user 不一致，坚决拒绝并退出，绝不可置 run 为 sent！
    RETURN FALSE;
  END IF;

  -- 5. 先原子更新 daily_reports 为 sent，回写有效 provider_message_id 与 sent_at
  UPDATE public.daily_reports
  SET 
    status = 'sent',
    provider_message_id = p_provider_message_id,
    sent_at = NOW()
  WHERE run_id = p_run_id
    AND user_id = v_user_id;

  GET DIAGNOSTICS v_updated_report_count = ROW_COUNT;
  IF v_updated_report_count = 0 THEN
    RETURN FALSE;
  END IF;

  -- 6. 确认 report 更新成功后，再原子推进 runs 为 sent
  UPDATE public.automation_runs
  SET 
    status = 'sent',
    updated_at = NOW()
  WHERE id = p_run_id
    AND status = 'sending'
    AND lease_token = p_lease_token;

  GET DIAGNOSTICS v_updated_run_count = ROW_COUNT;
  IF v_updated_run_count = 0 THEN
    RETURN FALSE;
  END IF;

  RETURN TRUE;
END;
$$;

-- -----------------------------------------------------------------
-- 4. 严格权限收紧 (REVOKE ALL FROM PUBLIC / anon / authenticated, GRANT service_role)
-- -----------------------------------------------------------------
REVOKE ALL ON FUNCTION public.claim_automation_run(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_automation_run(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.advance_automation_run_status(UUID, TEXT, TEXT, UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.advance_automation_run_status(UUID, TEXT, TEXT, UUID, TEXT, TIMESTAMPTZ) TO service_role;

REVOKE ALL ON FUNCTION public.save_automation_report(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_automation_report(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.sweep_expired_automation_runs() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sweep_expired_automation_runs() TO service_role;

REVOKE ALL ON FUNCTION public.finalize_automation_run_sent(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_automation_run_sent(UUID, UUID, TEXT) TO service_role;
