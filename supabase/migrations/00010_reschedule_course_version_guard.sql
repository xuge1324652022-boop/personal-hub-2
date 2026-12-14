-- Personal Hub Database Schema (Supabase PostgreSQL)
-- 00010_reschedule_course_version_guard.sql
-- 为 reschedule_course_atomic 增加乐观锁版本校验：
-- 客户端提交其所见课程 version，服务端在行锁内比较；不一致即拒绝，杜绝多端并发调课相互覆盖。

-- 1. 替换旧版 5 参数函数（带默认值的新参数允许旧的 5 参调用继续解析）
DROP FUNCTION IF EXISTS public.reschedule_course_atomic(UUID, INT[], JSONB, BOOLEAN, UUID);

CREATE OR REPLACE FUNCTION public.reschedule_course_atomic(
  p_source_course_id UUID,
  p_source_updated_weeks INT[],
  p_moved_course JSONB,
  p_simulate_fail_insert BOOLEAN DEFAULT FALSE,
  p_user_id UUID DEFAULT NULL,
  p_expected_source_version INT DEFAULT NULL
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
  -- 1. 严格要求当前会话具备有效的 auth.uid()
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION '未授权操作：必须具备有效的用户会话 (auth.uid() 为空)';
  END IF;

  -- 强防跨账号篡改：若调用端显式传入了 p_user_id，必须与当前会话 auth.uid() 严格一致
  IF p_user_id IS NOT NULL AND p_user_id <> v_user_id THEN
    RAISE EXCEPTION '跨账号操作已被拦截：调用者与目标账号不符';
  END IF;

  -- 若 JSON 中包含 user_id，必须与当前会话 auth.uid() 严格一致
  IF p_moved_course IS NOT NULL AND p_moved_course->>'user_id' IS NOT NULL
     AND (p_moved_course->>'user_id')::UUID <> v_user_id THEN
    RAISE EXCEPTION '跨账号操作已被拦截：调课记录中的 user_id 与当前会话不符';
  END IF;

  -- 2. 悲观行锁校验原课程并确保归属当前用户
  SELECT * INTO v_source
  FROM public.courses
  WHERE id = p_source_course_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION '目标原课程不存在或无权修改 (ID: %)', p_source_course_id;
  END IF;

  -- 3. 乐观锁版本校验：客户端提交的 version 与行锁内的最新 version 不一致即拒绝。
  --    未提交版本 (NULL) 时跳过校验，保持对旧客户端的兼容。
  IF p_expected_source_version IS NOT NULL
     AND COALESCE(v_source.version, 1) <> p_expected_source_version THEN
    RAISE EXCEPTION '课程已被其他设备修改 (本地版本 %, 云端版本 %)，请刷新后重试',
      p_expected_source_version, COALESCE(v_source.version, 1);
  END IF;

  -- 4. 步骤一：更新原课程周次（剥离已调课周次）
  UPDATE public.courses
  SET
    weeks = p_source_updated_weeks,
    version = COALESCE(v_source.version, 1) + 1,
    updated_at = NOW()
  WHERE id = p_source_course_id AND user_id = v_user_id;

  -- 5. 模拟写入故障断点（用于验证事务原子回滚：步骤一更新后故意失败，全事务整笔回滚）
  IF p_simulate_fail_insert THEN
    RAISE EXCEPTION '模拟事务故障：新增课次写入失败 (SIMULATED_INSERT_FAILURE)';
  END IF;

  -- 6. 步骤二：插入或幂等更新新课次记录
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

    -- 写入时强制使用由 auth.uid() 确立的 v_user_id，绝对不采纳未经验证的传入 ID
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

-- 7. 权限控制：显式撤销 PUBLIC 和 anon 执行权限，仅对 authenticated 和 service_role 授权
REVOKE ALL ON FUNCTION public.reschedule_course_atomic(UUID, INT[], JSONB, BOOLEAN, UUID, INT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reschedule_course_atomic(UUID, INT[], JSONB, BOOLEAN, UUID, INT) FROM anon;
GRANT EXECUTE ON FUNCTION public.reschedule_course_atomic(UUID, INT[], JSONB, BOOLEAN, UUID, INT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reschedule_course_atomic(UUID, INT[], JSONB, BOOLEAN, UUID, INT) TO service_role;
