/** 封装 Suunto 令牌的本机凭据读写，供授权协调器使用。 */

import {
  deleteSecureApiKey,
  getSecureApiKey,
  saveSecureApiKey,
} from '@/features/assistant/secureKeyStorage';

/**
 * Windows CredWriteW 单条凭据最大约 2560 字节；预留 UTF-8 与头部开销，按 1600 字符分片托管长 JWT Token。
 */
const TOKEN_CHUNK_CHAR_LIMIT = 1600;
const MAX_CHUNKS = 8;

export interface SuuntoOAuthTokenSet {
  accessToken: string;
  refreshToken?: string;
  tokenType: string;
  expiresAt?: number; // Unix timestamp (ms)
  scope?: string;
}

export interface SuuntoRegisteredClient {
  clientId: string;
  redirectUri: string;
  registrationEndpoint?: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  resourceUrl: string;
  scope: string;
  registeredAt: string;
}

export interface SuuntoStoredAuthBundle {
  client?: SuuntoRegisteredClient;
  tokens?: SuuntoOAuthTokenSet;
}

function normalizeAccountScope(userId?: string | null): string {
  const clean = (userId || 'guest').trim();
  return clean || 'guest';
}

function getKeyPrefix(userId?: string | null): string {
  return `suunto-mcp:v1:${normalizeAccountScope(userId)}`;
}

async function saveChunkedSecret(baseKey: string, value: string | undefined | null): Promise<void> {
  // 先清理可能遗留的分片
  for (let i = 0; i < MAX_CHUNKS; i += 1) {
    await deleteSecureApiKey(`${baseKey}:p${i}`);
  }
  await deleteSecureApiKey(baseKey);

  if (!value || !value.trim()) {
    return;
  }

  const trimmed = value.trim();
  if (trimmed.length <= TOKEN_CHUNK_CHAR_LIMIT) {
    await saveSecureApiKey(baseKey, trimmed);
    return;
  }

  const parts: string[] = [];
  for (let offset = 0; offset < trimmed.length; offset += TOKEN_CHUNK_CHAR_LIMIT) {
    parts.push(trimmed.slice(offset, offset + TOKEN_CHUNK_CHAR_LIMIT));
  }
  if (parts.length > MAX_CHUNKS) {
    throw new Error('OAuth 令牌长度超出安全凭据管理器允许的分片上限');
  }

  await saveSecureApiKey(baseKey, `__chunked__:${parts.length}`);
  for (let i = 0; i < parts.length; i += 1) {
    await saveSecureApiKey(`${baseKey}:p${i}`, parts[i]);
  }
}

async function readChunkedSecret(baseKey: string): Promise<string | null> {
  const raw = await getSecureApiKey(baseKey);
  if (!raw) return null;

  if (!raw.startsWith('__chunked__:')) {
    return raw;
  }

  const count = Number.parseInt(raw.slice('__chunked__:'.length), 10);
  if (!Number.isFinite(count) || count <= 0 || count > MAX_CHUNKS) {
    return null;
  }

  const chunks: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const part = await getSecureApiKey(`${baseKey}:p${i}`);
    if (part === null) {
      return null;
    }
    chunks.push(part);
  }
  return chunks.join('');
}

/**
 * 读取指定账号在系统安全凭据库中托管的 Suunto OAuth 客户端元数据与 Token 集合
 */
export async function loadSuuntoAuthBundle(
  userId?: string | null
): Promise<SuuntoStoredAuthBundle> {
  const prefix = getKeyPrefix(userId);
  const [clientRaw, tokenMetaRaw, accessToken, refreshToken] = await Promise.all([
    getSecureApiKey(`${prefix}:client`),
    getSecureApiKey(`${prefix}:token_meta`),
    readChunkedSecret(`${prefix}:access`),
    readChunkedSecret(`${prefix}:refresh`),
  ]);

  let client: SuuntoRegisteredClient | undefined;
  if (clientRaw) {
    try {
      client = JSON.parse(clientRaw) as SuuntoRegisteredClient;
    } catch {
      client = undefined;
    }
  }

  let tokens: SuuntoOAuthTokenSet | undefined;
  if (accessToken) {
    let meta: { tokenType?: string; expiresAt?: number; scope?: string } = {};
    if (tokenMetaRaw) {
      try {
        meta = JSON.parse(tokenMetaRaw);
      } catch {
        meta = {};
      }
    }
    tokens = {
      accessToken,
      refreshToken: refreshToken || undefined,
      tokenType: meta.tokenType || 'Bearer',
      expiresAt: typeof meta.expiresAt === 'number' ? meta.expiresAt : undefined,
      scope: typeof meta.scope === 'string' ? meta.scope : undefined,
    };
  }

  return { client, tokens };
}

/**
 * 仅保存动态注册客户端元数据（不含敏感 Token，供二次连接复用 redirect_uri 与 client_id）
 */
export async function saveSuuntoRegisteredClient(
  userId: string | null | undefined,
  client: SuuntoRegisteredClient
): Promise<void> {
  const prefix = getKeyPrefix(userId);
  await saveSecureApiKey(`${prefix}:client`, JSON.stringify(client));
}

/**
 * 保存完整 OAuth Access / Refresh Token 集合至 Windows 凭据管理器（绝不写入 localStorage）
 */
export async function saveSuuntoTokenSet(
  userId: string | null | undefined,
  tokens: SuuntoOAuthTokenSet
): Promise<void> {
  const prefix = getKeyPrefix(userId);
  const metaJson = JSON.stringify({
    tokenType: tokens.tokenType || 'Bearer',
    expiresAt: tokens.expiresAt,
    scope: tokens.scope,
  });

  await Promise.all([
    saveSecureApiKey(`${prefix}:token_meta`, metaJson),
    saveChunkedSecret(`${prefix}:access`, tokens.accessToken),
    saveChunkedSecret(`${prefix}:refresh`, tokens.refreshToken || null),
  ]);
}

/**
 * 清理指定账号的 Suunto OAuth Token（保留或连同清除客户端注册信息）
 */
export async function clearSuuntoAuthBundle(
  userId: string | null | undefined,
  options: { keepRegisteredClient?: boolean } = {}
): Promise<void> {
  const prefix = getKeyPrefix(userId);
  await Promise.all([
    deleteSecureApiKey(`${prefix}:token_meta`),
    saveChunkedSecret(`${prefix}:access`, null),
    saveChunkedSecret(`${prefix}:refresh`, null),
    options.keepRegisteredClient
      ? Promise.resolve(true)
      : deleteSecureApiKey(`${prefix}:client`),
  ]);
}
