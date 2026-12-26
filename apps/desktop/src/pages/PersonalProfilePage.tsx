/** 装配个人资料的作品集、运动统计和足迹面板。 */

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpRight,
  Activity,
  Briefcase,
  ChartNoAxesColumn,
  Map as MapIcon,
  Check,
  FileDown,
  Github,
  Globe2,
  Mail,
  Phone,
  RefreshCw,
  Settings2,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { useShallow } from 'zustand/react/shallow';
import type { AgentUsageId, AgentPlatformTokenStats as PlatformTokenStats } from '@personal-hub/contracts';
import { useAgentWorkbenchStore } from '@/features/agentWorkbench/agentWorkbenchStore';
import { agentWorkbenchRepository } from '@/features/agentWorkbench/agentWorkbenchRepository';
import { TokenDashboardModal } from '@/features/agentWorkbench/components/TokenDashboardModal';
import { AgentPlatformTokenStats } from '@/features/agentWorkbench/components/AgentPlatformTokenStats';
import {
  AgentCreditUsage,
  agentCreditsKey,
  useAgentCredits,
  type CreditSyncBannerState,
} from '@/features/agentWorkbench/components/AgentCreditUsage';
import { useAuthStore } from '@/features/auth/authStore';
import { getGamingPlaytimeSeconds } from '@/features/gaming/gamingRepository';
import { formatPlaytimeExact } from '@/features/gaming/playtimeStats';
import { useHealthStore } from '@/features/health/healthStore';
import { computeLifetimeMovementSummary } from '@/features/health/healthAnalytics';
import { getLocalIsoDate } from '@/shared/dateTime';
import { ProfileMovementStatsCard } from '@/features/profile/components/ProfileMovementStatsCard';
import { SportSourcesAndPbsModal } from '@/features/profile/components/SportSourcesAndPbsModal';
import { ProfilePortfolioSection } from '@/features/profile/components/ProfilePortfolioSection';
import {
  DEFAULT_PORTFOLIO_PROFILE,
  isTauriDesktopRuntime,
  mergeLocalPortfolioSnapshot,
  openLocalPortfolioTarget,
  openPortfolioExternalUrl,
  readLocalPortfolioPaths,
  readLocalPortfolioSnapshot,
} from '@/features/profile/portfolioConfig';
import { ProfileActivityHeatmap } from '@/features/profile/components/ProfileActivityHeatmap';
import bundledPortrait from '@/features/profile/assets/portfolio-portrait.webp';
import './PersonalProfilePage.css';

const loadTravelPanel = () => import('@/features/profile/components/ProfileTravelPanel');
const ProfileTravelPanel = lazy(() => loadTravelPanel().then((module) => ({ default: module.ProfileTravelPanel })));
const warmTravelPanel = () => { void loadTravelPanel().catch(() => undefined); };

const PROFILE_PANELS = [
  { id: 'portfolio', label: '作品与履历', icon: Briefcase },
  { id: 'agent', label: 'Agent 用量', icon: ChartNoAxesColumn },
  { id: 'activity', label: '运动与活跃', icon: Activity },
  { id: 'travel', label: '旅行与证件', icon: MapIcon },
] as const;
type ProfilePanel = (typeof PROFILE_PANELS)[number]['id'];

const formatDistance = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });


const format = new Intl.NumberFormat('zh-CN', {
  notation: 'compact',
  maximumFractionDigits: 2,
});
const profileName = import.meta.env.VITE_PROFILE_NAME?.trim();
const profileEmail = import.meta.env.VITE_PROFILE_EMAIL?.trim();
const site = import.meta.env.VITE_PROFILE_WEBSITE?.trim();
const envWebsiteUrl = /^https?:\/\//i.test(site ?? '') ? site : undefined;

function ProfileAvatar({ nickname, initials, sources }: {
  nickname: string;
  initials: string;
  sources: unknown[];
}) {
  const [failed, setFailed] = useState<string[]>([]);
  const source = sources.find((candidate): candidate is string =>
    typeof candidate === 'string' && Boolean(candidate.trim()) && !failed.includes(candidate)
  );

  return (
    <div className="profile-avatar">
      <span aria-hidden="true">{initials}</span>
      {source && (
        <img
          key={source}
          src={source}
          alt={nickname}
          referrerPolicy="no-referrer"
          onError={() => setFailed((previous) => [...previous, source])}
        />
      )}
    </div>
  );
}

function ProfileAgentUsage({ daily, platformStats, loading, failed, onSyncToken, onOpenAudit }: {
  daily: ReadonlyMap<string, number>;
  platformStats?: PlatformTokenStats[];
  loading: boolean;
  failed: boolean;
  onSyncToken: () => Promise<void>;
  onOpenAudit: (agentId?: AgentUsageId) => void;
}) {
  const credits = useAgentCredits();
  const [creditSyncBanner, setCreditSyncBanner] = useState<CreditSyncBannerState>({ phase: 'idle' });
  const peak = useMemo(() => {
    let max = 0;
    for (const value of daily.values()) max = Math.max(max, value);
    return max || null;
  }, [daily]);

  return (
    <>
      <AgentPlatformTokenStats
        platformStats={platformStats}
        loading={loading}
        failed={failed}
        peak={peak}
        onSyncToken={onSyncToken}
        onOpenAuditModal={onOpenAudit}
        onCreditSyncStateChange={setCreditSyncBanner}
      >
        <AgentCreditUsage
          data={credits.data}
          failed={credits.isError}
          loading={credits.isLoading}
          syncBanner={creditSyncBanner}
        />
      </AgentPlatformTokenStats>
      <ProfileActivityHeatmap domain="token" values={daily} />
    </>
  );
}

export function PersonalProfilePage() {
  const queryClient = useQueryClient();
  const usageSync = useAgentWorkbenchStore((s) => s.usageSync);
  const usageRevision = useAgentWorkbenchStore((s) => s.usageRevision);
  const activeProfileId = useAgentWorkbenchStore((s) => s.activeProfileId);
  const isManualSyncingUsage = useAgentWorkbenchStore((s) => s.isManualSyncingUsage);
  const syncUsage = useAgentWorkbenchStore((s) => s.syncUsage);
  const user = useAuthStore((state) => state.user);
  const authStatus = useAuthStore((state) => state.status);

  const {
    activeUserId: healthActiveUserId,
    workouts,
    dailyActivities,
    sportArchives,
    suuntoConnection,
    isSyncingSuunto,
    suuntoSyncMessage,
    initializeForUser: initHealthForUser,
    syncFromSuunto,
    syncAllHistoryFromSuunto,
    updateSportArchives,
  } = useHealthStore(useShallow((state) => ({
    activeUserId: state.activeUserId,
    workouts: state.workouts,
    dailyActivities: state.dailyActivities,
    sportArchives: state.sportArchives,
    suuntoConnection: state.suuntoConnection,
    isSyncingSuunto: state.isSyncingSuunto,
    suuntoSyncMessage: state.suuntoSyncMessage,
    initializeForUser: state.initializeForUser,
    syncFromSuunto: state.syncFromSuunto,
    syncAllHistoryFromSuunto: state.syncAllHistoryFromSuunto,
    updateSportArchives: state.updateSportArchives,
  })));

  const [tokenDetailsProfile, setTokenDetailsProfile] = useState<string | null>(null);
  const movementSectionRef = useRef<HTMLDivElement>(null);
  const [showSportSourcesModal, setShowSportSourcesModal] = useState(false);
  const [panel, setPanel] = useState<ProfilePanel>('portfolio');
  const [agentVisited, setAgentVisited] = useState(false);
  const selectPanel = (next: ProfilePanel) => {
    setPanel(next);
    if (next === 'agent') setAgentVisited(true);
  };
  const [copiedContact, setCopiedContact] = useState<string | null>(null);

  const isDesktopRuntime = isTauriDesktopRuntime();
  const portfolioPathsQuery = useQuery({
    queryKey: ['personal-profile', 'local-portfolio-paths'],
    enabled: isDesktopRuntime,
    retry: false,
    queryFn: readLocalPortfolioPaths,
  });
  const localPortfolioQuery = useQuery({
    queryKey: ['personal-profile', 'local-portfolio-snapshot'],
    enabled: isDesktopRuntime,
    retry: false,
    staleTime: 60_000,
    queryFn: readLocalPortfolioSnapshot,
  });

  const currentUserId = user?.id ?? null;
  const authReady = authStatus !== 'idle' && authStatus !== 'loading';
  const portfolioProfile = useMemo(() => {
    const profile = envWebsiteUrl ? { ...DEFAULT_PORTFOLIO_PROFILE, baseUrl: envWebsiteUrl } : DEFAULT_PORTFOLIO_PROFILE;
    return mergeLocalPortfolioSnapshot(profile, localPortfolioQuery.data);
  }, [localPortfolioQuery.data]);

  useEffect(() => {
    if (authReady && healthActiveUserId !== currentUserId) {
      void initHealthForUser(currentUserId);
    }
  }, [authReady, currentUserId, healthActiveUserId, initHealthForUser]);

  const movementSummary = useMemo(
    () => healthActiveUserId === currentUserId
      ? computeLifetimeMovementSummary(workouts, dailyActivities, sportArchives)
      : undefined,
    [healthActiveUserId, currentUserId, workouts, dailyActivities, sportArchives]
  );
  const dailyMovement = useMemo(
    () => new Map(Object.entries(movementSummary?.dailyDistanceKmMap ?? {})),
    [movementSummary]
  );

  const email = portfolioProfile.identity.email || profileEmail || user?.email;
  const nickname =
    portfolioProfile.identity.nameZh ||
    user?.user_metadata?.display_name ||
    user?.user_metadata?.full_name ||
    import.meta.env.VITE_PROFILE_NICKNAME?.trim() ||
    profileName ||
    '我的主页';
  const websiteUrl = portfolioProfile.baseUrl;

  const handleCopyContact = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedContact(value);
      window.setTimeout(() => {
        setCopiedContact((prev) => (prev === value ? null : prev));
      }, 1800);
    } catch {
      // 忽略剪贴板权限受限
    }
  };

  const handleOpenExternal = (url: string) => {
    void openPortfolioExternalUrl(url);
  };

  const usageReady = isDesktopRuntime && authReady && activeProfileId === (currentUserId ?? 'user:current');
  const usageVersion = usageReady ? usageRevision : 0;
  const lastUsageVersion = useRef(usageVersion);
  const tokens = useQuery({
    queryKey: ['agent-workbench', 'platform-token-stats', activeProfileId],
    queryFn: () => agentWorkbenchRepository.getPlatformTokenStats(activeProfileId),
    staleTime: 30_000,
    enabled: usageReady,
  });
  const activity = useQuery({
    queryKey: ['personal-profile', 'token-activity', activeProfileId],
    queryFn: () => agentWorkbenchRepository.getDailyUsage(activeProfileId),
    staleTime: 30_000,
    enabled: usageReady,
  });
  const { refetch: refreshTokens } = tokens;
  const { refetch: refreshActivity } = activity;
  const totalTokens = useMemo(
    () => tokens.data?.reduce((total, row) => total + row.totalTokens, 0),
    [tokens.data]
  );

  useEffect(() => {
    if (!usageReady || !usageVersion || usageVersion === lastUsageVersion.current) return;
    lastUsageVersion.current = usageVersion;
    void refreshTokens({ cancelRefetch: false });
    void refreshActivity({ cancelRefetch: false });
  }, [usageReady, usageVersion, refreshTokens, refreshActivity]);

  const gaming = useQuery({
    queryKey: ['personal-profile', 'game-playtime', currentUserId],
    // Keep the cached total visible and re-read it after returning from Steam sync.
    staleTime: 0,
    enabled: authReady,
    queryFn: () => getGamingPlaytimeSeconds(currentUserId),
  });

  const daily = useMemo(() => {
    const daily = new Map<string, number>();
    if (!usageReady) return daily;
    const dailyReportAgents = new Set<string>();
    for (const account of usageSync?.accountUsage ?? []) {
      const days = Object.entries(account.dailyBuckets);
      if (days.length === 0) continue;
      dailyReportAgents.add(account.agentId);
      for (const [day, tks] of days) daily.set(day, (daily.get(day) ?? 0) + tks);
    }
    for (const [agent, buckets] of Object.entries(usageSync?.localDailyUsage ?? {})) {
      if (dailyReportAgents.has(agent)) continue;
      dailyReportAgents.add(agent);
      for (const [day, tks] of Object.entries(buckets)) daily.set(day, (daily.get(day) ?? 0) + tks);
    }
    for (const entry of activity.data ?? []) {
      if (dailyReportAgents.has(entry.agentId)) continue;
      daily.set(entry.day, (daily.get(entry.day) ?? 0) + entry.totalTokens);
    }
    return daily;
  }, [usageReady, usageSync, activity.data]);

  // 合并 Token 活跃日、已同步运动活跃日与 Suunto 历史运动天数对账值，计入个人主页总活跃天数
  const combinedActiveDaysCount = useMemo(() => {
    const set = new Set<string>();
    for (const [d, count] of daily.entries()) {
      if (count > 0) set.add(d);
    }
    for (const d of movementSummary?.activeMovementDates ?? []) {
      set.add(d);
    }
    return Math.max(set.size, movementSummary?.reconciledActiveDaysCount ?? 0);
  }, [daily, movementSummary]);

  const openTokenDetails = useCallback((agentId?: AgentUsageId) => {
    if (!usageReady) return;
    useAgentWorkbenchStore
      .getState()
      .setTokenFilter({ agentId, model: undefined, sessionId: undefined });
    setTokenDetailsProfile(activeProfileId);
  }, [activeProfileId, usageReady]);

  const syncProfileTokens = useCallback(async () => {
    const beforeRevision = useAgentWorkbenchStore.getState().usageRevision;
    await syncUsage(true);
    const state = useAgentWorkbenchStore.getState();
    if (state.activeProfileId === activeProfileId && state.usageRevision === beforeRevision) {
      await Promise.all([
        refreshTokens({ cancelRefetch: false }),
        refreshActivity({ cancelRefetch: false }),
      ]);
    }
  }, [syncUsage, activeProfileId, refreshTokens, refreshActivity]);

  const refresh = () => {
    if (usageReady) void syncProfileTokens();
    if (isDesktopRuntime) {
      void localPortfolioQuery.refetch();
      if (usageReady) {
        void queryClient.invalidateQueries({ queryKey: agentCreditsKey(activeProfileId) });
      }
    }
    if (panel === 'travel' && authReady) {
      void queryClient.invalidateQueries({ queryKey: ['personal-profile', 'travel-workspace', currentUserId ?? 'local'] });
    }
    if (authReady) {
      void gaming.refetch();
      void initHealthForUser(currentUserId);
      if (suuntoConnection.isConnected && !isSyncingSuunto) {
        const lastSyncIso = useHealthStore.getState().lastSuuntoSyncAt;
        const lastMs = lastSyncIso ? Date.parse(lastSyncIso) : Number.NaN;
        const daysSince = Number.isFinite(lastMs)
          ? Math.max(1, Math.ceil((Date.now() - lastMs) / 86_400_000))
          : 365;
        const adaptiveWorkoutDays = Math.max(30, Math.min(365, daysSince + 5));
        void syncFromSuunto({
          days: 30,
          workoutDays: adaptiveWorkoutDays,
          todayIsoDate: getLocalIsoDate(),
        });
      }
    }
  };

  const isRefreshing =
    tokens.isFetching ||
    activity.isFetching ||
    gaming.isFetching ||
    isManualSyncingUsage ||
    isSyncingSuunto ||
    localPortfolioQuery.isFetching;

  return (
    <div className="personal-profile">
      <div className="profile-actions">
        <button
          type="button"
          className="apple-pressable"
          onClick={refresh}
          disabled={isRefreshing}
        >
          <RefreshCw size={15} className={isRefreshing ? 'animate-spin' : ''} />
          刷新
        </button>
        <Link className="apple-pressable" to="/settings">
          <Settings2 size={15} />
          账号与设置
        </Link>
      </div>

      <section className="profile-identity" aria-label="个人资料">
        <ProfileAvatar
          key={currentUserId ?? 'local'}
          nickname={String(nickname)}
          initials={portfolioProfile.identity.initials || String(nickname).slice(0, 2)}
          sources={[
            user?.user_metadata?.avatar_url,
            user?.user_metadata?.picture,
            portfolioProfile.portraitUrl === DEFAULT_PORTFOLIO_PROFILE.portraitUrl
              ? bundledPortrait
              : portfolioProfile.portraitUrl,
            bundledPortrait,
          ]}
        />
        <div className="profile-identity-main">
          <h1>{nickname}</h1>
          <p className="profile-handle">{portfolioProfile.identity.nameEn} · {portfolioProfile.identity.targetRole}</p>
          <p className="profile-tagline" data-testid="profile-portfolio-tagline">{portfolioProfile.identity.taglineZh}</p>
          <div className="profile-identity-links">
          {websiteUrl && (
            <button
              type="button"
              data-testid="profile-contact-website"
              className="profile-contact-chip profile-contact-chip--olive"
              onClick={() => handleOpenExternal(websiteUrl)}
            >
              <Globe2 size={14} />
              <span>个人作品集</span>
              <ArrowUpRight size={13} />
            </button>
          )}
          <button
            type="button"
            data-testid="profile-contact-resume"
            className="profile-contact-chip"
            onClick={() => handleOpenExternal(portfolioProfile.resumeUrl)}
          >
            <FileDown size={14} />
            <span>运营简历 PDF</span>
            <ArrowUpRight size={13} />
          </button>
            <details className="profile-contact-details">
              <summary className="profile-contact-chip">联系方式</summary>
              <div className="profile-contact-menu">
                {email && (
                  <button
                    type="button"
                    data-testid="profile-contact-email"
                    className="profile-contact-chip"
                    onClick={() => void handleCopyContact(email)}
                    title="点击复制邮箱地址"
                  >
                    {copiedContact === email ? <Check size={14} className="text-emerald-600" /> : <Mail size={14} />}
                    <span>{copiedContact === email ? `已复制 ${email}` : email}</span>
                  </button>
                )}
                {portfolioProfile.identity.phones.map((phone) => (
                  <button
                    key={phone}
                    type="button"
                    data-testid={`profile-contact-phone-${phone}`}
                    className="profile-contact-chip font-mono tabular-nums"
                    onClick={() => void handleCopyContact(phone)}
                    title="点击复制手机号"
                  >
                    {copiedContact === phone ? <Check size={14} className="text-emerald-600" /> : <Phone size={14} />}
                    <span>{copiedContact === phone ? `已复制 ${phone}` : phone}</span>
                  </button>
                ))}
                <button
                  type="button"
                  data-testid="profile-contact-github"
                  className="profile-contact-chip"
                  onClick={() => handleOpenExternal(portfolioProfile.githubHomeUrl)}
                >
                  <Github size={14} />
                  <span>{portfolioProfile.githubHandle}</span>
                  <ArrowUpRight size={13} />
                </button>
              </div>
            </details>
          </div>
        </div>
      </section>

      <dl className="profile-metrics" aria-label="累计统计">
        <div data-testid="profile-token-usage">
          <dt><button type="button" onClick={() => selectPanel('agent')}>Token 总用量</button></dt>
          <dd title={usageReady ? totalTokens?.toLocaleString('zh-CN') : undefined}>
            {usageReady && totalTokens !== undefined ? format.format(totalTokens) : '—'}
          </dd>
        </div>

        <div data-testid="profile-game-playtime">
          <dt title="包括各平台游戏与有时长的 Steam 应用">全平台总时长</dt>
          <dd>{gaming.data === undefined ? '—' : formatPlaytimeExact(gaming.data)}</dd>
          <Link className="profile-metric-action" to="/gaming?steam=sync" data-testid="profile-steam-sync-link">
            同步 Steam <ArrowUpRight size={12} aria-hidden="true" />
          </Link>
        </div>

        <div data-testid="profile-total-movement-km">
          <dt><button type="button" onClick={() => selectPanel('activity')}>运动总里程</button></dt>
          <dd>{movementSummary ? formatDistance.format(movementSummary.allSportsDistanceKm) + ' km' : '—'}</dd>
        </div>

        <div data-testid="profile-active-days">
          <dt><button type="button" onClick={() => selectPanel('activity')}>活跃天数</button></dt>
          <dd>{(usageReady && activity.data) || combinedActiveDaysCount > 0 ? `${combinedActiveDaysCount} 天` : '—'}</dd>
        </div>
      </dl>

      {(tokens.isError || activity.isError || gaming.isError) && (
        <p role="status" className="profile-error">
          部分统计读取失败，请刷新重试。
        </p>
      )}

      <nav className="profile-panel-nav" aria-label="个人主页板块">
        {PROFILE_PANELS.map((item) => (
          <button
            key={item.id}
            type="button"
            data-testid={'profile-panel-' + item.id}
            aria-pressed={panel === item.id}
            onClick={() => selectPanel(item.id)}
            onPointerEnter={item.id === 'travel' ? warmTravelPanel : undefined}
            onFocus={item.id === 'travel' ? warmTravelPanel : undefined}
          >
            <item.icon size={16} aria-hidden="true" />
            {item.label}
          </button>
        ))}
      </nav>

      {panel === 'portfolio' && (
      <ProfilePortfolioSection
        profile={portfolioProfile}
        localSnapshot={localPortfolioQuery.data ?? null}
        localPaths={portfolioPathsQuery.data}
        isSyncingLocal={localPortfolioQuery.isFetching}
        localSyncError={
          localPortfolioQuery.isError
            ? localPortfolioQuery.error instanceof Error
              ? localPortfolioQuery.error.message
              : String(localPortfolioQuery.error)
            : null
        }
        canSyncLocal={isDesktopRuntime}
        onSyncLocal={() => {
          void localPortfolioQuery.refetch();
          void portfolioPathsQuery.refetch();
        }}
        onOpenExternal={handleOpenExternal}
        onOpenLocalTarget={async (targetId) => {
          await openLocalPortfolioTarget(targetId);
        }}
      />
      )}

      {agentVisited && usageReady && (
        <div id="profile-agent-usage" hidden={panel !== 'agent'}>
          <ProfileAgentUsage
            key={activeProfileId}
            daily={daily}
            platformStats={tokens.data}
            loading={tokens.isLoading}
            failed={tokens.isError}
            onSyncToken={syncProfileTokens}
            onOpenAudit={openTokenDetails}
          />
        </div>
      )}
      {panel === 'agent' && !usageReady && (
        <p className="profile-panel-status" role="status">
          {isDesktopRuntime ? '正在确认当前账号…' : '请在 Personal Hub 桌面端查看本机 Agent 用量。'}
        </p>
      )}

      {panel === 'activity' && movementSummary && (
        <>
          <ProfileMovementStatsCard
            summary={movementSummary}
            sectionRef={movementSectionRef}
            onOpenSourcesModal={() => setShowSportSourcesModal(true)}
          />
          <ProfileActivityHeatmap domain="movement" values={dailyMovement} />
        </>
      )}
      {panel === 'activity' && !movementSummary && (
        <p className="profile-panel-status" role="status">正在读取运动记录…</p>
      )}

      {panel === 'travel' && (
        <Suspense fallback={<p className="profile-panel-status" role="status">正在打开旅行与证件…</p>}>
          <ProfileTravelPanel identity={portfolioProfile.identity} />
        </Suspense>
      )}

      {usageReady && tokenDetailsProfile === activeProfileId && (
        <TokenDashboardModal isOpen onClose={() => setTokenDetailsProfile(null)} />
      )}

      {showSportSourcesModal && movementSummary && (
        <SportSourcesAndPbsModal
          isOpen
          onClose={() => setShowSportSourcesModal(false)}
          summary={movementSummary}
          sportArchives={sportArchives}
          isSyncingSuunto={isSyncingSuunto}
          isSuuntoConnected={suuntoConnection.isConnected}
          suuntoSyncMessage={suuntoSyncMessage}
          onSyncAllHistory={async () => {
            await syncAllHistoryFromSuunto({ years: 5 });
          }}
          onSaveArchives={updateSportArchives}
        />
      )}
    </div>
  );
}
