/** 将经纬度转换为等比例画布坐标，供不同轨迹视图共用。 */

import type { GpsTrackPoint } from '@personal-hub/contracts';

export function buildTrackProjection(
  points: readonly GpsTrackPoint[] | undefined,
  width: number,
  height: number,
  padding: number
) {
  if (!points?.length) {
    return { polylinePoints: '', startPoint: null, endPoint: null, boundsText: '--' };
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  let totalLatitude = 0;
  for (const { lat, lon } of points) {
    minLat = Math.min(minLat, lat);
    maxLat = Math.max(maxLat, lat);
    minLon = Math.min(minLon, lon);
    maxLon = Math.max(maxLon, lon);
    totalLatitude += lat;
  }

  const avgLatRad = (totalLatitude / points.length) * (Math.PI / 180);
  const cosLat = Math.max(0.1, Math.cos(avgLatRad));
  const minX = minLon * cosLat;
  const minY = -maxLat;
  const spanX = Math.max(1e-7, maxLon * cosLat - minX);
  const spanY = Math.max(1e-7, -minLat - minY);
  const drawWidth = width - padding * 2;
  const drawHeight = height - padding * 2;
  const scale = Math.min(drawWidth / spanX, drawHeight / spanY);
  const offsetX = padding + (drawWidth - spanX * scale) / 2;
  const offsetY = padding + (drawHeight - spanY * scale) / 2;

  const coords = points.map(({ lat, lon }) => ({
    x: Number((offsetX + (lon * cosLat - minX) * scale).toFixed(2)),
    y: Number((offsetY + (-lat - minY) * scale).toFixed(2)),
  }));

  return {
    polylinePoints: coords.map(({ x, y }) => `${x},${y}`).join(' '),
    startPoint: coords[0] ?? null,
    endPoint: coords[coords.length - 1] ?? null,
    boundsText: `纬度 ${minLat.toFixed(4)}° ~ ${maxLat.toFixed(4)}° · 经度 ${minLon.toFixed(4)}° ~ ${maxLon.toFixed(4)}°`,
  };
}
