/** 封装 OAuth PKCE 的挑战生成、授权地址和令牌交换。 */

import { executeMcpHttp, McpHttpTransport } from './mcpTransport';
import type { SuuntoOAuthTokenSet, SuuntoRegisteredClient } from './suuntoTokenVault';

function trustedSuuntoUrl(raw: string) {
  const url = new URL(raw);
  if (url.username || url.password || !['https://mcp.suunto.cn','https://cloud.suunto.cn',
    'https://auth.suunto.cn','https://account.suunto.cn'].includes(url.origin)) {
    throw new Error('颂拓授权服务地址未获信任');
  }
  return url;
}

export const SUUNTO_CHINA_MCP_URL = 'https://mcp.suunto.cn/open/mcp';
export const DEFAULT_OAUTH_CLIENT_NAME = 'Personal Hub Desktop';
export const DEFAULT_OAUTH_SCOPE = 'mcp:tools';

export interface ProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  scopes_supported?: string[];
  bearer_methods_supported?: string[];
  resource_name?: string;
}

export interface AuthorizationServerMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  revocation_endpoint?: string;
  scopes_supported?: string[];
  response_types_supported?: string[];
  grant_types_supported?: string[];
  code_challenge_methods_supported?: string[];
  token_endpoint_auth_methods_supported?: string[];
}

export interface DiscoveredOAuthConfig {
  resourceUrl: string;
  protectedResource: ProtectedResourceMetadata | null;
  authServer: AuthorizationServerMetadata;
  scope: string;
}

export interface PendingPkceSession {
  state: string;
  codeVerifier: string;
  codeChallenge: string;
  redirectUri: string;
  resourceUrl: string;
  scope: string;
  client: SuuntoRegisteredClient;
  createdAt: number;
}

const BASE64URL_PLUS = /\+/g;
const BASE64URL_SLASH = /\//g;
const BASE64URL_PAD = /=+$/;

function bytesToBase64Url(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes)
      .toString('base64')
      .replace(BASE64URL_PLUS, '-')
      .replace(BASE64URL_SLASH, '_')
      .replace(BASE64URL_PAD, '');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(BASE64URL_PLUS, '-')
    .replace(BASE64URL_SLASH, '_')
    .replace(BASE64URL_PAD, '');
}

export function generateRandomBase64Url(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  if (!globalThis.crypto || typeof globalThis.crypto.getRandomValues !== 'function') {
    throw new Error('当前运行时缺少 WebCrypto 安全随机数生成器');
  }
  globalThis.crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function computeS256CodeChallenge(codeVerifier: string): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('当前运行时缺少 WebCrypto SHA-256 摘要能力，无法生成 PKCE S256 校验码');
  }
  const encoded = new TextEncoder().encode(codeVerifier);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
  return bytesToBase64Url(new Uint8Array(digest));
}

export function parseWwwAuthenticateResourceMetadata(headerValue?: string): {
  resourceMetadataUrl?: string;
  scope?: string;
} {
  if (!headerValue) return {};
  const metaMatch = headerValue.match(/resource_metadata\s*=\s*"([^"]+)"/i);
  const scopeMatch = headerValue.match(/scope\s*=\s*"([^"]+)"/i);
  return {
    resourceMetadataUrl: metaMatch?.[1]?.trim(),
    scope: scopeMatch?.[1]?.trim(),
  };
}

function tryParseJson<T>(body: string, contentType?: string): T | null {
  if (contentType && contentType.toLowerCase().includes('text/html')) {
    return null;
  }
  const trimmed = body.trim();
  if (!trimmed || trimmed.startsWith('<')) {
    return null;
  }
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return null;
  }
}

function buildProtectedResourceCandidates(
  mcpServerUrl: string,
  hintedUrl?: string
): string[] {
  const parsed = new URL(mcpServerUrl);
  const segments = parsed.pathname.split('/').filter(Boolean);
  const candidates: string[] = [];

  if (hintedUrl) {
    candidates.push(hintedUrl);
  }
  if (segments.length > 0) {
    // 兼容 Spring MCP Server /open/.well-known/oauth-protected-resource 路径规则
    const prefixPath = segments.length > 1 ? `/${segments.slice(0, -1).join('/')}` : `/${segments[0]}`;
    candidates.push(`${parsed.origin}${prefixPath}/.well-known/oauth-protected-resource`);
    candidates.push(`${parsed.origin}/.well-known/oauth-protected-resource/${segments.join('/')}`);
  }
  candidates.push(`${parsed.origin}/.well-known/oauth-protected-resource`);

  return Array.from(new Set(candidates));
}

function buildAuthServerCandidates(authServerIssuerUrl: string): string[] {
  const parsed = new URL(authServerIssuerUrl);
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const candidates = [
    `${parsed.origin}/.well-known/oauth-authorization-server${cleanPath}`,
    `${parsed.origin}/.well-known/oauth-authorization-server`,
    `${parsed.origin}/.well-known/openid-configuration${cleanPath}`,
    `${parsed.origin}/.well-known/openid-configuration`,
  ];
  return Array.from(new Set(candidates));
}

/**
 * 遵循 RFC 9728 + RFC 8414 自动探测 MCP 服务端的 OAuth 2.1 元数据，
 * 针对 Suunto 中国区在无效 path-suffix 上 302 跳转至 /uaa/login HTML 的情况自动跳过并尝试回退候选地址。
 */
export async function discoverOAuthMetadata(
  mcpServerUrl = SUUNTO_CHINA_MCP_URL,
  transport?: McpHttpTransport
): Promise<DiscoveredOAuthConfig> {
  const parsedMcp = trustedSuuntoUrl(mcpServerUrl);
  if (parsedMcp.protocol !== 'https:' && parsedMcp.hostname !== '127.0.0.1' && parsedMcp.hostname !== 'localhost') {
    throw new Error('MCP 服务地址必须使用 HTTPS 安全协议');
  }

  // 1. 先探测 MCP 端点获取 401 WWW-Authenticate 头（若已支持匿名也不影响后续候选探测）
  let hintedMetadataUrl: string | undefined;
  let hintedScope: string | undefined;
  try {
    const probeResp = await executeMcpHttp(
      {
        url: mcpServerUrl,
        method: 'POST',
        headers: {
          Accept: 'application/json, text/event-stream',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 'oauth-probe-1',
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: DEFAULT_OAUTH_CLIENT_NAME, version: '1.0.0' },
          },
        }),
        timeoutSeconds: 15,
        followRedirects: false,
      },
      transport
    );
    const parsedHeader = parseWwwAuthenticateResourceMetadata(
      probeResp.headers['www-authenticate']
    );
    hintedMetadataUrl = parsedHeader.resourceMetadataUrl;
    hintedScope = parsedHeader.scope;
  } catch {
    // 探活失败不阻断直接从 well-known 探测
  }

  // 2. 探测 Protected Resource Metadata (RFC 9728)，自动绕过 302/HTML 登录页跳转
  let protectedResource: ProtectedResourceMetadata | null = null;
  const prCandidates = buildProtectedResourceCandidates(mcpServerUrl, hintedMetadataUrl);

  for (const candidateUrl of prCandidates) {
    try {
      trustedSuuntoUrl(candidateUrl);
      const res = await executeMcpHttp(
        {
          url: candidateUrl,
          method: 'GET',
          headers: { Accept: 'application/json' },
          timeoutSeconds: 15,
          followRedirects: false,
        },
        transport
      );
      if (res.statusCode >= 200 && res.statusCode < 300) {
        const json = tryParseJson<ProtectedResourceMetadata>(
          res.body,
          res.headers['content-type']
        );
        if (json && Array.isArray(json.authorization_servers) && json.authorization_servers.length > 0) {
          protectedResource = json;
          break;
        }
      }
    } catch {
      // 继续尝试下一个候选元数据 URL
    }
  }

  // 3. 探测 Authorization Server Metadata (RFC 8414)
  const issuerBase = protectedResource?.authorization_servers?.[0] || parsedMcp.origin;
  trustedSuuntoUrl(issuerBase);
  const authCandidates = buildAuthServerCandidates(issuerBase);
  let authServer: AuthorizationServerMetadata | null = null;

  for (const candidateUrl of authCandidates) {
    try {
      const res = await executeMcpHttp(
        {
          url: candidateUrl,
          method: 'GET',
          headers: { Accept: 'application/json' },
          timeoutSeconds: 15,
          followRedirects: false,
        },
        transport
      );
      if (res.statusCode >= 200 && res.statusCode < 300) {
        const json = tryParseJson<AuthorizationServerMetadata>(
          res.body,
          res.headers['content-type']
        );
        if (json?.authorization_endpoint && json?.token_endpoint) {
          trustedSuuntoUrl(json.authorization_endpoint);
          trustedSuuntoUrl(json.token_endpoint);
          if (json.registration_endpoint) trustedSuuntoUrl(json.registration_endpoint);
          if (json.issuer && trustedSuuntoUrl(json.issuer).href !== new URL(issuerBase).href) continue;
          authServer = json;
          break;
        }
      }
    } catch {
      // 继续下一个候选地址
    }
  }

  if (!authServer) {
    throw new Error(
      `无法从 ${parsedMcp.origin} 获取有效的 OAuth 2.1 授权服务器元数据，请检查网络或代理设置`
    );
  }

  const scope =
    hintedScope ||
    protectedResource?.scopes_supported?.join(' ') ||
    authServer.scopes_supported?.join(' ') ||
    DEFAULT_OAUTH_SCOPE;

  return {
    resourceUrl: protectedResource?.resource || mcpServerUrl,
    protectedResource,
    authServer,
    scope,
  };
}

function assertNoSpringErrorEnvelope(
  json: Record<string, unknown> | null,
  statusCode: number,
  rawBody: string,
  requiredKey: string,
  actionLabel: string
): void {
  if (
    statusCode >= 400 ||
    !json ||
    (typeof json.code === 'number' && json.code >= 400 && !json[requiredKey])
  ) {
    const errCode = typeof json?.error === 'string' ? json.error : `HTTP_${statusCode}`;
    const errDesc =
      (typeof json?.error_description === 'string' && json.error_description) ||
      (typeof json?.message === 'string' && json.message) ||
      rawBody.slice(0, 240);
    throw new Error(`${actionLabel}失败 (${errCode}): ${errDesc}`);
  }
}

/**
 * 动态客户端注册 (RFC 7591)，支持 PKCE 公共桌面客户端 (token_endpoint_auth_method=none)
 */
export async function ensureRegisteredOAuthClient(params: {
  discovery: DiscoveredOAuthConfig;
  redirectUri: string;
  existingClient?: SuuntoRegisteredClient;
  manualClientId?: string;
  transport?: McpHttpTransport;
}): Promise<SuuntoRegisteredClient> {
  const { discovery, redirectUri, existingClient, manualClientId, transport } = params;

  if (manualClientId && manualClientId.trim()) {
    return {
      clientId: manualClientId.trim(),
      redirectUri,
      registrationEndpoint: discovery.authServer.registration_endpoint,
      authorizationEndpoint: discovery.authServer.authorization_endpoint,
      tokenEndpoint: discovery.authServer.token_endpoint,
      resourceUrl: discovery.resourceUrl,
      scope: discovery.scope,
      registeredAt: new Date().toISOString(),
    };
  }

  if (
    existingClient &&
    existingClient.clientId &&
    existingClient.redirectUri === redirectUri &&
    existingClient.tokenEndpoint === discovery.authServer.token_endpoint &&
    existingClient.authorizationEndpoint === discovery.authServer.authorization_endpoint
  ) {
    return existingClient;
  }

  const regEndpoint = discovery.authServer.registration_endpoint;
  if (!regEndpoint) {
    throw new Error('Suunto OAuth 服务端未开放动态客户端注册 (registration_endpoint)，请手动填写 Client ID');
  }

  const payload = {
    client_name: DEFAULT_OAUTH_CLIENT_NAME,
    redirect_uris: [redirectUri],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    scope: discovery.scope,
  };

  const resp = await executeMcpHttp(
    {
      url: regEndpoint,
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      timeoutSeconds: 20,
    },
    transport
  );

  const json = tryParseJson<Record<string, unknown>>(resp.body, resp.headers['content-type']);
  assertNoSpringErrorEnvelope(json, resp.statusCode, resp.body, 'client_id', '动态客户端注册');

  const clientId = typeof json?.client_id === 'string' ? json.client_id : '';
  if (!clientId) {
    throw new Error('动态客户端注册响应缺少有效的 client_id');
  }

  return {
    clientId,
    redirectUri,
    registrationEndpoint: regEndpoint,
    authorizationEndpoint: discovery.authServer.authorization_endpoint,
    tokenEndpoint: discovery.authServer.token_endpoint,
    resourceUrl: discovery.resourceUrl,
    scope: typeof json?.scope === 'string' && json.scope ? json.scope : discovery.scope,
    registeredAt: new Date().toISOString(),
  };
}

export async function createPkceAuthorizationSession(params: {
  discovery: DiscoveredOAuthConfig;
  client: SuuntoRegisteredClient;
  redirectUri: string;
}): Promise<{ session: PendingPkceSession; authorizationUrl: string }> {
  const state = generateRandomBase64Url(24);
  const codeVerifier = generateRandomBase64Url(48);
  const codeChallenge = await computeS256CodeChallenge(codeVerifier);

  const authUrl = new URL(params.discovery.authServer.authorization_endpoint);
  if (authUrl.protocol !== 'https:') {
    throw new Error('授权端点必须使用 HTTPS 安全协议');
  }

  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', params.client.clientId);
  authUrl.searchParams.set('redirect_uri', params.redirectUri);
  authUrl.searchParams.set('scope', params.client.scope || params.discovery.scope);
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('resource', params.discovery.resourceUrl);

  return {
    session: {
      state,
      codeVerifier,
      codeChallenge,
      redirectUri: params.redirectUri,
      resourceUrl: params.discovery.resourceUrl,
      scope: params.client.scope || params.discovery.scope,
      client: params.client,
      createdAt: Date.now(),
    },
    authorizationUrl: authUrl.toString(),
  };
}

export function parseManualOAuthCallbackUrl(rawUrlOrQuery: string): {
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
} {
  const trimmed = rawUrlOrQuery.trim();
  if (!trimmed) {
    throw new Error('回调链接内容不能为空');
  }

  let parsedUrl: URL;
  if (/^https?:\/\//i.test(trimmed)) {
    parsedUrl = new URL(trimmed);
  } else if (trimmed.startsWith('?')) {
    parsedUrl = new URL(`http://127.0.0.1/oauth/callback${trimmed}`);
  } else {
    parsedUrl = new URL(`http://127.0.0.1/oauth/callback?${trimmed}`);
  }

  return {
    code: parsedUrl.searchParams.get('code') || undefined,
    state: parsedUrl.searchParams.get('state') || undefined,
    error: parsedUrl.searchParams.get('error') || undefined,
    errorDescription: parsedUrl.searchParams.get('error_description') || undefined,
  };
}

export async function exchangeAuthorizationCodeForTokens(params: {
  session: PendingPkceSession;
  code: string;
  state?: string | null;
  transport?: McpHttpTransport;
}): Promise<SuuntoOAuthTokenSet> {
  const { session, code, state, transport } = params;

  if (!state || state !== session.state) {
    throw new Error('OAuth state 校验失败（CSRF 防护拦截），请重新发起 Suunto 账号授权');
  }
  if (!code || !code.trim()) {
    throw new Error('OAuth 回调缺少有效的授权码 (code)');
  }

  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: code.trim(),
    redirect_uri: session.redirectUri,
    client_id: session.client.clientId,
    code_verifier: session.codeVerifier,
    resource: session.resourceUrl,
  });

  const resp = await executeMcpHttp(
    {
      url: session.client.tokenEndpoint,
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      timeoutSeconds: 25,
    },
    transport
  );

  const json = tryParseJson<Record<string, unknown>>(resp.body, resp.headers['content-type']);
  assertNoSpringErrorEnvelope(json, resp.statusCode, resp.body, 'access_token', '换取访问令牌');

  const accessToken = typeof json?.access_token === 'string' ? json.access_token : '';
  if (!accessToken) {
    throw new Error('OAuth 令牌响应缺少 access_token');
  }

  const expiresInSec = typeof json?.expires_in === 'number' ? json.expires_in : undefined;
  return {
    accessToken,
    refreshToken: typeof json?.refresh_token === 'string' ? json.refresh_token : undefined,
    tokenType: typeof json?.token_type === 'string' ? json.token_type : 'Bearer',
    expiresAt:
      expiresInSec && Number.isFinite(expiresInSec)
        ? Date.now() + expiresInSec * 1000
        : undefined,
    scope: typeof json?.scope === 'string' ? json.scope : session.scope,
  };
}

export async function refreshSuuntoAccessToken(params: {
  client: SuuntoRegisteredClient;
  currentTokens: SuuntoOAuthTokenSet;
  transport?: McpHttpTransport;
}): Promise<SuuntoOAuthTokenSet> {
  const { client, currentTokens, transport } = params;
  if (!currentTokens.refreshToken) {
    throw new Error('当前授权不包含 refresh_token，请重新连接并授权 Suunto 账号');
  }

  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: currentTokens.refreshToken,
    client_id: client.clientId,
    resource: client.resourceUrl,
  });

  const resp = await executeMcpHttp(
    {
      url: client.tokenEndpoint,
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      timeoutSeconds: 25,
    },
    transport
  );

  const json = tryParseJson<Record<string, unknown>>(resp.body, resp.headers['content-type']);
  assertNoSpringErrorEnvelope(json, resp.statusCode, resp.body, 'access_token', '刷新访问令牌');

  const accessToken = typeof json?.access_token === 'string' ? json.access_token : '';
  if (!accessToken) {
    throw new Error('刷新令牌响应缺少 access_token');
  }

  const expiresInSec = typeof json?.expires_in === 'number' ? json.expires_in : undefined;
  return {
    accessToken,
    refreshToken:
      typeof json?.refresh_token === 'string' && json.refresh_token
        ? json.refresh_token
        : currentTokens.refreshToken,
    tokenType: typeof json?.token_type === 'string' ? json.token_type : currentTokens.tokenType,
    expiresAt:
      expiresInSec && Number.isFinite(expiresInSec)
        ? Date.now() + expiresInSec * 1000
        : undefined,
    scope: typeof json?.scope === 'string' ? json.scope : currentTokens.scope,
  };
}
