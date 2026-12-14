/** 将训练轨迹投影到弹窗画布，并展示路线摘要。 */

import React, { useMemo } from 'react';
import { MapPin, Mountain, Upload, X } from 'lucide-react';
import type { WorkoutGpsTrack, WorkoutRecord } from '@personal-hub/contracts';
import { buildTrackProjection } from '../trackProjection';
import { formatDistanceKm } from '@/features/health/healthAnalytics';

interface GpsTrackModalProps {
  workout: WorkoutRecord | null;
  onClose: () => void;
  onReplaceTrackFile?: (workoutId: string, file: File) => void;
  persistError?: string | null;
  onRetryPersist?: () => { success: boolean; error?: string };
}

function formatTrackTimestamp(iso?: string | null): string {
  if (!iso) return '--';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString('zh-CN', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function buildElevationProfile(track: WorkoutGpsTrack): {
  hasElevation: boolean;
  linePoints: string;
  areaPoints: string;
  minEle: number | null;
  maxEle: number | null;
} {
  const indexed = track.points
    .map((p, idx) => ({ idx, ele: p.ele }))
    .filter((item): item is { idx: number; ele: number } => typeof item.ele === 'number' && Number.isFinite(item.ele));

  if (indexed.length < 2) {
    return { hasElevation: false, linePoints: '', areaPoints: '', minEle: null, maxEle: null };
  }

  const minEle = Math.min(...indexed.map((i) => i.ele));
  const maxEle = Math.max(...indexed.map((i) => i.ele));
  const spanEle = Math.max(1, maxEle - minEle);
  const totalPts = Math.max(1, track.points.length - 1);

  const width = 640;
  const height = 110;
  const padX = 16;
  const padY = 12;
  const drawW = width - padX * 2;
  const drawH = height - padY * 2;

  const coords = indexed.map((item) => {
    const x = padX + (item.idx / totalPts) * drawW;
    const y = padY + drawH - ((item.ele - minEle) / spanEle) * drawH;
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });

  const firstX = padX + (indexed[0].idx / totalPts) * drawW;
  const lastX = padX + (indexed[indexed.length - 1].idx / totalPts) * drawW;
  const bottomY = (padY + drawH).toFixed(2);

  return {
    hasElevation: true,
    linePoints: coords.join(' '),
    areaPoints: `${firstX.toFixed(2)},${bottomY} ${coords.join(' ')} ${lastX.toFixed(2)},${bottomY}`,
    minEle,
    maxEle,
  };
}

export const GpsTrackModal: React.FC<GpsTrackModalProps> = ({
  workout,
  onClose,
  onReplaceTrackFile,
  persistError,
  onRetryPersist,
}) => {
  const track = workout?.gpsTrack ?? null;

  const routeGeometry = useMemo(
    () => (track ? buildTrackProjection(track.points, 640, 260, 24) : null),
    [track]
  );
  const elevationProfile = useMemo(
    () => (track ? buildElevationProfile(track) : null),
    [track]
  );

  if (!workout) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-label="GPS 运动轨迹回看"
    >
      <div className="w-full max-w-3xl rounded-2xl border border-border bg-card shadow-lg overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border bg-background">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <MapPin className="w-4 h-4 text-primary" />
              <h3 className="text-sm font-semibold text-foreground">
                GPS 轨迹回看：{workout.title}
              </h3>
            </div>
            <p className="text-xs text-muted-foreground">
              {workout.localDate} · {track ? `文件 ${track.fileName} (${track.format.toUpperCase()})` : '尚未关联轨迹文件'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg border border-border hover:bg-accent text-muted-foreground"
            aria-label="关闭轨迹窗口"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[82vh] overflow-y-auto">
          {persistError && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 dark:bg-red-500/10 dark:border-red-500/40 dark:text-red-400 text-xs flex flex-wrap items-center justify-between gap-2">
              <span>{persistError}</span>
              {onRetryPersist && (
                <button
                  type="button"
                  onClick={() => onRetryPersist()}
                  className="px-2.5 py-1 rounded border border-red-300 dark:border-red-500/40 hover:bg-red-100 dark:hover:bg-red-500/15 font-medium shrink-0"
                >
                  重试本地保存
                </button>
              )}
            </div>
          )}
          {!track || !routeGeometry ? (
            <div className="p-8 rounded-lg border border-dashed border-border bg-surface-subtle text-center space-y-3">
              <p className="text-sm text-muted-foreground">该运动记录暂未导入 GPS 轨迹文件。</p>
              {onReplaceTrackFile && (
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-primary text-primary-foreground hover:bg-primary/90 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  导入 GPX / TCX / GeoJSON 轨迹
                  <input
                    type="file"
                    accept=".gpx,.tcx,.geojson,.json"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) onReplaceTrackFile(workout.id, file);
                      e.target.value = '';
                    }}
                  />
                </label>
              )}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                <div className="p-2.5 rounded-lg border border-border bg-surface-subtle">
                  <div className="text-muted-foreground">轨迹距离</div>
                  <div className="font-semibold text-foreground mt-0.5">
                    {formatDistanceKm(track.distanceMeters)} km
                  </div>
                </div>
                <div className="p-2.5 rounded-lg border border-border bg-surface-subtle">
                  <div className="text-muted-foreground">采样点数</div>
                  <div className="font-semibold text-foreground mt-0.5">{track.pointCount} 点</div>
                </div>
                <div className="p-2.5 rounded-lg border border-border bg-surface-subtle">
                  <div className="text-muted-foreground">累计爬升</div>
                  <div className="font-semibold text-foreground mt-0.5">
                    {track.elevationGainMeters !== null && track.elevationGainMeters !== undefined
                      ? `${track.elevationGainMeters} m`
                      : '--'}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg border border-border bg-surface-subtle">
                  <div className="text-muted-foreground">最低 / 最高海拔</div>
                  <div className="font-semibold text-foreground mt-0.5">
                    {track.minElevationMeters !== null &&
                    track.minElevationMeters !== undefined &&
                    track.maxElevationMeters !== null &&
                    track.maxElevationMeters !== undefined
                      ? `${Math.round(track.minElevationMeters)} / ${Math.round(track.maxElevationMeters)} m`
                      : '--'}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg border border-border bg-surface-subtle">
                  <div className="text-muted-foreground">起止时间</div>
                  <div className="font-semibold text-foreground mt-0.5 text-[11px]">
                    {formatTrackTimestamp(track.startedAt)} ~ {formatTrackTimestamp(track.endedAt)}
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-border bg-surface-subtle p-3 space-y-2">
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>GPS 路径投影预览（绿点起点 / 红点终点）</span>
                  <span>{routeGeometry.boundsText}</span>
                </div>
                <svg viewBox="0 0 640 260" className="w-full h-56 rounded border border-border bg-slate-900">
                  <polyline
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={routeGeometry.polylinePoints}
                  />
                  {routeGeometry.startPoint && (
                    <circle
                      cx={routeGeometry.startPoint.x}
                      cy={routeGeometry.startPoint.y}
                      r="5.5"
                      fill="#10b981"
                      stroke="#ffffff"
                      strokeWidth="1.5"
                    />
                  )}
                  {routeGeometry.endPoint && (
                    <circle
                      cx={routeGeometry.endPoint.x}
                      cy={routeGeometry.endPoint.y}
                      r="5.5"
                      fill="#f43f5e"
                      stroke="#ffffff"
                      strokeWidth="1.5"
                    />
                  )}
                </svg>
              </div>

              <div className="rounded-lg border border-border bg-surface-subtle p-3 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <Mountain className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                  <span>海拔变化曲线</span>
                </div>
                {elevationProfile?.hasElevation ? (
                  <svg viewBox="0 0 640 110" className="w-full h-24">
                    <polygon points={elevationProfile.areaPoints} fill="rgba(245, 158, 11, 0.18)" />
                    <polyline
                      fill="none"
                      stroke="#f59e0b"
                      strokeWidth="2"
                      points={elevationProfile.linePoints}
                    />
                  </svg>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    该轨迹文件未包含海拔采样点（缺失海拔保持为空）。
                  </p>
                )}
              </div>

              {onReplaceTrackFile && (
                <div className="flex items-center justify-between pt-2 border-t border-border">
                  <span className="text-[11px] text-muted-foreground">
                    支持重新导入 GPX / TCX / GeoJSON / JSON 替换当前轨迹
                  </span>
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-border hover:bg-accent cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    替换轨迹文件
                    <input
                      type="file"
                      accept=".gpx,.tcx,.geojson,.json"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) onReplaceTrackFile(workout.id, file);
                        e.target.value = '';
                      }}
                    />
                  </label>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
