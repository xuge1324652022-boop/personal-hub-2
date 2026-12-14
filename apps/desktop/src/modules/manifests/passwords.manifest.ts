/** 声明密码库页面及其工作区导航位置。 */

import React from 'react';
import { KeyRound } from 'lucide-react';
import { passwordVaultService } from '@/features/vault/passwordVaultService';
import type { FeatureModuleManifest } from '../types';

const loadPasswordVaultPage = () => import('@/pages/PasswordVaultPage').then((m) => ({ default: m.PasswordVaultPage }));
const PasswordVaultPage = React.lazy(loadPasswordVaultPage);

export const passwordsModule: FeatureModuleManifest = {
  id: 'passwords',
  code: 'M8',
  name: '密码库',
  description: 'Argon2id 主密钥派生、Windows 凭据隔离保护与安全密码生成器',
  path: '/passwords',
  group: '个人记录',
  icon: KeyRound,
  accentGradient: 'linear-gradient(180deg, #64D2FF 0%, #0284C7 100%)',
  shortcutKey: 'p',
  sourcePaths: [
    'src/pages/PasswordVaultPage.tsx',
    'src/features/vault/components/VaultLockScreen.tsx',
    'src/features/vault/components/VaultSecurityAuditBanner.tsx',
    'src/features/vault/components/VaultCredentialRow.tsx',
    'src/features/vault/',
    'src-tauri/src/password_vault.rs',
  ],
  preload: loadPasswordVaultPage,
  component: PasswordVaultPage,
  lifecycle: {
    onAccountChange: async (userId) => {
      try {
        await passwordVaultService.setActiveProfile(userId || 'default');
      } catch {
        await passwordVaultService.lock().catch(() => {});
      }
    },
  },
};
