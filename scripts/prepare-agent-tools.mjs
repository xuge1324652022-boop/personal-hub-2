/** 准备代理工作台验收需要的本机工具路径和依赖。 */

import { createRequire } from 'node:module';
import { mkdirSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'apps/desktop/package.json'));
if (process.platform === 'win32' && process.arch === 'x64') {
  const executable = require.resolve('@ccusage/ccusage-win32-x64/bin/ccusage.exe');
  const target = path.join(root, 'apps/desktop/src-tauri/resources/agent-tools');
  mkdirSync(target, { recursive: true });
  copyFileSync(executable, path.join(target, 'ccusage.exe'));
  console.log('Prepared pinned ccusage 20.0.51 native collector.');
}
