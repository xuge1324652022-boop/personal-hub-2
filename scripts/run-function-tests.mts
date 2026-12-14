/** 运行 supabase/functions 下的 Deno 风格测试：优先使用 deno，缺失时用 Node 垫片兜底。 */

import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve('supabase/functions');

function collect(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return collect(path);
    return name.endsWith('_test.ts') ? [path] : [];
  });
}

const files = collect(root).sort();
if (files.length === 0) throw new Error('未找到 Edge Function 测试文件');

const deno = spawnSync('deno', ['--version'], { stdio: 'ignore' });
if (deno.status === 0) {
  const result = spawnSync('deno', ['test', '--allow-env', '--allow-net', ...files], { stdio: 'inherit' });
  process.exit(result.status ?? 1);
}

// 垫片只实现测试用到的 Deno.env / Deno.test，其余 API 出现时让测试显式失败。
const cases: Array<{ name: string; fn: () => Promise<void> | void }> = [];
(globalThis as Record<string, unknown>).Deno = {
  env: {
    get: (key: string) => process.env[key],
    set: (key: string, value: string) => { process.env[key] = value; },
    delete: (key: string) => { delete process.env[key]; },
  },
  test: (name: string, fn: () => Promise<void> | void) => { cases.push({ name, fn }); },
  serve: () => undefined,
};

for (const file of files) await import(pathToFileURL(file).href);

let failed = 0;
for (const { name, fn } of cases) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failed++;
    console.error(`FAIL ${name}`, error);
  }
}
console.log(`Edge Function 测试：${cases.length - failed}/${cases.length} 通过（Node 垫片模式）`);
process.exit(failed === 0 ? 0 : 1);
