/** 定义课表课程、学期和周次的共享输入及校验。 */

import { z } from 'zod';
import { UUIDv4Schema } from './common';

// 课程单项
export const CourseSchema = z.object({
  id: UUIDv4Schema,
  name: z.string().trim().min(1, '课程名不能为空'),
  teacher: z.string().optional(),
  classroom: z.string().optional(),
  dayOfWeek: z.number().int().min(1).max(7),
  startTime: z.string().regex(/^\d{2}:\d{2}$/, '时间格式必须为 HH:mm'),
  endTime: z.string().regex(/^\d{2}:\d{2}$/, '时间格式必须为 HH:mm'),
  weeks: z.array(z.number().int()).min(1, '排课周次不能为空'),
  weekType: z.enum(['all', 'odd', 'even']).default('all'),
  color: z.string().optional(),
  confidence: z.number().min(0).max(1).optional(),
});
export type Course = z.infer<typeof CourseSchema>;
