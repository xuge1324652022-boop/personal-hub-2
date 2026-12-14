/** 把游戏平台返回的游戏库转换为导入预览数据。 */

export type LibraryImportSource = 'openxbl' | 'legendary';

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function openXblHistoryToImport(value: unknown): string {
  const response = asRecord(value);
  const result = asRecord(response?.content) ?? response;
  if (!Array.isArray(result?.titles)) throw new Error('OpenXBL 未返回可识别的游戏历史。');
  const games = result.titles.flatMap((value) => {
    const item = asRecord(value);
    if (!item || (typeof item.type === 'string' && item.type.toLowerCase() !== 'game')) return [];
    const id = String(item.titleId ?? '');
    if (!/^\d{1,12}$/.test(id) || typeof item.name !== 'string' || !item.name.trim()) return [];
    const history = asRecord(item.titleHistory);
    const minutes = item.minutesPlayed ?? history?.minutesPlayed;
    const playtime = typeof minutes === 'string' && /^\d+$/.test(minutes) ? Number(minutes) : minutes;
    const date = history?.lastTimePlayed ?? item.lastTimePlayed;
    const timestamp = typeof date === 'string' ? Math.floor(Date.parse(date) / 1000) : NaN;
    return [{
      title: item.name,
      platform: 'xbox',
      external_id: id,
      ownership_status: 'played_only',
      playtime_minutes: typeof playtime === 'number' && Number.isSafeInteger(playtime) && playtime >= 0
        && playtime <= 20 * 365 * 24 * 60 ? playtime : null,
      last_played_at: timestamp > 0 && timestamp <= 4_102_444_800 ? timestamp : null,
    }];
  });
  if (!games.length) throw new Error('此账号暂无可导入的 Xbox 游戏记录。');
  return JSON.stringify(games);
}

export function legendaryLibraryToImport(text: string): string {
  let data: unknown;
  try {
    data = JSON.parse(text.trim());
  } catch {
    throw new Error('无法读取 JSON，请选择 Legendary 导出的游戏库文件。');
  }
  if (!Array.isArray(data)) throw new Error('请选择 Legendary 导出的游戏库 JSON 数组。');
  const games = data.flatMap((value) => {
    const item = asRecord(value);
    if (
      typeof item?.app_name !== 'string' || !item.app_name.trim() ||
      typeof item.app_title !== 'string' || !item.app_title.trim() ||
      !Array.isArray(item.dlcs) || item.is_dlc === true
    ) return [];
    return [{
      title: item.app_title,
      platform: 'epic',
      external_id: item.app_name,
      ownership_status: 'owned',
    }];
  });
  if (!games.length) throw new Error('未找到 Epic 游戏条目。请使用 list-games 的导出文件。');
  return JSON.stringify(games);
}
