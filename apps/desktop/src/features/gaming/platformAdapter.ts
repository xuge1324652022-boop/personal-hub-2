/** 统一游戏平台标识和平台来源数据的转换规则。 */

export const gamingPlatforms = [
  'steam', 'playstation', 'xbox', 'nintendo', 'epic', 'gog', 'ubisoft', 'ea',
  'battlenet', 'riot', 'heybox', 'android', 'ios', 'windows', 'other',
] as const;

export type GamePlatform = (typeof gamingPlatforms)[number];

export interface PlaytimeSnapshot {
  entryId: string;
  source: string;
  observedAt: number;
  lifetimeSeconds: number;
  recent14dSeconds: number | null;
  lastPlayedAt: number | null;
  originalUnit: 'seconds' | 'minutes';
  precision: 'platform_reported' | 'user_reported';
}

export interface GamePlatformAdapter {
  readonly platform: GamePlatform;
  readonly capabilities: {
    lifetime: boolean;
    recent14d: boolean;
    lastPlayed: boolean;
    acquisition: 'official' | 'process' | 'import' | 'manual';
  };
  getConnectionStatus(accountId: string): Promise<'disconnected' | 'connected' | 'reauthorize'>;
  connect(accountId: string): Promise<void>;
  disconnect(accountId: string): Promise<void>;
  sync(accountId: string, signal?: AbortSignal): Promise<{
    entries: { externalId: string; title: string }[];
    snapshots: (Omit<PlaytimeSnapshot, 'entryId'> & { externalId: string })[];
  }>;
}
