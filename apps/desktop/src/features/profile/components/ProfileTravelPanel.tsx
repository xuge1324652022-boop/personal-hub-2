/** 装配个人资料中的足迹、地图及证件区域。 */

import { useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { retryTravelBackendSession, useAuthStore } from '@/features/auth/authStore';
import { ProfileTravelMapSection } from '@/features/travel/components/ProfileTravelMapSection';
import { ProfilePassportVisaSection } from '@/features/travel/components/ProfilePassportVisaSection';
import { getTravelClientSessionEpoch, subscribeTravelClientSession, travelRepository } from '@/features/travel/travelRepository';
import { isTauriDesktopRuntime, type PortfolioSiteProfile } from '../portfolioConfig';

export function ProfileTravelPanel({ identity }: { identity: PortfolioSiteProfile['identity'] }) {
  const currentUserId = useAuthStore((state) => state.user?.id ?? null);
  const authSession = useAuthStore((state) => state.session);
  const authStatus = useAuthStore((state) => state.status);
  const isDesktopRuntime = isTauriDesktopRuntime();
  const travelProfileId = currentUserId ?? 'local';
  const authAccessToken = authSession?.access_token ?? null;
  const authReady = authStatus !== 'idle' && authStatus !== 'loading';

  const travelClientEpoch = useSyncExternalStore(
    subscribeTravelClientSession,
    getTravelClientSessionEpoch,
    getTravelClientSessionEpoch,
  );
  const travelQuery = useQuery({
    queryKey: ['personal-profile', 'travel-workspace', travelProfileId, travelClientEpoch],
    staleTime: 30_000,
    retry: false,
    enabled: authReady,
    queryFn: () => travelRepository.getWorkspace(travelProfileId, authAccessToken),
  });
  const travelData = authReady && !travelQuery.isError ? travelQuery.data : undefined;

  return (
    <>
      {/* 旅行打卡点亮地图（中国 34 省 372 地级市多边形 + 全球国家/港澳标点/南极洲 + 有效签证联动） */}
      <ProfileTravelMapSection
        chinaCheckins={travelData?.chinaCheckins ?? []}
        worldCheckins={travelData?.worldCheckins ?? []}
        visas={travelData?.visas ?? []}
        onUpsertChina={async (input) => {
          await travelRepository.upsertChinaCheckin(travelProfileId, input);
          await travelQuery.refetch();
        }}
        onBatchImportChina={async (items, alsoLightChinaWorld) => {
          await travelRepository.batchImportChinaCheckins(
            travelProfileId,
            items,
            alsoLightChinaWorld
          );
          await travelQuery.refetch();
        }}
        onDeleteChina={async (adcode) => {
          await travelRepository.deleteChinaCheckin(travelProfileId, adcode);
          await travelQuery.refetch();
        }}
        onUpsertWorld={async (input) => {
          await travelRepository.upsertWorldCheckin(travelProfileId, input);
          await travelQuery.refetch();
        }}
        onDeleteWorld={async (isoCode) => {
          await travelRepository.deleteWorldCheckin(travelProfileId, isoCode);
          await travelQuery.refetch();
        }}
      />

      {/* 我的护照信息与签证信息记录模块（Windows DPAPI 加密 + 后端权威账号校验 + 按需解密） */}
      <ProfilePassportVisaSection
        key={JSON.stringify([travelProfileId, travelClientEpoch, authReady, travelQuery.isError])}
        profileId={travelData?.profileId ?? travelProfileId}
        authMode={
          travelData?.authMode ??
          (isDesktopRuntime ? (currentUserId ? 'verified_account' : 'local_offline') : 'browser_preview')
        }
        sessionEpoch={travelData?.sessionEpoch ?? 0}
        passports={travelData?.passports ?? []}
        visas={travelData?.visas ?? []}
        encryptionProvider={travelData?.encryptionProvider ?? 'unavailable'}
        documentsWritable={travelData?.documentsWritable ?? false}
        legacyScrubPending={travelData?.legacyScrubPending ?? false}
        legacyScrubError={travelData?.legacyScrubError ?? null}
        legacyBackupScanStatus={travelData?.legacyBackupScanStatus ?? 'none_found'}
        legacyBackupScanMessage={travelData?.legacyBackupScanMessage ?? null}
        legacyBackups={travelData?.legacyBackups ?? []}
        sessionAuthError={
          travelQuery.isError
            ? travelQuery.error instanceof Error
              ? travelQuery.error.message
              : String(travelQuery.error)
            : null
        }
        defaultHolderZh={identity.nameZh}
        defaultHolderEn={identity.nameEn}
        onSavePassport={async (input) => {
          await travelRepository.savePassport(travelProfileId, input);
          await travelQuery.refetch();
        }}
        onRevealPassportNumber={(id) =>
          travelRepository.revealPassportNumber(travelProfileId, id)
        }
        onDeletePassport={async (id) => {
          await travelRepository.deletePassport(travelProfileId, id);
          await travelQuery.refetch();
        }}
        onSaveVisa={async (input) => {
          await travelRepository.saveVisa(travelProfileId, input);
          await travelQuery.refetch();
        }}
        onRevealVisaNumber={(id) => travelRepository.revealVisaNumber(travelProfileId, id)}
        onDeleteVisa={async (id) => {
          await travelRepository.deleteVisa(travelProfileId, id);
          await travelQuery.refetch();
        }}
        onRetryLegacyScrub={async () => {
          await travelRepository.retryLegacyScrub(travelProfileId, authAccessToken);
          await travelQuery.refetch();
        }}
        onShredLegacyBackup={async (fileName, expectedSha256) => {
          await travelRepository.shredLegacyBackup(
            fileName,
            expectedSha256,
            travelProfileId,
            authAccessToken
          );
          await travelQuery.refetch();
        }}
        onRetryAuth={async () => {
          try {
            await retryTravelBackendSession();
          } catch {
            // 查询会在当前会话版本下呈现鉴权错误。
          }
        }}
      />

    </>
  );
}
