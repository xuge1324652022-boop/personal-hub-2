/** 根据模块启用状态拦截对应路由入口。 */

import React from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Power } from 'lucide-react';
import { AppleBentoCard, AppleIconBadge, ApplePageStage } from '@/design-system';
import type { FeatureModuleManifest } from './types';
import { useModuleRegistryStore } from './moduleRegistryStore';

interface ModuleRouteGuardProps {
  manifest: FeatureModuleManifest;
}

export const ModuleRouteGuard: React.FC<ModuleRouteGuardProps> = ({ manifest }) => {
  const navigate = useNavigate();
  const enabled = useModuleRegistryStore((s) =>
    manifest.core ? true : !s.disabledModuleIds.includes(manifest.id)
  );
  const setModuleEnabled = useModuleRegistryStore((s) => s.setModuleEnabled);

  if (!enabled) {
    return (
      <ApplePageStage moduleId={manifest.id} className="mx-auto flex max-w-lg items-center justify-center py-20">
        <AppleBentoCard padding="lg" className="w-full text-center space-y-5">
          <div className="mx-auto flex justify-center">
            <AppleIconBadge icon={manifest.icon} gradient={manifest.accentGradient} size="lg" />
          </div>
          <div className="space-y-1.5">
            <p className="text-[11.5px] font-semibold uppercase tracking-wider text-muted-foreground">
              {manifest.code} · 模块已停用
            </p>
            <h2 className="text-[20px] font-semibold tracking-tight text-foreground">
              「{manifest.name}」当前处于隐藏状态
            </h2>
            <p className="text-[13px] text-muted-foreground leading-relaxed">
              {manifest.description}。你可以随时重新启用该功能模块，所有本地与云端数据均完好保留。
            </p>
          </div>
          <div className="flex items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="apple-pressable inline-flex items-center gap-1.5 h-9 px-4 rounded-[10px] border border-border bg-surface-subtle hover:bg-accent text-[13px] font-medium text-foreground transition"
            >
              <ArrowLeft size={14} />
              返回总览
            </button>
            <button
              type="button"
              onClick={() => setModuleEnabled(manifest.id, true)}
              className="apple-pressable inline-flex items-center gap-1.5 h-9 px-4 rounded-[10px] bg-primary text-primary-foreground text-[13px] font-semibold shadow-sm transition"
            >
              <Power size={14} />
              立即启用模块
            </button>
          </div>
        </AppleBentoCard>
      </ApplePageStage>
    );
  }

  const Component = manifest.component;

  return (
    <React.Suspense
      fallback={
        <div role="status" className="flex min-h-[280px] items-center justify-center text-xs text-muted-foreground">
          <span className="workspace-module-loading">正在载入「{manifest.name}」模块…</span>
        </div>
      }
    >
      <ApplePageStage
        moduleId={manifest.id}
        disableMotion={manifest.disableStageMotion}
        className={manifest.fullBleed ? 'h-full min-h-0 w-full flex flex-col' : 'min-h-0 w-full'}
      >
        <Component />
      </ApplePageStage>
    </React.Suspense>
  );
};
