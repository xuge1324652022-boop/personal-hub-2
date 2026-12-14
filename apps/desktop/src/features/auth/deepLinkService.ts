/** 解析和验证认证深链接，将可信的密码恢复回调交给应用。 */

import { customCloud } from './cloudProfile';
import { isTauriEnvironment } from '@/shared/tauriEnvironment';
import { readStorageString, removeStorageKey, writeStorageString } from '@/shared/safeStorage';
/**
 * Personal Hub Desktop - Deep Link 服务
 * 负责桌面端自定义协议 (personalhub://) 的监听、参数提取、安全校验与敏感凭据清洗。
 * 遵循官方规范：https://v2.tauri.app/plugin/deep-linking/ 与 https://supabase.com/docs/guides/auth/passwords
 */

export type RecoveryCallbackStage =
  | 'IDLE'               // 初始闲置
  | 'LINK_DETECTED'      // 侦测到深层链接
  | 'PARSING_URL'        // 解析 URL 结构与安全白名单
  | 'PARSE_FAILED'       // URL 校验或解析失败
  | 'PARSE_SUCCESS'      // URL 解析成功，已提取凭证
  | 'EXCHANGING_SESSION' // 正在隔离客户端中建立/交换恢复会话
  | 'SESSION_READY'      // 恢复会话就绪，等待输入新密码
  | 'UPDATING_PASSWORD'  // 正在提交新密码
  | 'PASSWORD_UPDATED'   // 密码重置成功终结
  | 'FAILED';            // 发生异常失败

export interface RecoveryDiagnostics {
  stage: RecoveryCallbackStage;
  timestamp: string;
  source?: 'cold_start' | 'runtime_listener' | 'manual_test';
  sanitizedUrl?: string; // 绝不包含明文 token/code，仅保留 scheme, host, path 与脱敏标记
  hasAccessToken: boolean;
  hasRefreshToken: boolean;
  hasTokenHash: boolean;
  hasCode: boolean;
  tokenFingerprint?: string; // 仅取前 4 位和后 4 位，中间 ***
  errorCode?: string;
  errorMessage?: string;
}

export interface ParsedRecoveryParams {
  isValid: boolean;
  ignoreAutomaticCallback?: boolean;
  type?: string;
  accessToken?: string;
  refreshToken?: string;
  tokenHash?: string;
  code?: string;
  errorCode?: string;
  errorDescription?: string;
  sanitizedUrl?: string;
  source?: 'cold_start' | 'runtime_listener' | 'manual_test';
}

// 记录已消费的 Token 摘要，防止重复执行相同恢复链接
const consumedTokenSet = new Set<string>();
const recoveryRequestKey = 'personalhub.password-recovery-requested-at';

export function notePasswordRecoveryRequest() {
  writeStorageString(recoveryRequestKey, String(Date.now()));
}

function consumeRecentPasswordRecoveryRequest(): boolean {
  const requestedAt = Number(readStorageString(recoveryRequestKey));
  removeStorageKey(recoveryRequestKey);
  const age = Date.now() - requestedAt;
  return requestedAt > 0 && age >= 0 && age < 60 * 60 * 1000;
}

/**
 * 脱敏清洗 URL (仅保留结构与脱敏标记，绝不在日志或状态中输出敏感凭证明文)
 */
export function sanitizeUrlForDiagnostics(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '[EMPTY_URL]';

  try {
    let clean = rawUrl.trim();
    if ((clean.startsWith('"') && clean.endsWith('"')) || (clean.startsWith("'") && clean.endsWith("'"))) {
      clean = clean.slice(1, -1).trim();
    }
    const u = new URL(clean);

    // 脱敏 Hash
    let sanitizedHash = '';
    if (u.hash) {
      const hStr = u.hash.startsWith('#') ? u.hash.slice(1) : u.hash;
      const hParams = new URLSearchParams(hStr);
      const maskedParts: string[] = [];
      hParams.forEach((val, key) => {
        const lowerKey = key.toLowerCase();
        if (lowerKey.includes('token') || lowerKey.includes('secret') || lowerKey === 'code') {
          const fingerprint = val.length > 8 ? `${val.slice(0, 4)}...${val.slice(-4)}` : '***';
          maskedParts.push(`${key}=[PRESENT:${fingerprint},len=${val.length}]`);
        } else {
          maskedParts.push(`${key}=${val}`);
        }
      });
      sanitizedHash = '#' + maskedParts.join('&');
    }

    // 脱敏 Search Query
    const maskedQueryParts: string[] = [];
    u.searchParams.forEach((val, key) => {
      const lowerKey = key.toLowerCase();
      if (lowerKey.includes('token') || lowerKey.includes('secret') || lowerKey === 'code') {
        const fingerprint = val.length > 8 ? `${val.slice(0, 4)}...${val.slice(-4)}` : '***';
        maskedQueryParts.push(`${key}=[PRESENT:${fingerprint},len=${val.length}]`);
      } else {
        maskedQueryParts.push(`${key}=${val}`);
      }
    });
    const sanitizedSearch = maskedQueryParts.length > 0 ? '?' + maskedQueryParts.join('&') : '';

    return `${u.protocol}//${u.host}${u.pathname}${sanitizedSearch}${sanitizedHash}`;
  } catch {
    return '[INVALID_URL_SYNTAX]';
  }
}

/**
 * 校验自定义协议路径与主机名
 * 仅允许：
 * 1. personalhub://auth/callback
 * 2. personalhub:///auth/callback
 * 3. personalhub://reset-password
 * 4. personalhub:///reset-password
 * 绝不允许携带外部 host (如 personalhub://evil.com/auth/callback) 或未知路径
 */
function isValidCustomSchemeUrl(parsedUrl: URL): boolean {
  if (parsedUrl.protocol !== 'personalhub:') return false;

  const host = parsedUrl.host ? parsedUrl.host.toLowerCase() : '';
  const pathname = parsedUrl.pathname.toLowerCase().replace(/\/+$/, '');

  // personalhub://auth/callback -> host: 'auth', pathname: '/callback'
  if (host === 'auth' && (pathname === '/callback' || pathname === 'callback' || pathname === '')) {
    return true;
  }
  // personalhub:///auth/callback -> host: '', pathname: '/auth/callback'
  if ((host === '' || host === '/') && (pathname === '/auth/callback' || pathname === 'auth/callback')) {
    return true;
  }
  // personalhub://reset-password -> host: 'reset-password', pathname: '' 或 '/'
  if (host === 'reset-password' && (pathname === '' || pathname === '/')) {
    return true;
  }
  // personalhub:///reset-password -> host: '', pathname: '/reset-password'
  if ((host === '' || host === '/') && (pathname === '/reset-password' || pathname === 'reset-password')) {
    return true;
  }

  return false;
}

/**
 * 校验 HTTP/HTTPS 外部链接（用户从浏览器手动粘贴时的兜底白名单）
 * 仅允许受信任的 Supabase 域名或本地开发域名，且路径必须为授权认证端点
 */
function isValidHttpSchemeUrl(parsedUrl: URL): boolean {
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') return false;

  const hostname = parsedUrl.hostname.toLowerCase();
  const pathname = parsedUrl.pathname.toLowerCase().replace(/\/+$/, '');

  // 1. 域名白名单核验：
  if (customCloud && (parsedUrl.origin !== customCloud.url || parsedUrl.username || parsedUrl.password)) return false;
  const isLocal = hostname === 'localhost' || hostname === '127.0.0.1';
  if (parsedUrl.username || parsedUrl.password || (!isLocal && parsedUrl.protocol !== 'https:')) return false;

  let isConfiguredHost = false;
  try {
    const envUrl = customCloud?.url ||
      (typeof import.meta !== 'undefined' && import.meta.env?.VITE_SUPABASE_URL) ||
      (typeof process !== 'undefined' && process.env?.VITE_SUPABASE_URL) ||
      '';
    if (envUrl) {
      const parsedEnv = new URL(envUrl);
      if (parsedEnv.origin === parsedUrl.origin) {
        isConfiguredHost = true;
      }
    }
  } catch {
    // 忽略异常
  }

  if (!isConfiguredHost) {
    return false;
  }

  // 2. 必须为授权回调路径
  const isAllowedPath =
    pathname === '/auth/v1/verify' ||
    pathname === '/auth/callback' ||
    pathname === '/reset-password';

  return isAllowedPath;
}

/**
 * 校验并解析深层链接或手动传递的回调 URL
 * 严格审查 scheme, host, path, type 与敏感参数
 */
export function parseRecoveryUrl(
  rawUrl: string,
  source: 'cold_start' | 'runtime_listener' | 'manual_test' = 'manual_test'
): ParsedRecoveryParams {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return {
      isValid: false,
      errorDescription: '无效的重置链接格式 (链接为空或格式非法)',
      source,
    };
  }

  let trimmed = rawUrl.trim();
  // 剥除 Windows 命令行环境可能包裹的外层引号
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    trimmed = trimmed.slice(1, -1).trim();
  }

  const sanitizedUrl = sanitizeUrlForDiagnostics(trimmed);

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    return {
      isValid: false,
      errorDescription: '链接格式解析失败，请检查 URL 是否完整',
      sanitizedUrl,
      source,
    };
  }

  // 1. 协议白名单核验：仅允许 personalhub: 或受信任的 http/https (浏览器保底复制)
  const isCustomScheme = parsedUrl.protocol === 'personalhub:';
  const isHttpScheme = parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:';

  if (!isCustomScheme && !isHttpScheme) {
    return {
      isValid: false,
      errorDescription: `非法协议 scheme [${parsedUrl.protocol}]，仅允许 personalhub: 自定义协议`,
      sanitizedUrl,
      source,
    };
  }

  // 2. 路径与主机名安全白名单严格核验
  if (isCustomScheme && !isValidCustomSchemeUrl(parsedUrl)) {
    return {
      isValid: false,
      errorDescription: '自定义协议路径不合法或包含非法主机名，仅允许 personalhub://auth/callback',
      sanitizedUrl,
      source,
    };
  }

  if (isHttpScheme && !isValidHttpSchemeUrl(parsedUrl)) {
    return {
      isValid: false,
      errorDescription: '非受信任的认证域名或非法回调路径，已安全拦截外部网站链接',
      sanitizedUrl,
      source,
    };
  }

  // 3. 提取参数：优先解析 hash fragment (#access_token=...), 次之解析 query params (?token_hash=... 或 ?code=...)
  const params = new URLSearchParams();

  // 解析 Hash (Supabase 默认将敏感 token 放在 fragment 中以防泄漏给 Web 服务器)
  if (parsedUrl.hash) {
    const hashString = parsedUrl.hash.startsWith('#')
      ? parsedUrl.hash.slice(1)
      : parsedUrl.hash;
    const hashParams = new URLSearchParams(hashString);
    hashParams.forEach((val, key) => params.set(key, val));
  }

  // 解析 Query Params
  parsedUrl.searchParams.forEach((val, key) => {
    if (!params.has(key)) {
      params.set(key, val);
    }
  });

  // 4. 检查是否有错误回传 (如 Supabase 回调 error=access_denied&error_code=otp_expired)
  const type = params.get('type');
  const error = params.get('error');
  const errorCode = params.get('error_code');
  const errorDescription = params.get('error_description');

  if (error || errorCode) {
    const explicitRecovery = type === 'recovery' || (!type && (
      parsedUrl.hostname === 'reset-password' || parsedUrl.pathname === '/reset-password'
    ));
    const recentRecovery = !type && !explicitRecovery && source !== 'manual_test'
      && consumeRecentPasswordRecoveryRequest();
    let errorMsg = errorDescription
      ? errorDescription.replace(/\+/g, ' ')
      : (error || '重置认证失败');
    if (
      errorCode === 'otp_expired' ||
      errorMsg.toLowerCase().includes('expired') ||
      errorMsg.toLowerCase().includes('invalid')
    ) {
      errorMsg = `重置链接已失效或已过期，请重新申请 (${errorMsg})`;
    }
    return {
      isValid: false,
      ignoreAutomaticCallback: !explicitRecovery && !recentRecovery,
      errorCode: errorCode || error || undefined,
      errorDescription: errorMsg,
      sanitizedUrl,
      source,
    };
  }

  // 5. 严格核验类型必须为 recovery (严禁默认，防混入普通登录或 OAuth 回调)
  if (type !== 'recovery') {
    return {
      isValid: false,
      ignoreAutomaticCallback: true,
      errorDescription: type
        ? `链接类型非密码恢复 (type 必须为 recovery，当前为 ${type})，禁止混用普通认证会话`
        : '链接缺少明确的 recovery 类型标识 (缺少 type=recovery)，已安全拒绝处理',
      sanitizedUrl,
      source,
    };
  }

  if (source !== 'manual_test') consumeRecentPasswordRecoveryRequest();

  const accessToken = params.get('access_token') || undefined;
  const refreshToken = params.get('refresh_token') || undefined;
  const tokenHash = params.get('token_hash') || undefined;
  const code = params.get('code') || undefined;

  // 必须具备有效凭证 (access_token 或 token_hash)
  // PKCE code 场景：由于隔离恢复客户端没有原发起上下文中的 code_verifier，无法完成真实交换，明确拦截并提示不支持
  if (code && !accessToken && !tokenHash) {
    return {
      isValid: false,
      errorDescription:
        '检测到 PKCE 授权码回调，但恢复客户端缺少 code_verifier 上下文，暂不支持此回调格式。请使用邮件自带的标准链接重置。',
      sanitizedUrl,
      source,
    };
  }

  if (!accessToken && !tokenHash) {
    return {
      isValid: false,
      errorDescription: '重置链接中缺少有效认证令牌 (缺少 access_token 或 token_hash)',
      sanitizedUrl,
      source,
    };
  }

  // 6. 重复使用拦截 (去重保护)
  const tokenFingerprint = accessToken ? accessToken.slice(-16) : (tokenHash || '');
  if (consumedTokenSet.has(tokenFingerprint)) {
    return {
      isValid: false,
      errorDescription: '该密码重置链接已被使用，请勿重复操作',
      sanitizedUrl,
      source,
    };
  }

  return {
    isValid: true,
    type: 'recovery',
    accessToken,
    refreshToken,
    tokenHash,
    sanitizedUrl,
    source,
  };
}

/**
 * 标记特定 Token 为已消费
 */
export function markTokenConsumed(accessToken?: string, tokenHash?: string): void {
  const tokenFingerprint = accessToken ? accessToken.slice(-16) : (tokenHash || '');
  if (tokenFingerprint) {
    consumedTokenSet.add(tokenFingerprint);
  }
}

/**
 * 清除已记录的已消费 Token (测试用)
 */
export function clearConsumedTokensForTest(): void {
  consumedTokenSet.clear();
}

// 记录当前活跃的 Deep Link 监听回调
const activeListeners = new Set<(params: ParsedRecoveryParams) => void>();

// 测试注入专用的冷启动与运行时 mock 句柄
let mockColdStartUrlsForTest: string[] | null = null;
const mockRuntimeListeners: Set<(urls: string[]) => void> = new Set();

// The native snapshot can still hold the last URL after the listener is reattached.
let nativeSnapshotHandled = false;

/**
 * 供测试环境注入冷启动模拟链接
 */
export function setMockColdStartUrlsForTest(urls: string[] | null): void {
  mockColdStartUrlsForTest = urls;
}

/**
 * 供测试环境模拟触发运行时的 onOpenUrl 事件
 */
export function triggerMockRuntimeUrlsForTest(urls: string[]): void {
  for (const listener of mockRuntimeListeners) {
    try {
      listener(urls);
    } catch (err) {
      console.warn('[DeepLinkTest] mockRuntime 触发异常:', err);
    }
  }
}

/**
 * 供端到端 / 组件挂载测试模拟操作系统 Deep Link 唤起事件
 */
export function emitDeepLinkForTest(
  rawUrl: string,
  source: 'cold_start' | 'runtime_listener' | 'manual_test' = 'manual_test'
): ParsedRecoveryParams {
  const parsed = parseRecoveryUrl(rawUrl, source);
  for (const listener of activeListeners) {
    try {
      listener(parsed);
    } catch (err) {
      console.warn('[DeepLinkTest] 监听器触发异常:', err);
    }
  }
  return parsed;
}

/**
 * 初始化 Deep Link 监听器 (包括冷启动与运行时两条路径)
 * 返回清理卸载函数
 */
export function setupDeepLinkListener(
  onRecoveryReceived: (params: ParsedRecoveryParams) => void
): () => void {
  activeListeners.add(onRecoveryReceived);
  let isCleanedUp = false;
  let unlistenFn: (() => void) | null = null;

  const dispatch = (urls: string[] | null, source: 'cold_start' | 'runtime_listener') => {
    const url = urls?.[0];
    if (isCleanedUp || !url || (source === 'cold_start' && nativeSnapshotHandled)) return;
    nativeSnapshotHandled = true;
    onRecoveryReceived(parseRecoveryUrl(url, source));
  };

  // Like getCurrent(), the test snapshot remains available across subscriptions.
  if (mockColdStartUrlsForTest !== null) {
    const urls = [...mockColdStartUrlsForTest];
    setTimeout(() => dispatch(urls, 'cold_start'), 0);
  }

  const mockRuntimeListener = (urls: string[]) => dispatch(urls, 'runtime_listener');
  mockRuntimeListeners.add(mockRuntimeListener);

  // 2. 真实 Tauri 桌面环境
  const isTauri = isTauriEnvironment('internal-marker');
  if (!isTauri) {
    return () => {
      isCleanedUp = true;
      activeListeners.delete(onRecoveryReceived);
      mockRuntimeListeners.delete(mockRuntimeListener);
    };
  }

  (async () => {
    try {
      const { onOpenUrl, getCurrent } = await import('@tauri-apps/plugin-deep-link');
      if (isCleanedUp) return;

      const unlisten = await onOpenUrl((urls) => dispatch(urls, 'runtime_listener'));
      if (isCleanedUp) {
        unlisten();
      } else {
        unlistenFn = unlisten;
        if (!nativeSnapshotHandled) {
          try {
            dispatch(await getCurrent(), 'cold_start');
          } catch (err) {
            console.warn('[DeepLink] 获取冷启动初始链接失败:', err);
          }
        }
      }
    } catch (err) {
      console.warn('[DeepLink] 注册 Deep Link 插件监听失败:', err);
    }
  })();

  return () => {
    isCleanedUp = true;
    activeListeners.delete(onRecoveryReceived);
    mockRuntimeListeners.delete(mockRuntimeListener);
    if (unlistenFn) {
      unlistenFn();
    }
  };
}
