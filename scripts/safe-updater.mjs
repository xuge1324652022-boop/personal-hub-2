/**
 * Personal Hub 2.0 独立可靠升级器 (Safe In-Place Updater)
 * 具备以下安全机制：
 * 1. 升级前自动全量备份旧版 app.exe 与本地生产数据库（WAL 一致性快照 + SHA-256）
 * 2. SHA-256 完整性与 Windows PE 文件合法性校验
 * 3. 替换前持久化校验过的恢复清单 (upgrade-manifest.json) 与业务库恢复锁 (.safe-updater-recovery.lock)
 * 4. 替换后拉起新版 app.exe 并等待启动就绪回执，仅在确认启动就绪后才清理清单与锁并报成功
 * 5. 替换失败、首次启动失败或回滚中断后，可自动回滚或随时通过 `--recover` 无损恢复；
 *    恢复完成前桌面端受恢复锁门禁保护，无法打开或误建空业务库挡住恢复。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { backup as backupSqlite, DatabaseSync } from 'node:sqlite';

const VALID_SHA256_RE = /^[0-9A-F]{64}$/;
const VALID_UUID_RE = /^[0-9a-f-]{36}$/;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toUpperCase();
}

function writeJsonAtomic(filePath, payload) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2), { flag: 'wx', flush: true });
    fs.renameSync(tempPath, filePath);
  } finally {
    if (fs.existsSync(tempPath)) {
      try { fs.unlinkSync(tempPath); } catch {}
    }
  }
}

function verifyDatabase(filePath) {
  const db = new DatabaseSync(filePath, { readOnly: true });
  try {
    const rows = db.prepare('PRAGMA quick_check').all();
    if (rows.length !== 1 || rows[0].quick_check !== 'ok') {
      throw new Error('SQLite 快照完整性校验失败');
    }
  } finally {
    db.close();
  }
}

async function snapshotDatabase(source, destination) {
  const staging = destination + '.' + crypto.randomUUID() + '.tmp';
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    await backupSqlite(db, staging);
    verifyDatabase(staging);
    fs.renameSync(staging, destination);
  } finally {
    db.close();
    if (fs.existsSync(staging)) fs.unlinkSync(staging);
  }
}

export class SafeUpdater {
  constructor(options = {}) {
    this.localAppData = options.localAppData ?? (process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Local'));
    this.appDir = path.join(this.localAppData, 'Personal Hub');
    this.installedExe = path.join(this.appDir, 'app.exe');
    this.dbDir = path.join(this.localAppData, 'com.personalhub.desktop');
    this.backupDir = path.join(this.appDir, 'backups');
    this.rollbackJournal = path.join(this.appDir, 'rollback-state.json');
    this.upgradeManifest = path.join(this.appDir, 'upgrade-manifest.json');
    this.recoveryLock = path.join(this.dbDir, '.safe-updater-recovery.lock');
    this.launchTimeoutMs = options.launchTimeoutMs ?? 20_000;
    this.launchVerifier = options.launchVerifier ?? null;
    this.extraLaunchEnv = options.extraLaunchEnv ?? {};
    this.timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  }

  writeRecoveryLock(mode, id, launchToken = null) {
    writeJsonAtomic(this.recoveryLock, {
      version: 1,
      id,
      mode,
      launchToken,
      createdAt: new Date().toISOString(),
    });
  }

  clearRecoveryLock() {
    if (fs.existsSync(this.recoveryLock)) {
      fs.unlinkSync(this.recoveryLock);
    }
  }

  clearUpgradeManifest() {
    if (fs.existsSync(this.upgradeManifest)) {
      fs.unlinkSync(this.upgradeManifest);
    }
  }

  /**
   * 1. 升级前备份旧版程序与用户数据库
   */
  async backup() {
    console.log('[升级器] 1. 正在执行升级前安全备份...');
    fs.mkdirSync(this.backupDir, { recursive: true });

    let exeBackup = null;
    let exeBackupSha256 = null;
    if (fs.existsSync(this.installedExe)) {
      exeBackup = path.join(this.backupDir, `app.exe.${this.timestamp}.bak`);
      fs.copyFileSync(this.installedExe, exeBackup, fs.constants.COPYFILE_EXCL);
      exeBackupSha256 = sha256(exeBackup);
      if (exeBackupSha256 !== sha256(this.installedExe)) throw new Error('旧版程序备份哈希不一致');
      console.log(`✓ 已备份旧版 app.exe -> ${exeBackup}`);
    }

    const dbBackups = [];
    if (fs.existsSync(this.dbDir)) {
      const files = fs.readdirSync(this.dbDir);
      for (const file of files) {
        if (file.endsWith('.sqlite3') || file.endsWith('.db')) {
          const src = path.join(this.dbDir, file);
          const dst = path.join(this.backupDir, `${file}.${this.timestamp}.bak`);
          await snapshotDatabase(src, dst);
          dbBackups.push({ src, dst, sha256: sha256(dst) });
          console.log(`✓ 已备份用户数据库 -> ${dst}`);
        }
      }
    }

    return { exeBackup, exeBackupSha256, dbBackups };
  }

  /**
   * 2. 校验待升级产物合法性 (SHA-256 + PE 头)
   */
  validateNewBinary(newExePath, expectedSha256 = null) {
    console.log(`[升级器] 2. 正在校验新版本二进制: ${newExePath}...`);
    if (!fs.existsSync(newExePath)) {
      throw new Error(`待升级文件不存在: ${newExePath}`);
    }

    const stat = fs.statSync(newExePath);
    if (stat.size < 5 * 1024 * 1024) {
      throw new Error(`新版本体积异常 (小于 5MB): ${stat.size} 字节`);
    }

    // 检查 PE 'MZ' 文件头
    const fd = fs.openSync(newExePath, 'r');
    const header = Buffer.alloc(2);
    fs.readSync(fd, header, 0, 2, 0);
    fs.closeSync(fd);
    if (header[0] !== 0x4D || header[1] !== 0x5A) {
      throw new Error('新版本不是合法的 Windows PE 可执行文件 (缺少 MZ 标识)');
    }

    const hash = sha256(newExePath);
    console.log(`✓ 新版 SHA-256: ${hash}`);
    if (expectedSha256 && hash.toLowerCase() !== expectedSha256.toLowerCase()) {
      throw new Error(`SHA-256 校验不匹配！预期: ${expectedSha256}, 实际: ${hash}`);
    }

    return hash;
  }

  /**
   * 3. 精确终止指定路径的目标应用进程，绝不误杀系统其他 app.exe
   */
  stopInstalledProcess() {
    const findProcesses = () => {
      const psCommand = "$ErrorActionPreference='Stop'; Get-CimInstance Win32_Process -Filter \"name='app.exe'\" | Where-Object { $_.ExecutablePath -eq $env:PH_UPDATER_TARGET_EXE } | Select-Object -ExpandProperty ProcessId";
      const output = execFileSync('powershell.exe', ['-NoProfile', '-Command', psCommand], {
        encoding: 'utf8', windowsHide: true,
        env: { ...process.env, PH_UPDATER_TARGET_EXE: this.installedExe },
      });
      return output.trim().split(/\r?\n/).filter(Boolean);
    };
    for (const pid of findProcesses()) {
      try {
        execFileSync('taskkill.exe', ['/F', '/PID', pid, '/T'], { stdio: 'ignore', windowsHide: true });
      } catch {
        // 最终重新枚举，区分进程自行退出和停止失败。
      }
    }
    if (findProcesses().length) throw new Error('旧版程序仍在运行，已中止升级');
  }

  /**
   * 替换前持久化校验过的恢复清单：确保后续任意阶段崩溃或首次启动失败都可供 `--recover` 完整回滚
   */
  persistUpgradeManifest(backupInfo, targetSha256) {
    if (!VALID_SHA256_RE.test(targetSha256)) {
      throw new Error('目标版本 SHA-256 格式无效，无法写入恢复清单');
    }
    const id = crypto.randomUUID();
    const databases = [];
    for (const { src, dst, sha256: expected } of backupInfo?.dbBackups ?? []) {
      if (
        path.dirname(src) !== this.dbDir ||
        !/\.(?:sqlite3|db)$/i.test(src) ||
        path.dirname(dst) !== this.backupDir ||
        !expected ||
        !VALID_SHA256_RE.test(expected) ||
        sha256(dst) !== expected
      ) {
        throw new Error('写入恢复清单前数据库备份校验失败');
      }
      verifyDatabase(dst);
      databases.push({
        name: path.basename(src),
        backupName: path.basename(dst),
        sha256: expected,
      });
    }

    let executable = null;
    if (backupInfo?.exeBackup) {
      const { exeBackup, exeBackupSha256 } = backupInfo;
      if (
        path.dirname(exeBackup) !== this.backupDir ||
        !/^app\.exe\..+\.bak$/.test(path.basename(exeBackup)) ||
        !exeBackupSha256 ||
        !VALID_SHA256_RE.test(exeBackupSha256) ||
        sha256(exeBackup) !== exeBackupSha256
      ) {
        throw new Error('写入恢复清单前旧版程序备份校验失败');
      }
      executable = {
        name: path.basename(exeBackup),
        sha256: exeBackupSha256,
      };
    }

    const manifest = {
      version: 1,
      id,
      phase: 'applying',
      targetSha256,
      launchToken: null,
      executable,
      databases,
      createdAt: new Date().toISOString(),
    };
    this.writeRecoveryLock('applying', id, null);
    writeJsonAtomic(this.upgradeManifest, manifest);
    console.log(`✓ 已持久化校验过的恢复清单 -> ${this.upgradeManifest}`);
    return manifest;
  }

  readAndValidateUpgradeManifest() {
    if (!fs.existsSync(this.upgradeManifest)) return null;
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(this.upgradeManifest, 'utf8'));
    } catch {
      throw new Error('升级恢复清单 JSON 已损坏，等待人工核验');
    }
    const validName = (value) => typeof value === 'string' && value.length > 0 && value === path.basename(value);
    if (
      manifest?.version !== 1 ||
      !VALID_UUID_RE.test(manifest.id) ||
      !VALID_SHA256_RE.test(manifest.targetSha256) ||
      !Array.isArray(manifest.databases) ||
      new Set(manifest.databases.map((item) => item.name)).size !== manifest.databases.length ||
      manifest.databases.some(
        ({ name, backupName, sha256: hash }) =>
          !validName(name) ||
          !/\.(?:sqlite3|db)$/i.test(name) ||
          !validName(backupName) ||
          !backupName.endsWith('.bak') ||
          !VALID_SHA256_RE.test(hash)
      ) ||
      (manifest.executable &&
        (!validName(manifest.executable.name) ||
          !/^app\.exe\..+\.bak$/.test(manifest.executable.name) ||
          !VALID_SHA256_RE.test(manifest.executable.sha256)))
    ) {
      throw new Error('升级恢复清单字段无效，等待人工核验');
    }

    const exeBackup = manifest.executable ? path.join(this.backupDir, manifest.executable.name) : null;
    const exeBackupSha256 = manifest.executable ? manifest.executable.sha256 : null;
    if (exeBackup && (!fs.existsSync(exeBackup) || sha256(exeBackup) !== exeBackupSha256)) {
      throw new Error('恢复清单中旧版程序备份缺失或哈希不一致');
    }

    const dbBackups = manifest.databases.map(({ name, backupName, sha256: expected }) => {
      const dst = path.join(this.backupDir, backupName);
      if (!fs.existsSync(dst) || sha256(dst) !== expected) {
        throw new Error(`恢复清单中数据库备份缺失或哈希不一致: ${backupName}`);
      }
      verifyDatabase(dst);
      return {
        src: path.join(this.dbDir, name),
        dst,
        sha256: expected,
      };
    });

    return {
      manifest,
      backupInfo: {
        exeBackup,
        exeBackupSha256,
        dbBackups,
      },
    };
  }

  /**
   * 5. 启动新版 app.exe 并等待应用初始化完成签发启动就绪回执
   */
  async launchAndVerifyStartup(manifest) {
    const launchToken = crypto.randomBytes(32).toString('hex');
    const readyFile = path.join(this.appDir, `launch-ready.${manifest.id}.json`);
    if (fs.existsSync(readyFile)) fs.unlinkSync(readyFile);

    const updatedManifest = {
      ...manifest,
      phase: 'verifying_launch',
      launchToken,
    };
    this.writeRecoveryLock('verifying_launch', manifest.id, launchToken);
    writeJsonAtomic(this.upgradeManifest, updatedManifest);

    try {
      if (this.launchVerifier) {
        const receipt = await this.launchVerifier({
          installedExe: this.installedExe,
          launchToken,
          readyFile,
          manifest: updatedManifest,
          updater: this,
        });
        if (!receipt || receipt.status !== 'ready' || receipt.launchToken !== launchToken) {
          throw new Error('新版应用未返回有效的启动就绪回执');
        }
        return receipt;
      }

      console.log('[升级器] 5. 正在启动新版应用并等待启动就绪回执...');
      let exited = false;
      let exitCode = null;
      let spawnErr = null;

      const child = spawn(this.installedExe, [], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        env: {
          ...process.env,
          PH_LOCALAPPDATA: this.localAppData,
          PH_UPDATER_LAUNCH_TOKEN: launchToken,
          PH_UPDATER_READY_FILE: readyFile,
          ...this.extraLaunchEnv,
        },
      });

      child.once('error', (err) => {
        spawnErr = err;
        exited = true;
      });
      child.once('exit', (code) => {
        exitCode = code;
        exited = true;
      });

      const deadline = Date.now() + this.launchTimeoutMs;
      while (Date.now() < deadline) {
        if (fs.existsSync(readyFile)) {
          let receipt = null;
          try {
            receipt = JSON.parse(fs.readFileSync(readyFile, 'utf8'));
          } catch {
            // 文件仍在落盘或不可解析，稍后再读
          }
          if (receipt) {
            const expectedExe = path.resolve(this.installedExe).toLowerCase();
            const reportedExe = typeof receipt.exePath === 'string'
              ? path.resolve(receipt.exePath).toLowerCase()
              : '';
            if (
              receipt.status === 'ready' &&
              receipt.launchToken === launchToken &&
              Number.isInteger(receipt.pid) &&
              receipt.pid > 0 &&
              reportedExe === expectedExe
            ) {
              child.unref();
              console.log(`✓ 已收到新版应用启动就绪回执 (PID=${receipt.pid})`);
              return receipt;
            }
            throw new Error('启动就绪回执校验失败（令牌或可执行文件路径不匹配）');
          }
        }

        if (spawnErr) {
          throw new Error(`新版应用启动进程创建失败: ${spawnErr.message}`);
        }
        if (exited) {
          throw new Error(`新版应用在签发启动就绪回执前异常退出 (exitCode=${exitCode})`);
        }
        await sleep(120);
      }

      throw new Error(`等待新版应用启动就绪回执超时 (${this.launchTimeoutMs}ms)`);
    } finally {
      if (fs.existsSync(readyFile)) {
        try { fs.unlinkSync(readyFile); } catch {}
      }
    }
  }

  async upgrade(newExePath, expectedSha256 = null) {
    if (await this.recover()) {
      throw new Error('检测到此前未完成的升级或回滚并已自动恢复，请确认业务数据正常后重新发起升级');
    }
    const validatedHash = this.validateNewBinary(newExePath, expectedSha256);
    this.stopInstalledProcess();
    const backupInfo = await this.backup();
    const manifest = this.persistUpgradeManifest(backupInfo, validatedHash);

    try {
      this.applyUpdate(newExePath, backupInfo, validatedHash);
      const receipt = await this.launchAndVerifyStartup(manifest);
      // 仅在收到有效启动就绪回执后才清理恢复清单与锁并宣告成功
      this.clearUpgradeManifest();
      this.clearRecoveryLock();
      return { ...backupInfo, manifestId: manifest.id, launchReceipt: receipt };
    } catch (error) {
      console.error(`[升级器] 升级或首次启动校验失败 (${error.message})，开始基于持久化恢复清单自动回滚...`);
      this.writeRecoveryLock('rolling_back', manifest.id, null);
      try {
        this.stopInstalledProcess();
      } catch {
        // 继续尝试回滚并在 recoverRollback 中再次校验进程停止
      }
      await this.rollback(backupInfo);
      throw new Error(`升级失败并已自动回滚至旧版本: ${error.message}`);
    }
  }

  /**
   * 4. 原子文件替换（先写入临时文件校验完整性，再原子交换，杜绝半截损坏）
   */
  applyUpdate(newExePath, backupInfo, validatedHash = sha256(newExePath)) {
    console.log('[升级器] 4. 正在关闭旧进程并执行原子文件替换...');
    this.stopInstalledProcess();

    const tempTarget = path.join(this.appDir, `app.exe.${this.timestamp}.tmp`);

    try {
      fs.copyFileSync(newExePath, tempTarget, fs.constants.COPYFILE_EXCL);
      if (sha256(tempTarget) !== validatedHash) {
        throw new Error('临时落地文件哈希不匹配，写入可能已被中断！');
      }

      // 同目录直接替换，避免先移走旧版再安装新版的空窗。
      fs.renameSync(tempTarget, this.installedExe);
      console.log('✓ 已替换程序文件');
    } catch (error) {
      if (fs.existsSync(tempTarget) && fs.statSync(tempTarget).isFile()) fs.unlinkSync(tempTarget);
      if (!fs.existsSync(this.installedExe)) this.restoreExecutable(backupInfo);
      throw error;
    }
  }

  restoreExecutable(backupInfo) {
    if (!backupInfo?.exeBackup) return;
    const { exeBackup, exeBackupSha256 } = backupInfo;
    if (!exeBackupSha256 || sha256(exeBackup) !== exeBackupSha256) {
      throw new Error('旧版程序备份哈希校验失败');
    }
    if (fs.existsSync(this.installedExe) && sha256(this.installedExe) === exeBackupSha256) return;
    const temporary = this.installedExe + '.' + crypto.randomUUID() + '.restore';
    try {
      fs.copyFileSync(exeBackup, temporary, fs.constants.COPYFILE_EXCL);
      if (sha256(temporary) !== exeBackupSha256) throw new Error('恢复程序的哈希校验失败');
      fs.renameSync(temporary, this.installedExe);
      console.log('✓ 已回滚旧版 app.exe');
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
  }

  async rollback(backupInfo) {
    if (await this.recoverRollback()) return;
    this.stopInstalledProcess();
    const id = crypto.randomUUID();
    const staged = [];
    const journalTemp = this.rollbackJournal + '.' + id + '.tmp';
    let published = false;
    // 在任何数据库改名动作之前先落下 rolling_back 锁，确保回滚中断后桌面端无法打开或误建空库
    this.writeRecoveryLock('rolling_back', id, null);
    try {
      for (const { src, dst, sha256: expected } of backupInfo?.dbBackups ?? []) {
        if (
          path.dirname(src) !== this.dbDir ||
          !/\.(?:sqlite3|db)$/i.test(src) ||
          path.dirname(dst) !== this.backupDir ||
          !expected ||
          sha256(dst) !== expected
        ) {
          throw new Error('备份路径或哈希校验失败');
        }
        const temporary = src + '.' + id + '.restore';
        await snapshotDatabase(dst, temporary);
        staged.push({ name: path.basename(src), sha256: sha256(temporary) });
      }
      const exeBackup = backupInfo?.exeBackup ?? null;
      if (
        exeBackup &&
        (path.dirname(exeBackup) !== this.backupDir ||
          sha256(exeBackup) !== backupInfo.exeBackupSha256)
      ) {
        throw new Error('程序备份路径或哈希校验失败');
      }
      const plan = {
        id,
        databases: staged,
        executable: exeBackup ? { name: path.basename(exeBackup), sha256: backupInfo.exeBackupSha256 } : null,
      };
      fs.writeFileSync(journalTemp, JSON.stringify(plan), { flag: 'wx', flush: true });
      // 以完整文件发布日志；若已有日志，让现有恢复优先。
      fs.linkSync(journalTemp, this.rollbackJournal);
      published = true;
      await this.recoverRollback();
    } finally {
      if (fs.existsSync(journalTemp)) fs.unlinkSync(journalTemp);
      if (!published) {
        for (const { name } of staged) {
          const temporary = path.join(this.dbDir, name) + '.' + id + '.restore';
          if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
        }
        // 未能发布 rollback-state 且不存在持久化清单时才解除本次预加锁
        if (!fs.existsSync(this.rollbackJournal) && !fs.existsSync(this.upgradeManifest)) {
          this.clearRecoveryLock();
        }
      }
    }
  }

  /**
   * 统一恢复入口（供 `--recover` 与升级前置检查调用）：
   * 1. 若存在中断的 rollback-state.json，优先续跑完成回滚；
   * 2. 若存在未确认就绪的 upgrade-manifest.json（例如首次启动崩溃或升级器被强杀），基于校验清单执行完整回滚；
   * 3. 若仅残留收尾前中断留下的孤立恢复锁且确认无未完成 `.restore` 文件，清理锁恢复正常访问。
   */
  async recover() {
    if (await this.recoverRollback()) {
      return true;
    }
    const pendingManifest = this.readAndValidateUpgradeManifest();
    if (pendingManifest) {
      console.log(`[升级器] 检测到未确认启动就绪的升级恢复清单 (${pendingManifest.manifest.id})，开始执行回滚恢复...`);
      await this.rollback(pendingManifest.backupInfo);
      return true;
    }
    if (fs.existsSync(this.recoveryLock)) {
      const danglingRestores = fs.existsSync(this.dbDir)
        ? fs.readdirSync(this.dbDir).filter((name) => name.endsWith('.restore'))
        : [];
      if (danglingRestores.length > 0) {
        throw new Error(`发现未清理的回滚临时快照 (${danglingRestores.join(', ')})，等待人工核验`);
      }
      this.clearRecoveryLock();
      console.log('✓ 已清理孤立的升级恢复锁');
      return true;
    }
    return false;
  }

  async recoverRollback() {
    if (!fs.existsSync(this.rollbackJournal)) return false;
    this.stopInstalledProcess();
    const plan = JSON.parse(fs.readFileSync(this.rollbackJournal, 'utf8'));
    const validHash = (value) => typeof value === 'string' && VALID_SHA256_RE.test(value);
    const validName = (value) => typeof value === 'string' && value === path.basename(value);
    if (
      !VALID_UUID_RE.test(plan.id) ||
      !Array.isArray(plan.databases) ||
      new Set(plan.databases.map((item) => item.name)).size !== plan.databases.length ||
      plan.databases.some(({ name, sha256: hash }) => !validName(name) || !/\.(?:sqlite3|db)$/i.test(name) || !validHash(hash)) ||
      (plan.executable && (!validName(plan.executable.name) || !/^app\.exe\..+\.bak$/.test(plan.executable.name) || !validHash(plan.executable.sha256)))
    ) {
      throw new Error('回滚日志无效，等待人工核验');
    }
    // 续跑回滚期间确保恢复锁处于 rolling_back，阻止桌面端在恢复完成前打开业务库
    this.writeRecoveryLock('rolling_back', plan.id, null);

    const executable = plan.executable && {
      exeBackup: path.join(this.backupDir, plan.executable.name),
      exeBackupSha256: plan.executable.sha256,
    };
    if (executable && sha256(executable.exeBackup) !== executable.exeBackupSha256) {
      throw new Error('回滚程序备份哈希不一致');
    }

    const databases = plan.databases.map(({ name, sha256: hash }) => {
      const src = path.join(this.dbDir, name);
      const temporary = src + '.' + plan.id + '.restore';
      const staged = fs.existsSync(temporary);
      if (sha256(staged ? temporary : src) !== hash) throw new Error('回滚快照哈希不一致');
      return { src, temporary, staged };
    });
    for (const { src, temporary, staged } of databases) {
      if (!staged) continue; // 快照已换入，可能只剩其他数据库或程序尚未完成。
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        const original = src + suffix;
        if (!fs.existsSync(original)) continue;
        const previous = original + '.' + plan.id + '.pre-rollback';
        if (fs.existsSync(previous)) throw new Error('恢复期间源数据库发生变化，等待人工核验');
        fs.renameSync(original, previous);
      }
      fs.renameSync(temporary, src);
    }
    this.restoreExecutable(executable);
    // 严格按顺序收尾：先删回滚日志与升级清单，全部落定后最后解锁业务库访问
    fs.unlinkSync(this.rollbackJournal);
    this.clearUpgradeManifest();
    this.clearRecoveryLock();
    console.log('✓ 已恢复校验过的 SQLite 快照，原文件保留为 .pre-rollback');
    return true;
  }
}

// CLI 执行入口
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const targetExe = process.argv[2] || path.resolve(process.cwd(), 'apps/desktop/src-tauri/target/release/app.exe');
  const expectedSha = process.argv[3] || null;
  const updater = new SafeUpdater();
  try {
    if (process.argv[2] === '--recover') {
      if (!(await updater.recover())) console.log('没有待继续的回滚或升级恢复清单');
    } else {
      await updater.upgrade(targetExe, expectedSha);
    }
    console.log('=== Personal Hub 升级圆满完成！===');
  } catch (e) {
    console.error('升级失败:', e.message);
    process.exit(1);
  }
}
