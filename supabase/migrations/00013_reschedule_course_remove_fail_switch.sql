-- Personal Hub Database Schema (Supabase PostgreSQL)
-- 00013_reschedule_course_remove_fail_switch.sql
-- P1-6：移除生产调课 RPC 的模拟故障分支。
-- 为兼容已发布客户端，函数签名暂时保留 p_simulate_fail_insert，但该参数被完全忽略，
-- 不再可能触发任何人为故障；客户端已停止发送该参数。
-- 后续移除条件：确认所有已发布桌面客户端版本均不再发送该参数后，可删除该形参并重建函数。

CREATE OR REPLACE FUNCTION public.reschedule_course_atomic(
  p_source_course_id UUID,
  p_source_updated_weeks INT[],
  p_moved_course JSONB,
  p_simulate_fail_insert BOOLEAN DEFAULT FALSE, -- 兼容旧客户端，已忽略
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
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION '未授权操作：必须具备有效的用户会话 (auth.uid() 为空)';
  END IF;

  IF p_user_id IS NOT NULL AND p_user_id <> v_user_id THEN
    RAISE EXCEPTION '跨账号操作已被拦截：调用者与目标账号不符';
  END IF;

  IF p_moved_course IS NOT NULL AND p_moved_course->>'user_id' IS NOT NULL
     AND (p_moved_course->>'user_id')::UUID <> v_user_id THEN
    RAISE EXCEPTION '跨账号操作已被拦截：调课记录中的 user_id 与当前会话不符';
  END IF;

  SELECT * INTO v_source
  FROM public.courses
  WHERE id = p_source_course_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION '目标原课程不存在或无权修改 (ID: %)', p_source_course_id;
  END IF;

  IF p_expected_source_version IS NOT NULL
     AND COALESCE(v_source.version, 1) <> p_expected_source_version THEN
    RAISE EXCEPTION '课程已被其他设备修改 (本地版本 %, 云端版本 %)，请刷新后重试',
      p_expected_source_version, COALESCE(v_source.version, 1);
  END IF;

  UPDATE public.courses
  SET
    weeks = p_source_updated_weeks,
    version = COALESCE(v_source.version, 1) + 1,
    updated_at = NOW()
  WHERE id = p_source_course_id AND user_id = v_user_id;

  IF p_moved_course IS NOT NULL THEN
    v_moved_id := (p_moved_course->>'id')::UUID;
    IF v_moved_id IS NULL THEN
      RAISE EXCEPTION '调课记录缺少有效主键 ID';
    END IF;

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
    IF NOT FOUND THEN
      RAISE EXCEPTION '目标新课次已存在且当前账号无权修改';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'source_course_id', p_source_course_id,
    'moved_course_id', v_moved_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reschedule_course_atomic(UUID, INT[], JSONB, BOOLEAN, UUID, INT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reschedule_course_atomic(UUID, INT[], JSONB, BOOLEAN, UUID, INT) FROM anon;
GRANT EXECUTE ON FUNCTION public.reschedule_course_atomic(UUID, INT[], JSONB, BOOLEAN, UUID, INT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reschedule_course_atomic(UUID, INT[], JSONB, BOOLEAN, UUID, INT) TO service_role;

COMMENT ON FUNCTION public.reschedule_course_atomic(UUID, INT[], JSONB, BOOLEAN, UUID, INT)
  IS '原子调课。p_simulate_fail_insert 仅为旧客户端兼容保留且已被忽略，确认旧版本全部退役后移除。';
