-- Personal Hub Database Schema (Supabase PostgreSQL)
-- 00002_schedule_and_semesters.sql
-- 学期配置与课程扩展迁移

-- 1. 学期配置表 (关联 auth.users)
CREATE TABLE IF NOT EXISTS public.semesters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  start_date DATE NOT NULL,
  total_weeks INT NOT NULL DEFAULT 20 CHECK (total_weeks BETWEEN 1 AND 30),
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. 课程表 (courses) 扩展字段补充
ALTER TABLE public.courses ADD COLUMN IF NOT EXISTS semester_id UUID REFERENCES public.semesters(id) ON DELETE SET NULL;
ALTER TABLE public.courses ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.courses ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'import';
ALTER TABLE public.courses ADD COLUMN IF NOT EXISTS import_batch_id UUID;
ALTER TABLE public.courses ADD COLUMN IF NOT EXISTS raw_location TEXT;
ALTER TABLE public.courses ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;

-- 3. 启用行级安全 (RLS)
ALTER TABLE public.semesters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courses ENABLE ROW LEVEL SECURITY;

-- 4. 幂等 RLS 策略配置 (仅允许访问本人的学期与课程)
DROP POLICY IF EXISTS "Users can manage own semesters" ON public.semesters;
CREATE POLICY "Users can manage own semesters" ON public.semesters FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can manage own courses" ON public.courses;
CREATE POLICY "Users can manage own courses" ON public.courses FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
