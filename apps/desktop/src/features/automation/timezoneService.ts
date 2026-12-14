/** 将桌面端的时区计算转发给 Supabase 共享实现。 */

export const COMMON_TIMEZONES = [
  { value: 'Asia/Shanghai', label: '北京时间 (UTC+8, Asia/Shanghai)' },
  { value: 'Asia/Hong_Kong', label: '香港时间 (UTC+8, Asia/Hong_Kong)' },
  { value: 'Asia/Tokyo', label: '东京时间 (UTC+9, Asia/Tokyo)' },
  { value: 'Asia/Singapore', label: '新加坡时间 (UTC+8, Asia/Singapore)' },
  { value: 'Europe/London', label: '伦敦时间 (UTC+0/+1, Europe/London)' },
  { value: 'Europe/Paris', label: '巴黎时间 (UTC+1/+2, Europe/Paris)' },
  { value: 'America/New_York', label: '纽约时间 (UTC-5/-4, America/New_York)' },
  { value: 'America/Los_Angeles', label: '洛杉矶时间 (UTC-8/-7, America/Los_Angeles)' },
  { value: 'UTC', label: '标准零时区 (UTC)' },
];

export * from '../../../../../supabase/functions/_shared/timezoneService';
