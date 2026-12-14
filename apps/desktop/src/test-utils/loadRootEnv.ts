/** 从仓库根目录加载测试需要的环境配置。 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function loadRootEnv({ stripQuotes = false } = {}): void {
  const filePath = resolve(process.cwd(), '.env');
  if (!existsSync(filePath)) return;

  for (const line of readFileSync(filePath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const separator = trimmed.indexOf('=');
    if (separator === -1) continue;

    const key = trimmed.slice(0, separator).trim();
    if (process.env[key]) continue;

    let value = trimmed.slice(separator + 1).trim();
    if (stripQuotes && (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    )) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}
