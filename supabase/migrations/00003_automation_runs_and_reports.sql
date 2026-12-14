-- Personal Hub Database Schema (Supabase PostgreSQL)
-- 00003_automation_runs_and_reports.sql
-- M3 每日自动化邮件调度运行记录与日报实体迁移

-- 1. 扩充 automation_rules 字段 (补齐 ai_summary_enabled)
ALTER TABLE public.automation_rules ADD COLUMN IF NOT EXISTS ai_summary_enabled BOOLEAN NOT NULL DEFAULT FALSE;

-- 2. 自动化执行任务记录表 (automation_runs)
CREATE TABLE IF NOT EXISTS public.automation_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  rule_id UUID NOT NULL REFERENCES public.automation_rules(id) ON DELETE CASCADE,
  local_date DATE NOT NULL,
  kind TEXT NOT NULL DEFAULT 'daily_digest',
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (
    status IN ('scheduled', 'claimed', 'rendering', 'sending', 'sent', 'retryable_failed', 'failed_terminal', 'uncertain')
  ),
  attempt_count INT NOT NULL DEFAULT 0,
  claimed_at TIMESTAMPTZ,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 核心幂等约束：同一规则在同一个本地日期的同类型任务，全局唯一，杜绝重复发信！
CREATE UNIQUE INDEX IF NOT EXISTS automation_run_once_idx
  ON public.automation_runs(rule_id, local_date, kind);

-- 3. 渲染后的日报实体记录表 (daily_reports)
CREATE TABLE IF NOT EXISTS public.daily_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL UNIQUE REFERENCES public.automation_runs(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  body_html TEXT NOT NULL,
  provider_message_id TEXT,
  status TEXT NOT NULL DEFAULT 'rendered' CHECK (status IN ('draft', 'rendered', 'sent', 'failed')),
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. 启用行级安全 (RLS)
ALTER TABLE public.automation_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_reports ENABLE ROW LEVEL SECURITY;

-- 5. RLS 策略 (客户端仅读权限，严禁客户端篡改执行状态与记录)
-- 核心安全约束 (P1 问题 4 修复)：
-- automation_runs 与 daily_reports 对客户端只读 (SELECT USING (auth.uid() = user_id))，
-- 坚决杜绝客户端直接 INSERT / UPDATE / DELETE 运行状态（如 sent、claiming、attempt_count 等），
-- 状态流转与重试推进由受控云端调度服务 (service_role 或 SECURITY DEFINER) 闭环驱动，保护调度状态机！
DROP POLICY IF EXISTS "Users can manage own automation runs" ON public.automation_runs;
DROP POLICY IF EXISTS "Users can view own automation runs" ON public.automation_runs;
CREATE POLICY "Users can view own automation runs"
  ON public.automation_runs FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can view own daily reports" ON public.daily_reports;
CREATE POLICY "Users can view own daily reports"
  ON public.daily_reports FOR SELECT
  USING (auth.uid() = user_id);
