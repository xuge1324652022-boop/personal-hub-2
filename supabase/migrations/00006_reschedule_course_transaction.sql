-- Personal Hub Database Schema (Supabase PostgreSQL)
-- 00006_reschedule_course_transaction.sql
-- 单周调课事务性原子写入与幂等重试 RPC 函数

-- 1. 调课原子事务函数 (reschedule_course_atomic)
-- 保证更新原课程周次与插入/更新新调课记录处于同一个数据库事务内
-- 任一步失败整笔回滚；通过确定性 ID 保证幂等重试安全；具备严格账号隔离与行锁保护
CREATE OR REPLACE FUNCTION public.reschedule_course_atomic(
  p_source_course_id UUID,
  p_source_updated_weeks INT[],
  p_moved_course JSONB,
  p_simulate_fail_insert BOOLEAN DEFAULT FALSE,
  p_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID;
  v_source RECORD;
  v_moved_id UUID;
  v_moved_weeks INT[];
BEGIN
  -- 1. 确定调用用户上下文 (authenticated 优先，强防跨账号越权)
  IF auth.uid() IS NOT NULL THEN
    v_user_id := auth.uid();
    IF p_user_id IS NOT NULL AND p_user_id <> auth.uid() THEN
      RAISE EXCEPTION '跨账号操作已被拦截：调用者与目标账号不符';
    END IF;
  ELSIF p_user_id IS NOT NULL THEN
    v_user_id := p_user_id;
  ELSIF p_moved_course IS NOT NULL AND p_moved_course->>'user_id' IS NOT NULL THEN
    v_user_id := (p_moved_course->>'user_id')::UUID;
  ELSE
    RAISE EXCEPTION '未提供有效用户凭据';
  END IF;

  -- 2. 悲观行锁校验原课程并确保归属当前用户
  SELECT * INTO v_source
  FROM public.courses
  WHERE id = p_source_course_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION '目标原课程不存在或无权修改 (ID: %)', p_source_course_id;
  END IF;

  -- 3. 步骤一：更新原课程周次（剥离已调课周次）
  UPDATE public.courses
  SET 
    weeks = p_source_updated_weeks,
    version = COALESCE(v_source.version, 1) + 1,
    updated_at = NOW()
  WHERE id = p_source_course_id AND user_id = v_user_id;

  -- 4. 模拟写入故障断点（用于验证事务原子回滚：步骤一更新后故意失败，全事务整笔回滚）
  IF p_simulate_fail_insert THEN
    RAISE EXCEPTION '模拟事务故障：新增课次写入失败 (SIMULATED_INSERT_FAILURE)';
  END IF;

  -- 5. 步骤二：插入或幂等更新新课次记录
  IF p_moved_course IS NOT NULL THEN
    v_moved_id := (p_moved_course->>'id')::UUID;
    IF v_moved_id IS NULL THEN
      RAISE EXCEPTION '调课记录缺少有效主键 ID';
    END IF;

    -- 解析周次数组
    IF p_moved_course->'weeks' IS NOT NULL AND jsonb_typeof(p_moved_course->'weeks') = 'array' THEN
      SELECT ARRAY(SELECT jsonb_array_elements_text(p_moved_course->'weeks')::INT) INTO v_moved_weeks;
    ELSE
      v_moved_weeks := ARRAY[]::INT[];
    END IF;

    INSERT INTO public.courses (
      id,
      user_id,
      semester_id,
      name,
      teacher,
      classroom,
      day_of_week,
      start_time,
      end_time,
      weeks,
      week_type,
      color,
      description,
      source,
      version,
      created_at,
      updated_at
    ) VALUES (
      v_moved_id,
      v_user_id,
      COALESCE((p_moved_course->>'semester_id')::UUID, v_source.semester_id),
      COALESCE(p_moved_course->>'name', v_source.name),
      p_moved_course->>'teacher',
      p_moved_course->>'classroom',
      (p_moved_course->>'day_of_week')::INT,
      (p_moved_course->>'start_time')::TIME,
      (p_moved_course->>'end_time')::TIME,
      v_moved_weeks,
      COALESCE(p_moved_course->>'week_type', 'all'),
      COALESCE(p_moved_course->>'color', v_source.color),
      p_moved_course->>'description',
      COALESCE(p_moved_course->>'source', 'ai'),
      COALESCE((p_moved_course->>'version')::INT, 1),
      NOW(),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      teacher = EXCLUDED.teacher,
      classroom = EXCLUDED.classroom,
      day_of_week = EXCLUDED.day_of_week,
      start_time = EXCLUDED.start_time,
      end_time = EXCLUDED.end_time,
      weeks = EXCLUDED.weeks,
      week_type = EXCLUDED.week_type,
      color = EXCLUDED.color,
      description = EXCLUDED.description,
      version = public.courses.version + 1,
      updated_at = NOW()
    WHERE public.courses.user_id = v_user_id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'source_course_id', p_source_course_id,
    'moved_course_id', v_moved_id
  );
END;
$$;

-- 授权执行权限
GRANT EXECUTE ON FUNCTION public.reschedule_course_atomic TO authenticated, service_role;
