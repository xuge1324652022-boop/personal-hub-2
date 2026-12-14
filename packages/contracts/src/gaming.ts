/** 定义游戏生涯中平台、游戏库和游玩记录的共享契约。 */

import { z } from 'zod';

// === 游戏生涯模块跨设备云同步契约 ===

export const GamingOwnershipStatusSchema = z.enum([
  'owned',
  'subscription',
  'installed_only',
  'played_only',
  'manual_added',
]);

export const GamingCategorySchema = z.enum(['game', 'software', 'unclassified']);

export const GamingCloudSyncSettingsSchema = z.object({
  userId: z.string().min(1),
  enabled: z.boolean().default(false),
  lastSyncedAt: z.string().nullable().optional(),
});
export type GamingCloudSyncSettings = z.infer<typeof GamingCloudSyncSettingsSchema>;

export const GamingCloudConnectedAccountSchema = z.object({
  id: z.string().optional(),
  userId: z.string().min(1),
  platformId: z.string().min(1),
  externalId: z.string().min(1), // 仅公开平台 ID 如 SteamID，严禁 API Key
  disconnectedAt: z.string().nullable().optional(),
});
export type GamingCloudConnectedAccount = z.infer<typeof GamingCloudConnectedAccountSchema>;

export const GamingCloudEntrySchema = z.object({
  id: z.string().optional(),
  userId: z.string().min(1),
  platformId: z.string().min(1),
  externalGameId: z.string().min(1),
  gameTitle: z.string().min(1),
  ownershipStatus: GamingOwnershipStatusSchema.default('manual_added'),
  librarySource: z.string().default('manual'),
  coverUrl: z.string().nullable().optional(),
  playtimeKnown: z.boolean().default(true),
  lifetimeSeconds: z.number().int().nonnegative().default(0),
  recent14dSeconds: z.number().int().nonnegative().nullable().optional(),
  lastPlayedAt: z.number().int().positive().nullable().optional(),
  category: GamingCategorySchema.default('game'),
  excluded: z.boolean().default(false),
  installDir: z.string().nullable().optional(),
  executablePath: z.string().nullable().optional(),
  lastSyncedAt: z.number().int().positive().nullable().optional(),
});
export type GamingCloudEntry = z.infer<typeof GamingCloudEntrySchema>;

export const GamingCloudSessionSchema = z.object({
  id: z.string().optional(),
  userId: z.string().min(1),
  platformId: z.string().min(1),
  externalGameId: z.string().min(1),
  source: z.string().min(1),
  sourceSessionId: z.string().min(1),
  startedAt: z.number().int().positive(),
  endedAt: z.number().int().positive(),
  durationSeconds: z.number().int().positive(),
  precision: z.enum(['process_runtime', 'confirmed_play', 'user_reported']).default('confirmed_play'),
});
export type GamingCloudSession = z.infer<typeof GamingCloudSessionSchema>;

export const GamingCloudSyncBundleSchema = z.object({
  entries: z.array(GamingCloudEntrySchema),
  accounts: z.array(GamingCloudConnectedAccountSchema).default([]),
  sessions: z.array(GamingCloudSessionSchema).default([]),
});
export type GamingCloudSyncBundle = z.infer<typeof GamingCloudSyncBundleSchema>;

export const GamingCloudSyncResultSchema = z.object({
  synced: z.boolean(),
  pushedCount: z.number().int().nonnegative(),
  pulledCount: z.number().int().nonnegative(),
  lastSyncedAt: z.number().int().positive(),
  error: z.string().optional(),
});
export type GamingCloudSyncResult = z.infer<typeof GamingCloudSyncResultSchema>;
