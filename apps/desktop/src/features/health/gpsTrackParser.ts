/** 解析训练轨迹点和时间戳，计算可用的路线与持续时间。 */

import {
  GpsTrackPoint,
  WorkoutGpsTrack,
  WorkoutGpsTrackSchema,
} from '@personal-hub/contracts';

const EARTH_RADIUS_METERS = 6371000;
const MAX_STORED_POINTS = 360;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineMeters(a: GpsTrackPoint, b: GpsTrackPoint): number {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLon * sinLon;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

function downsamplePoints(points: GpsTrackPoint[], maxPoints = MAX_STORED_POINTS): GpsTrackPoint[] {
  if (points.length <= maxPoints) return points;
  const sampled: GpsTrackPoint[] = [];
  const step = (points.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i += 1) {
    const idx = i === maxPoints - 1 ? points.length - 1 : Math.round(i * step);
    sampled.push(points[idx]);
  }
  return sampled;
}

function isValidCoord(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

function extractXmlTagText(block: string, tagName: string): string | null {
  const re = new RegExp(`<(?:\\w+:)?${tagName}\\b[^>]*>([\\s\\S]*?)<\\/(?:\\w+:)?${tagName}>`, 'i');
  const m = block.match(re);
  return m ? m[1].trim() : null;
}

function parseGpxPoints(xml: string): GpsTrackPoint[] {
  const pts: GpsTrackPoint[] = [];
  const tagRegex = /<(?:\w+:)?(?:trkpt|rtept)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?(?:trkpt|rtept)>)/gi;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(xml)) !== null) {
    const attrs = match[1] || '';
    const inner = match[2] || '';
    const latMatch = attrs.match(/\blat\s*=\s*["']([^"']+)["']/i);
    const lonMatch = attrs.match(/\blon\s*=\s*["']([^"']+)["']/i);
    if (!latMatch || !lonMatch) continue;
    const lat = Number(latMatch[1]);
    const lon = Number(lonMatch[1]);
    if (!isValidCoord(lat, lon)) continue;

    const eleText = extractXmlTagText(inner, 'ele');
    const ele = eleText !== null && eleText !== '' && Number.isFinite(Number(eleText))
      ? Number(eleText)
      : null;
    const timeText = extractXmlTagText(inner, 'time');
    pts.push({
      lat,
      lon,
      ele,
      time: timeText || null,
    });
  }
  return pts;
}

function parseTcxPoints(xml: string): GpsTrackPoint[] {
  const pts: GpsTrackPoint[] = [];
  const tpRegex = /<(?:\w+:)?Trackpoint\b[^>]*>([\s\S]*?)<\/(?:\w+:)?Trackpoint>/gi;
  let match: RegExpExecArray | null;
  while ((match = tpRegex.exec(xml)) !== null) {
    const inner = match[1] || '';
    const latText = extractXmlTagText(inner, 'LatitudeDegrees');
    const lonText = extractXmlTagText(inner, 'LongitudeDegrees');
    if (latText === null || lonText === null) continue;
    const lat = Number(latText);
    const lon = Number(lonText);
    if (!isValidCoord(lat, lon)) continue;

    const eleText = extractXmlTagText(inner, 'AltitudeMeters');
    const ele = eleText !== null && eleText !== '' && Number.isFinite(Number(eleText))
      ? Number(eleText)
      : null;
    const timeText = extractXmlTagText(inner, 'Time');
    pts.push({
      lat,
      lon,
      ele,
      time: timeText || null,
    });
  }
  return pts;
}

function parseJsonOrGeoJsonPoints(text: string): {
  points: GpsTrackPoint[];
  format: 'geojson' | 'json';
} {
  const parsed = JSON.parse(text) as unknown;

  const extractCoordPairs = (coords: unknown[], coordTimes?: unknown[]): GpsTrackPoint[] => {
    const out: GpsTrackPoint[] = [];
    for (let i = 0; i < coords.length; i += 1) {
      const item = coords[i];
      if (!Array.isArray(item) || item.length < 2) continue;
      const lon = Number(item[0]);
      const lat = Number(item[1]);
      if (!isValidCoord(lat, lon)) continue;
      const ele = item.length >= 3 && Number.isFinite(Number(item[2])) ? Number(item[2]) : null;
      const time =
        Array.isArray(coordTimes) && typeof coordTimes[i] === 'string'
          ? coordTimes[i] as string
          : null;
      out.push({ lat, lon, ele, time });
    }
    return out;
  };

  if (Array.isArray(parsed)) {
    const pts: GpsTrackPoint[] = [];
    for (const row of parsed) {
      if (row && typeof row === 'object' && !Array.isArray(row)) {
        const obj = row as Record<string, unknown>;
        const lat = Number(obj.lat ?? obj.latitude);
        const lon = Number(obj.lon ?? obj.lng ?? obj.longitude);
        if (!isValidCoord(lat, lon)) continue;
        const eleRaw = obj.ele ?? obj.altitude ?? obj.elevation;
        const ele = eleRaw !== null && eleRaw !== undefined && Number.isFinite(Number(eleRaw))
          ? Number(eleRaw)
          : null;
        const time = typeof obj.time === 'string' ? obj.time : typeof obj.timestamp === 'string' ? obj.timestamp : null;
        pts.push({ lat, lon, ele, time });
      }
    }
    return { points: pts, format: 'json' };
  }

  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.points)) {
      return { points: parseJsonOrGeoJsonPoints(JSON.stringify(obj.points)).points, format: 'json' };
    }
    if (obj.type === 'LineString' && Array.isArray(obj.coordinates)) {
      return { points: extractCoordPairs(obj.coordinates), format: 'geojson' };
    }
    if (obj.type === 'MultiLineString' && Array.isArray(obj.coordinates)) {
      const merged: GpsTrackPoint[] = [];
      for (const seg of obj.coordinates) {
        if (Array.isArray(seg)) merged.push(...extractCoordPairs(seg));
      }
      return { points: merged, format: 'geojson' };
    }
    if (obj.type === 'Feature' && obj.geometry && typeof obj.geometry === 'object') {
      const geom = obj.geometry as Record<string, unknown>;
      const props = (obj.properties && typeof obj.properties === 'object'
        ? obj.properties
        : {}) as Record<string, unknown>;
      const coordTimes = Array.isArray(props.coordTimes) ? props.coordTimes : undefined;
      if (geom.type === 'LineString' && Array.isArray(geom.coordinates)) {
        return { points: extractCoordPairs(geom.coordinates, coordTimes), format: 'geojson' };
      }
      if (geom.type === 'MultiLineString' && Array.isArray(geom.coordinates)) {
        const merged: GpsTrackPoint[] = [];
        for (const seg of geom.coordinates) {
          if (Array.isArray(seg)) merged.push(...extractCoordPairs(seg));
        }
        return { points: merged, format: 'geojson' };
      }
    }
    if (obj.type === 'FeatureCollection' && Array.isArray(obj.features)) {
      const merged: GpsTrackPoint[] = [];
      for (const feat of obj.features) {
        const sub = parseJsonOrGeoJsonPoints(JSON.stringify(feat));
        merged.push(...sub.points);
      }
      return { points: merged, format: 'geojson' };
    }
  }

  return { points: [], format: 'json' };
}

/**
 * 解析常见 GPS 轨迹文件（GPX / TCX / GeoJSON / JSON 点列）为结构化航迹与统计结果
 */
export function parseGpsTrackFile(params: {
  fileName: string;
  content: string;
}): { success: true; track: WorkoutGpsTrack } | { success: false; error: string } {
  const fileName = (params.fileName || 'track.gpx').trim() || 'track.gpx';
  const raw = (params.content || '').trim();
  if (!raw) {
    return { success: false, error: '轨迹文件内容为空' };
  }

  const lowerName = fileName.toLowerCase();
  let format: WorkoutGpsTrack['format'];
  let rawPoints: GpsTrackPoint[];

  try {
    if (lowerName.endsWith('.geojson') || lowerName.endsWith('.json') || raw.startsWith('{') || raw.startsWith('[')) {
      const res = parseJsonOrGeoJsonPoints(raw);
      rawPoints = res.points;
      format = lowerName.endsWith('.geojson') ? 'geojson' : res.format;
    } else if (lowerName.endsWith('.tcx') || /<TrainingCenterDatabase/i.test(raw) || /<Trackpoint/i.test(raw)) {
      format = 'tcx';
      rawPoints = parseTcxPoints(raw);
    } else {
      format = 'gpx';
      rawPoints = parseGpxPoints(raw);
    }
  } catch (err) {
    return {
      success: false,
      error: `解析轨迹文件失败：${err instanceof Error ? err.message : '格式无效'}`,
    };
  }

  if (rawPoints.length < 2) {
    return {
      success: false,
      error: '未在文件中识别到至少 2 个有效 GPS 经纬度轨迹点（支持 GPX / TCX / GeoJSON / JSON）',
    };
  }

  let totalDistance = 0;
  for (let i = 1; i < rawPoints.length; i += 1) {
    totalDistance += haversineMeters(rawPoints[i - 1], rawPoints[i]);
  }

  const elevations = rawPoints
    .map((p) => p.ele)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

  let elevationGain: number | null = null;
  let minElevation: number | null = null;
  let maxElevation: number | null = null;
  if (elevations.length >= 2) {
    minElevation = Math.round(Math.min(...elevations) * 10) / 10;
    maxElevation = Math.round(Math.max(...elevations) * 10) / 10;
    let gain = 0;
    let lastEle: number | null = null;
    for (const p of rawPoints) {
      if (typeof p.ele === 'number' && Number.isFinite(p.ele)) {
        if (lastEle !== null && p.ele > lastEle) {
          gain += p.ele - lastEle;
        }
        lastEle = p.ele;
      }
    }
    elevationGain = Math.round(gain * 10) / 10;
  } else if (elevations.length === 1) {
    minElevation = Math.round(elevations[0] * 10) / 10;
    maxElevation = minElevation;
  }

  const times = rawPoints
    .map((p) => p.time)
    .filter((t): t is string => typeof t === 'string' && t.trim().length > 0);
  const startedAt = times.length > 0 ? times[0] : null;
  const endedAt = times.length > 1 ? times[times.length - 1] : null;

  const candidate: WorkoutGpsTrack = {
    fileName,
    format,
    pointCount: rawPoints.length,
    distanceMeters: Math.round(totalDistance),
    elevationGainMeters: elevationGain,
    minElevationMeters: minElevation,
    maxElevationMeters: maxElevation,
    startedAt,
    endedAt,
    points: downsamplePoints(rawPoints),
  };

  const validated = WorkoutGpsTrackSchema.safeParse(candidate);
  if (!validated.success) {
    return {
      success: false,
      error: validated.error.issues[0]?.message || 'GPS 轨迹数据校验未通过',
    };
  }

  return { success: true, track: validated.data };
}

/**
 * 若轨迹含起止时间戳，计算合法的持续秒数；否则返回 null
 */
export function computeTrackDurationSeconds(track: WorkoutGpsTrack): number | null {
  if (!track.startedAt || !track.endedAt) return null;
  const startMs = Date.parse(track.startedAt);
  const endMs = Date.parse(track.endedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return null;
  return Math.round((endMs - startMs) / 1000);
}
