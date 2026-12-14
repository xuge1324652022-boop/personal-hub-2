/** 协调 Suunto 登录回调、令牌刷新、账号状态和断开连接。 */

import {
  clearSuuntoAuthBundle,
  loadSuuntoAuthBundle,
  saveSuuntoRegisteredClient,
  saveSuuntoTokenSet,
  SuuntoOAuthTokenSet,
  SuuntoRegisteredClient,
} from './suuntoTokenVault';
import {
  createPkceAuthorizationSession,
  discoverOAuthMetadata,
  ensureRegisteredOAuthClient,
  exchangeAuthorizationCodeForTokens,
  parseManualOAuthCallbackUrl,
  PendingPkceSession,
  refreshSuuntoAccessToken,
  SUUNTO_CHINA_MCP_URL,
} from './oauth2Pkce';
import {
  cancelOAuthLoopbackListener,
  McpHttpTransport,
  openExternalHttpsUrl,
  startOAuthLoopbackListener,
  waitOAuthLoopbackCallback,
} from './mcpTransport';

export interface SuuntoConnectionState {
  accountScope: string;
  endpointUrl: string;
  isConnected: boolean;
  hasRefreshToken: boolean;
  clientIdPreview: string | null;
  scope: string | null;
  expiresAt: number | null;
  awaitingBrowserCallback: boolean;
  redirectUri: string | null;
  manualFallbackAvailable: boolean;
}

const TOKEN_EXPIRY_SAFETY_MARGIN_MS = 60_000;

const pendingSessionByScope = new Map<string, PendingPkceSession>();
const activeLoopbackListenerByScope = new Map<string, string>();
const inFlightRefreshByScope = new Map<string, Promise<SuuntoOAuthTokenSet>>();

function normalizeScope(userId?: string | null): string {
  const clean = (userId || 'guest').trim();
  return clean || 'guest';
}

export function maskClientId(clientId?: string | null): string | null {
  if (!clientId) return null;
  if (clientId.length <= 12) return clientId;
  return `${clientId.slice(0, 8)}...${clientId.slice(-4)}`;
}

export function isTokenNearExpiry(tokens?: SuuntoOAuthTokenSet): boolean {
  if (!tokens?.accessToken) return true;
  if (!tokens.expiresAt) return false;
  return Date.now() + TOKEN_EXPIRY_SAFETY_MARGIN_MS >= tokens.expiresAt;
}

export async function getSuuntoConnectionState(
  userId?: string | null
): Promise<SuuntoConnectionState> {
  const scopeKey = normalizeScope(userId);
  const bundle = await loadSuuntoAuthBundle(scopeKey);
  const pending = pendingSessionByScope.get(scopeKey);

  return {
    accountScope: scopeKey,
    endpointUrl: SUUNTO_CHINA_MCP_URL,
    isConnected: Boolean(bundle.tokens?.accessToken),
    hasRefreshToken: Boolean(bundle.tokens?.refreshToken),
    clientIdPreview: maskClientId(bundle.client?.clientId),
    scope: bundle.tokens?.scope || bundle.client?.scope || null,
    expiresAt: bundle.tokens?.expiresAt ?? null,
    awaitingBrowserCallback: Boolean(pending),
    redirectUri: pending?.redirectUri || bundle.client?.redirectUri || null,
    manualFallbackAvailable: Boolean(pending),
  };
}

/**
 * 获取当前账号可用的 Suunto MCP Access Token（过期前自动使用 refresh_token 并发互斥刷新）
 */
export async function getValidSuuntoAccessToken(params: {
  userId?: string | null;
  forceRefresh?: boolean;
  transport?: McpHttpTransport;
}): Promise<string | null> {
  const scopeKey = normalizeScope(params.userId);
  const bundle = await loadSuuntoAuthBundle(scopeKey);
  if (!bundle.tokens?.accessToken) {
    return null;
  }

  const needsRefresh = params.forceRefresh || isTokenNearExpiry(bundle.tokens);
  if (!needsRefresh) {
    return bundle.tokens.accessToken;
  }

  if (!bundle.tokens.refreshToken || !bundle.client) {
    return params.forceRefresh ? null : bundle.tokens.accessToken;
  }

  const refreshed = await refreshSuuntoTokensWithLock({
    userId: scopeKey,
    client: bundle.client,
    currentTokens: bundle.tokens,
    transport: params.transport,
  });
  return refreshed.accessToken;
}

export async function refreshSuuntoTokensWithLock(params: {
  userId?: string | null;
  client: SuuntoRegisteredClient;
  currentTokens: SuuntoOAuthTokenSet;
  transport?: McpHttpTransport;
}): Promise<SuuntoOAuthTokenSet> {
  const scopeKey = normalizeScope(params.userId);
  const existingPromise = inFlightRefreshByScope.get(scopeKey);
  if (existingPromise) {
    return existingPromise;
  }

  const refreshPromise = (async () => {
    try {
      const nextTokens = await refreshSuuntoAccessToken({
        client: params.client,
        currentTokens: params.currentTokens,
        transport: params.transport,
      });
      await saveSuuntoTokenSet(scopeKey, nextTokens);
      return nextTokens;
    } finally {
      inFlightRefreshByScope.delete(scopeKey);
    }
  })();

  inFlightRefreshByScope.set(scopeKey, refreshPromise);
  return refreshPromise;
}

/**
 * 在桌面端启动完整 OAuth 2.1 + PKCE + 本地回环回调授权流程：
 * 1. 先绑定本地 127.0.0.1 回环监听端口，获取确定性的 redirect_uri
 * 2. 探测 mcp.suunto.cn OAuth 元数据并完成动态客户端注册（若客户端信息未变化则复用）
 * 3. 唤起系统默认浏览器进入 Suunto 官方授权页，同时支持手动粘贴回调 URL 备选路径
 */
export async function authorizeSuuntoAccount(options: {
  userId?: string | null;
  manualClientId?: string;
  mcpServerUrl?: string;
  transport?: McpHttpTransport;
  onAuthorizationOpened?: (info: { authorizationUrl: string; redirectUri: string }) => void;
}): Promise<SuuntoConnectionState> {
  const scopeKey = normalizeScope(options.userId);
  const mcpServerUrl = options.mcpServerUrl || SUUNTO_CHINA_MCP_URL;

  // 若此前存在未完成的监听，先安全释放
  const prevListener = activeLoopbackListenerByScope.get(scopeKey);
  if (prevListener) {
    await cancelOAuthLoopbackListener(prevListener).catch(() => false);
    activeLoopbackListenerByScope.delete(scopeKey);
  }

  const loopback = await startOAuthLoopbackListener({
    preferredPorts: [18923, 18924, 18925, 0],
    expectedPath: '/oauth/callback',
    timeoutSeconds: 300,
  });
  activeLoopbackListenerByScope.set(scopeKey, loopback.listenerId);

  try {
    const existingBundle = await loadSuuntoAuthBundle(scopeKey);
    const discovery = await discoverOAuthMetadata(mcpServerUrl, options.transport);
    const client = await ensureRegisteredOAuthClient({
      discovery,
      redirectUri: loopback.redirectUri,
      existingClient: existingBundle.client,
      manualClientId: options.manualClientId,
      transport: options.transport,
    });
    await saveSuuntoRegisteredClient(scopeKey, client);

    const { session, authorizationUrl } = await createPkceAuthorizationSession({
      discovery,
      client,
      redirectUri: loopback.redirectUri,
    });
    pendingSessionByScope.set(scopeKey, session);

    options.onAuthorizationOpened?.({
      authorizationUrl,
      redirectUri: loopback.redirectUri,
    });

    await openExternalHttpsUrl(authorizationUrl);

    const callback = await waitOAuthLoopbackCallback(loopback.listenerId, 300);
    activeLoopbackListenerByScope.delete(scopeKey);

    // 若用户在此期间已通过手动粘贴完成授权，直接返回最新连接状态
    if (!pendingSessionByScope.has(scopeKey)) {
      return getSuuntoConnectionState(scopeKey);
    }

    if (callback.error) {
      pendingSessionByScope.delete(scopeKey);
      throw new Error(
        `Suunto 授权被拒绝 (${callback.error}): ${callback.errorDescription || '未完成账号授权'}`
      );
    }

    if (!callback.code) {
      pendingSessionByScope.delete(scopeKey);
      throw new Error('未在 Suunto 回调参数中检测到授权码 (code)');
    }

    const tokens = await exchangeAuthorizationCodeForTokens({
      session,
      code: callback.code,
      state: callback.state,
      transport: options.transport,
    });
    await saveSuuntoTokenSet(scopeKey, tokens);
    pendingSessionByScope.delete(scopeKey);

    return getSuuntoConnectionState(scopeKey);
  } catch (err) {
    activeLoopbackListenerByScope.delete(scopeKey);
    await cancelOAuthLoopbackListener(loopback.listenerId).catch(() => false);
    throw err;
  }
}

/**
 * 备选手动回调完成路径（当系统防火墙阻拦浏览器回环或调试阶段手动复制 redirect URL 时使用）
 */
export async function completeSuuntoAuthorizationFromUrl(params: {
  userId?: string | null;
  callbackUrlOrQuery: string;
  transport?: McpHttpTransport;
}): Promise<SuuntoConnectionState> {
  const scopeKey = normalizeScope(params.userId);
  const session = pendingSessionByScope.get(scopeKey);
  if (!session) {
    throw new Error('当前没有进行中的 Suunto 授权会话，请先点击“授权连接 Suunto 账号”');
  }

  const parsed = parseManualOAuthCallbackUrl(params.callbackUrlOrQuery);
  if (parsed.error) {
    throw new Error(
      `Suunto 授权返回错误 (${parsed.error}): ${parsed.errorDescription || '授权失败'}`
    );
  }
  if (!parsed.code) {
    throw new Error('未能从粘贴的回调链接中解析出 code 参数');
  }

  const tokens = await exchangeAuthorizationCodeForTokens({
    session,
    code: parsed.code,
    state: parsed.state,
    transport: params.transport,
  });
  await saveSuuntoTokenSet(scopeKey, tokens);
  pendingSessionByScope.delete(scopeKey);

  const listenerId = activeLoopbackListenerByScope.get(scopeKey);
  if (listenerId) {
    activeLoopbackListenerByScope.delete(scopeKey);
    await cancelOAuthLoopbackListener(listenerId).catch(() => false);
  }

  return getSuuntoConnectionState(scopeKey);
}

export async function cancelPendingSuuntoAuthorization(userId?: string | null): Promise<void> {
  const scopeKey = normalizeScope(userId);
  pendingSessionByScope.delete(scopeKey);
  const listenerId = activeLoopbackListenerByScope.get(scopeKey);
  if (listenerId) {
    activeLoopbackListenerByScope.delete(scopeKey);
    await cancelOAuthLoopbackListener(listenerId).catch(() => false);
  }
}

export async function disconnectSuuntoAccount(userId?: string | null): Promise<SuuntoConnectionState> {
  const scopeKey = normalizeScope(userId);
  await cancelPendingSuuntoAuthorization(scopeKey);
  await clearSuuntoAuthBundle(scopeKey, { keepRegisteredClient: false });
  return getSuuntoConnectionState(scopeKey);
}

export function _resetSuuntoAuthCoordinatorForTest(): void {
  pendingSessionByScope.clear();
  activeLoopbackListenerByScope.clear();
  inFlightRefreshByScope.clear();
}
