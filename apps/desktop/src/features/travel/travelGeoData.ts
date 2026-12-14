/** 加载地图地理数据及地区索引，供足迹视图使用。 */

import { geoArea, geoCentroid, geoMercator, geoNaturalEarth1, geoPath } from 'd3-geo';
import { feature as topoToFeature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import type { Feature, FeatureCollection, Geometry, Position } from 'geojson';
import type { GeoAreaCoordinateMeta } from './travelAnalytics';

const EARTH_RADIUS_KM = 6371.0088;
const STERADIAN_TO_KM2 = EARTH_RADIUS_KM * EARTH_RADIUS_KM;
const HALF_SPHERE_SR = 2 * Math.PI;

export const CHINA_SVG_WIDTH = 960;
export const CHINA_SVG_HEIGHT = 660;
export const WORLD_SVG_WIDTH = 960;
export const WORLD_SVG_HEIGHT = 510;

/**
 * 修正 RFC 7946 (逆时针外环) 与 d3-geo (顺时针外环) 球面多边形绕序差异：
 * 若单个外环球面面积 > 2π，说明被 d3-geo 识别为“整球挖洞”，翻转外环顶点顺序即可恢复正常多边形与真实质心/面积。
 */
export function normalizeRingWinding(ring: Position[], shouldBeHole: boolean): Position[] {
  const ringArea = geoArea({
    type: 'Polygon',
    coordinates: [ring],
  });
  const isExteriorInD3 = ringArea <= HALF_SPHERE_SR;
  const needsReverse = shouldBeHole ? isExteriorInD3 : !isExteriorInD3;
  return needsReverse ? [...ring].reverse() : ring;
}

export function normalizeFeatureForD3Geo<P>(
  feature: Feature<Geometry, P>
): Feature<Geometry, P> {
  const geom = feature.geometry;
  if (!geom) return feature;
  if (geom.type === 'Polygon') {
    return {
      ...feature,
      geometry: {
        ...geom,
        coordinates: geom.coordinates.map((ring, idx) => normalizeRingWinding(ring, idx > 0)),
      },
    };
  }
  if (geom.type === 'MultiPolygon') {
    return {
      ...feature,
      geometry: {
        ...geom,
        coordinates: geom.coordinates.map((poly) =>
          poly.map((ring, idx) => normalizeRingWinding(ring, idx > 0))
        ),
      },
    };
  }
  return feature;
}

export interface ChinaCityGeoItem extends GeoAreaCoordinateMeta {
  adcode: string;
  cityName: string;
  cityNameEn: string;
  provinceCode: string;
  provinceName: string;
  pathD: string;
  px: number;
  py: number;
}

export interface ChinaProvinceGeoItem {
  provinceCode: string;
  provinceName: string;
  provinceNameEn: string;
  pathD: string;
  px: number;
  py: number;
  cities: ChinaCityGeoItem[];
}

export interface ChinaGeoBundle {
  cities: ChinaCityGeoItem[];
  cityByAdcode: Map<string, ChinaCityGeoItem>;
  provinces: ChinaProvinceGeoItem[];
  provinceByCode: Map<string, ChinaProvinceGeoItem>;
  nationPathD: string;
  totalAreaKm2: number;
}

export type WorldPointMarkerMode = 'always' | 'zoom_or_active' | 'none';

export interface WorldCountryGeoItem extends GeoAreaCoordinateMeta {
  isoCode: string;
  isoCode3?: string;
  nameZh: string;
  fullNameZh: string;
  nameEn: string;
  continent: string;
  pathD: string;
  px: number;
  py: number;
  /** 在 960×510 矢量画布中的投影像素面积（用于识别肉眼难辨的袖珍国家） */
  pixelArea?: number;
  /** 是否属于投影轮廓极小、常规视图下难直接点中的袖珍国家/地区 */
  isMicroState?: boolean;
  /** 缺少独立矢量轮廓的小地区（如香港、澳门），以高精度发光标点渲染并支持独立打卡与签证联动 */
  isPointMarker?: boolean;
  /** 交互标点显示策略：常驻 / 放大或处于点亮·持签·搜索聚焦态显示 / 不显示 */
  pointMarkerMode?: WorldPointMarkerMode;
}

export interface WorldGeoBundle {
  countries: WorldCountryGeoItem[];
  countryByIso: Map<string, WorldCountryGeoItem>;
  projectLocation: (lng: number, lat: number) => [number, number] | null;
  continents: string[];
  totalAreaKm2: number;
}

/** 全球底图缺失独立多边形的重点小地区补齐清单（支持搜索、点亮、签证关联与地图精确标点） */
const SUPPLEMENTAL_WORLD_POINT_MARKERS: ReadonlyArray<{
  isoCode: string;
  isoCode3: string;
  nameZh: string;
  fullNameZh: string;
  continent: string;
  lng: number;
  lat: number;
  areaKm2: number;
}> = [
  {
    isoCode: 'HK',
    isoCode3: 'HKG',
    nameZh: '中国香港',
    fullNameZh: '中华人民共和国香港特别行政区',
    continent: '亚洲',
    lng: 114.1694,
    lat: 22.3193,
    areaKm2: 1114,
  },
  {
    isoCode: 'MO',
    isoCode3: 'MAC',
    nameZh: '中国澳门',
    fullNameZh: '中华人民共和国澳门特别行政区',
    continent: '亚洲',
    lng: 113.5439,
    lat: 22.1987,
    areaKm2: 33,
  },
];

/**
 * 1x 全球视图下默认常驻交互标点的袖珍国家与重点地区：
 * 轮廓投影极小（如新加坡仅 0.83×0.37px、马尔代夫仅 0.11×0.25px）且与大国间距清晰，常驻标点可直接辨识与点亮。
 */
const ALWAYS_VISIBLE_POINT_MARKER_ISOS = new Set([
  'HK',
  'MO',
  'SG',
  'MV',
  'MT',
  'BH',
  'SC',
  'MU',
  'PW',
]);

let englishRegionDisplayNames: Intl.DisplayNames | null | undefined;

function resolveEnglishRegionName(isoCode: string): string {
  if (englishRegionDisplayNames === undefined) {
    try {
      englishRegionDisplayNames =
        typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
          ? new Intl.DisplayNames(['en'], { type: 'region' })
          : null;
    } catch {
      englishRegionDisplayNames = null;
    }
  }
  if (!englishRegionDisplayNames) return isoCode;
  try {
    return englishRegionDisplayNames.of(isoCode) ?? isoCode;
  } catch {
    return isoCode;
  }
}

const CONTINENT_BY_ISO: Record<string, string> = {
  // 亚洲
  CN: '亚洲', HK: '亚洲', MO: '亚洲', JP: '亚洲', KR: '亚洲', KP: '亚洲', MN: '亚洲', SG: '亚洲',
  TH: '亚洲', VN: '亚洲', MY: '亚洲', ID: '亚洲', PH: '亚洲', KH: '亚洲', LA: '亚洲', MM: '亚洲',
  BN: '亚洲', TL: '亚洲', IN: '亚洲', PK: '亚洲', BD: '亚洲', LK: '亚洲', NP: '亚洲', BT: '亚洲',
  MV: '亚洲', AF: '亚洲', KZ: '亚洲', UZ: '亚洲', TM: '亚洲', KG: '亚洲', TJ: '亚洲', AE: '亚洲',
  SA: '亚洲', QA: '亚洲', KW: '亚洲', OM: '亚洲', BH: '亚洲', YE: '亚洲', IQ: '亚洲', IR: '亚洲',
  JO: '亚洲', LB: '亚洲', SY: '亚洲', IL: '亚洲', PS: '亚洲', TR: '亚洲', CY: '亚洲', GE: '亚洲',
  AM: '亚洲', AZ: '亚洲',
  // 欧洲
  GB: '欧洲', IE: '欧洲', FR: '欧洲', DE: '欧洲', IT: '欧洲', ES: '欧洲', PT: '欧洲', NL: '欧洲',
  BE: '欧洲', LU: '欧洲', CH: '欧洲', AT: '欧洲', PL: '欧洲', CZ: '欧洲', SK: '欧洲', HU: '欧洲',
  RO: '欧洲', BG: '欧洲', GR: '欧洲', HR: '欧洲', SI: '欧洲', RS: '欧洲', BA: '欧洲', ME: '欧洲',
  MK: '欧洲', AL: '欧洲', SE: '欧洲', NO: '欧洲', FI: '欧洲', DK: '欧洲', IS: '欧洲', EE: '欧洲',
  LV: '欧洲', LT: '欧洲', UA: '欧洲', BY: '欧洲', MD: '欧洲', RU: '欧洲', MT: '欧洲', MC: '欧洲',
  AD: '欧洲', SM: '欧洲', VA: '欧洲', LI: '欧洲', XK: '欧洲',
  // 北美洲
  US: '北美洲', CA: '北美洲', MX: '北美洲', GL: '北美洲', CU: '北美洲', JM: '北美洲', HT: '北美洲',
  DO: '北美洲', BS: '北美洲', PR: '北美洲', GT: '北美洲', BZ: '北美洲', HN: '北美洲', SV: '北美洲',
  NI: '北美洲', CR: '北美洲', PA: '北美洲', TT: '北美洲', BB: '北美洲',
  // 南美洲
  BR: '南美洲', AR: '南美洲', CL: '南美洲', CO: '南美洲', PE: '南美洲', VE: '南美洲', EC: '南美洲',
  BO: '南美洲', PY: '南美洲', UY: '南美洲', GY: '南美洲', SR: '南美洲', FK: '南美洲',
  // 大洋洲
  AU: '大洋洲', NZ: '大洋洲', PG: '大洋洲', FJ: '大洋洲', SB: '大洋洲', VU: '大洋洲', NC: '大洋洲',
  WS: '大洋洲', TO: '大洋洲', FM: '大洋洲', PW: '大洋洲', KI: '大洋洲', PF: '大洋洲', GU: '大洋洲',
  // 非洲
  EG: '非洲', MA: '非洲', DZ: '非洲', TN: '非洲', LY: '非洲', ZA: '非洲', KE: '非洲', TZ: '非洲',
  ET: '非洲', NG: '非洲', GH: '非洲', SN: '非洲', CI: '非洲', CM: '非洲', UG: '非洲', RW: '非洲',
  ZM: '非洲', ZW: '非洲', BW: '非洲', NA: '非洲', MZ: '非洲', AO: '非洲', MG: '非洲', MU: '非洲',
  SC: '非洲', SD: '非洲', SS: '非洲', CD: '非洲', CG: '非洲', GA: '非洲', ML: '非洲', NE: '非洲',
  TD: '非洲', BF: '非洲', GN: '非洲', SL: '非洲', LR: '非洲', TG: '非洲', BJ: '非洲', MR: '非洲',
  SO: '非洲', DJ: '非洲', ER: '非洲', MW: '非洲', LS: '非洲', SZ: '非洲', EH: '非洲',
  // 南极洲
  AQ: '南极洲',
};

const CONTINENT_ORDER = ['亚洲', '欧洲', '北美洲', '南美洲', '大洋洲', '非洲', '南极洲'];

function inferContinent(isoCode: string, lng: number, lat: number): string {
  const hit = CONTINENT_BY_ISO[isoCode];
  if (hit) return hit;
  if (lat < -60) return '南极洲';
  if (lng < -30) return lat >= 12 ? '北美洲' : '南美洲';
  if (lng >= -25 && lng <= 55 && lat < 35) return '非洲';
  if (lng >= -25 && lng <= 45 && lat >= 35) return '欧洲';
  if (lng > 110 && lat < -8) return '大洋洲';
  return '亚洲';
}

/**
 * 纯函数构建全球矢量地图数据包（供前端懒加载与单元测试复用）
 */
export function buildWorldGeoBundleFromFeatureCollection(
  fc: FeatureCollection<Geometry, Record<string, unknown>>
): WorldGeoBundle {
  // 保留包含南极洲 (AQ) 在内的全部有效 ISO 国家/地区，并规范化球面绕序
  const validFeatures: Feature<Geometry, Record<string, unknown>>[] = [];
  for (const f of fc.features) {
    const iso = String(f.properties?.iso_a2 ?? '').trim().toUpperCase();
    if (!iso || iso === '-99') continue;
    validFeatures.push(normalizeFeatureForD3Geo(f));
  }

  const displayFc: FeatureCollection<Geometry, Record<string, unknown>> = {
    type: 'FeatureCollection',
    features: validFeatures,
  };

  const projection = geoNaturalEarth1().fitExtent(
    [
      [16, 14],
      [WORLD_SVG_WIDTH - 16, WORLD_SVG_HEIGHT - 14],
    ],
    displayFc
  );
  const pathGen = geoPath(projection);

  const countryByIso = new Map<string, WorldCountryGeoItem>();
  const pixelMetricByIso = new Map<string, { pixelArea: number; maxDim: number }>();
  let totalAreaKm2 = 0;

  for (const f of validFeatures) {
    const isoCode = String(f.properties?.iso_a2 ?? '').trim().toUpperCase();
    const rawIso3 = String(f.properties?.iso_a3 ?? '').trim().toUpperCase();
    const isoCode3 = rawIso3 && rawIso3 !== '-99' ? rawIso3 : undefined;
    const nameZh = String(f.properties?.name ?? '').trim();
    const fullNameZh = String(f.properties?.full_name ?? nameZh).trim();
    const pathD = pathGen(f) ?? '';
    if (!isoCode || !nameZh || !pathD) continue;

    const areaKm2 = Math.max(1, geoArea(f) * STERADIAN_TO_KM2);
    const [lng, lat] = geoCentroid(f);
    const projected = projection([lng, lat]) ?? [0, 0];
    const featurePixelArea = Math.max(0, pathGen.area(f) || 0);
    const [[x0, y0], [x1, y1]] = pathGen.bounds(f);
    const featureMaxDim =
      Number.isFinite(x0) && Number.isFinite(x1) && Number.isFinite(y0) && Number.isFinite(y1)
        ? Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))
        : 0;
    const prevMetric = pixelMetricByIso.get(isoCode);
    pixelMetricByIso.set(isoCode, {
      pixelArea: (prevMetric?.pixelArea ?? 0) + featurePixelArea,
      maxDim: Math.max(prevMetric?.maxDim ?? 0, featureMaxDim),
    });
    totalAreaKm2 += areaKm2;

    const existing = countryByIso.get(isoCode);
    if (existing) {
      existing.pathD = `${existing.pathD} ${pathD}`;
      existing.areaKm2 += areaKm2;
      if (!existing.isoCode3 && isoCode3) {
        existing.isoCode3 = isoCode3;
      }
      if (areaKm2 > existing.areaKm2 - areaKm2) {
        existing.nameZh = nameZh;
        existing.fullNameZh = fullNameZh;
        existing.name = nameZh;
        existing.px = projected[0];
        existing.py = projected[1];
        existing.lng = lng;
        existing.lat = lat;
      }
      continue;
    }

    const continent = inferContinent(isoCode, lng, lat);
    countryByIso.set(isoCode, {
      id: isoCode,
      name: nameZh,
      isoCode,
      isoCode3,
      nameZh,
      fullNameZh,
      nameEn: resolveEnglishRegionName(isoCode),
      continent,
      pathD,
      px: projected[0],
      py: projected[1],
      lng,
      lat,
      areaKm2,
      isPointMarker: false,
    });
  }

  // 补齐中国香港 (HK)、中国澳门 (MO) 等缺失独立轮廓的重点小地区标点
  for (const marker of SUPPLEMENTAL_WORLD_POINT_MARKERS) {
    if (countryByIso.has(marker.isoCode)) continue;
    const projected = projection([marker.lng, marker.lat]) ?? [0, 0];
    countryByIso.set(marker.isoCode, {
      id: marker.isoCode,
      name: marker.nameZh,
      isoCode: marker.isoCode,
      isoCode3: marker.isoCode3,
      nameZh: marker.nameZh,
      fullNameZh: marker.fullNameZh,
      nameEn: resolveEnglishRegionName(marker.isoCode),
      continent: marker.continent,
      pathD: '',
      px: projected[0],
      py: projected[1],
      lng: marker.lng,
      lat: marker.lat,
      areaKm2: marker.areaKm2,
      pixelArea: 0,
      isMicroState: true,
      isPointMarker: true,
      pointMarkerMode: 'always',
    });
  }

  // 按合并后的画布投影尺寸识别袖珍国家，并分配交互标点显示策略
  for (const country of countryByIso.values()) {
    if (country.isPointMarker) continue;
    const metric = pixelMetricByIso.get(country.isoCode) ?? { pixelArea: 0, maxDim: 0 };
    const isMicroState = metric.pixelArea < 1.2 || metric.maxDim < 2.0;
    country.pixelArea = Number(metric.pixelArea.toFixed(4));
    country.isMicroState = isMicroState;
    country.pointMarkerMode = ALWAYS_VISIBLE_POINT_MARKER_ISOS.has(country.isoCode)
      ? 'always'
      : isMicroState
      ? 'zoom_or_active'
      : 'none';
  }

  const countries = Array.from(countryByIso.values()).sort((a, b) =>
    a.nameZh.localeCompare(b.nameZh, 'zh-CN')
  );

  const presentContinents = new Set(countries.map((c) => c.continent));
  const continents = CONTINENT_ORDER.filter((c) => presentContinents.has(c));

  return {
    countries,
    countryByIso,
    projectLocation: (lng, lat) => projection([lng, lat]),
    continents,
    totalAreaKm2,
  };
}

let chinaBundleCache: Promise<ChinaGeoBundle> | null = null;
let worldBundleCache: Promise<WorldGeoBundle> | null = null;

/**
 * 纯函数构建中国 34 省级行政区 + 372 地级市矢量数据包（供懒加载与测试复用）
 */
export function buildChinaGeoBundleFromTopology(
  topo: Topology<{
    prefectures: GeometryCollection<Record<string, unknown>>;
    provinces: GeometryCollection<Record<string, unknown>>;
    nation: GeometryCollection<Record<string, unknown>>;
  }>
): ChinaGeoBundle {
  const provincesFc = topoToFeature(topo, topo.objects.provinces) as FeatureCollection<
    Geometry,
    Record<string, unknown>
  >;
  const prefecturesFc = topoToFeature(topo, topo.objects.prefectures) as FeatureCollection<
    Geometry,
    Record<string, unknown>
  >;
  const nationFc = topoToFeature(topo, topo.objects.nation) as FeatureCollection<
    Geometry,
    Record<string, unknown>
  >;

  const projection = geoMercator().fitExtent(
    [
      [34, 24],
      [CHINA_SVG_WIDTH - 48, CHINA_SVG_HEIGHT - 28],
    ],
    provincesFc
  );
  const pathGen = geoPath(projection);

  const provinceByCode = new Map<string, ChinaProvinceGeoItem>();
  const provinces: ChinaProvinceGeoItem[] = [];

  for (const f of provincesFc.features) {
    const code = String(f.properties?.['区划码'] ?? f.properties?.id ?? '').trim();
    const nameZh = String(f.properties?.['地名'] ?? f.properties?.name ?? '').trim();
    const nameEn = String(f.properties?.name ?? nameZh).trim();
    const pathD = pathGen(f) ?? '';
    if (!code || !pathD) continue;
    const centroid = geoCentroid(f);
    const projected = projection(centroid) ?? [0, 0];
    const item: ChinaProvinceGeoItem = {
      provinceCode: code,
      provinceName: nameZh,
      provinceNameEn: nameEn,
      pathD,
      px: projected[0],
      py: projected[1],
      cities: [],
    };
    provinces.push(item);
    provinceByCode.set(code, item);
  }

  const cities: ChinaCityGeoItem[] = [];
  const cityByAdcode = new Map<string, ChinaCityGeoItem>();
  let totalAreaKm2 = 0;

  for (const f of prefecturesFc.features) {
    const adcode = String(f.properties?.['区划码'] ?? f.properties?.id ?? '').trim();
    const cityName = String(f.properties?.['地名'] ?? f.properties?.name ?? '').trim();
    const cityNameEn = String(f.properties?.name ?? cityName).trim();
    const pathD = pathGen(f) ?? '';
    if (!adcode || !cityName || !pathD) continue;

    const provinceCode = `${adcode.slice(0, 2)}0000`;
    const prov = provinceByCode.get(provinceCode);
    const provinceName = prov?.provinceName ?? cityName;
    const [lng, lat] = geoCentroid(f);
    const projected = projection([lng, lat]) ?? [0, 0];
    const areaKm2 = Math.max(10, geoArea(f) * STERADIAN_TO_KM2);
    totalAreaKm2 += areaKm2;

    const cityItem: ChinaCityGeoItem = {
      id: adcode,
      name: cityName,
      adcode,
      cityName,
      cityNameEn,
      provinceCode,
      provinceName,
      pathD,
      px: projected[0],
      py: projected[1],
      lng,
      lat,
      areaKm2,
    };
    cities.push(cityItem);
    cityByAdcode.set(adcode, cityItem);
    prov?.cities.push(cityItem);
  }

  provinces.sort((a, b) => a.provinceCode.localeCompare(b.provinceCode));
  for (const prov of provinces) {
    prov.cities.sort((a, b) => a.adcode.localeCompare(b.adcode));
  }

  const nationPathD = nationFc.features.map((f) => pathGen(f) ?? '').join(' ');

  return {
    cities,
    cityByAdcode,
    provinces,
    provinceByCode,
    nationPathD,
    totalAreaKm2,
  };
}

/** 仅供单元测试注入离线预构建矢量地图缓存（避免 Node 测试环境触发 Vite `?url` 动态导入） */
export function setTravelGeoBundleCacheForTest(bundles: {
  china?: ChinaGeoBundle | null;
  world?: WorldGeoBundle | null;
}): void {
  if ('china' in bundles) {
    chinaBundleCache = bundles.china ? Promise.resolve(bundles.china) : null;
  }
  if ('world' in bundles) {
    worldBundleCache = bundles.world ? Promise.resolve(bundles.world) : null;
  }
}

/**
 * 异步懒加载中国 34 省级行政区 + 372 地级市离线高精度矢量地图（静态资源直读，不增大主包）
 */
export function loadChinaGeoBundle(): Promise<ChinaGeoBundle> {
  if (chinaBundleCache) return chinaBundleCache;

  chinaBundleCache = (async () => {
    const assetMod = await import('cn-atlas/cn-atlas.json?url');
    const response = await fetch(assetMod.default);
    if (!response.ok) {
      throw new Error(`加载中国矢量地图资源失败 (${response.status})`);
    }
    const topo = (await response.json()) as Topology<{
      prefectures: GeometryCollection<Record<string, unknown>>;
      provinces: GeometryCollection<Record<string, unknown>>;
      nation: GeometryCollection<Record<string, unknown>>;
    }>;

    return buildChinaGeoBundleFromTopology(topo);
  })();

  return chinaBundleCache;
}

/**
 * 异步懒加载全球中文矢量地图（包含南极洲及港澳标点补齐，天然主权合规）
 */
export function loadWorldGeoBundle(): Promise<WorldGeoBundle> {
  if (worldBundleCache) return worldBundleCache;

  worldBundleCache = (async () => {
    const assetMod = await import('@surbowl/world-geo-json-zh/world.zh.json?url');
    const response = await fetch(assetMod.default);
    if (!response.ok) {
      throw new Error(`加载全球矢量地图资源失败 (${response.status})`);
    }
    const fc = (await response.json()) as FeatureCollection<
      Geometry,
      Record<string, unknown>
    >;
    return buildWorldGeoBundleFromFeatureCollection(fc);
  })();

  return worldBundleCache;
}

/** 热门签证与签注目的地快选（包含中国香港、中国澳门与主要出境国家） */
export const POPULAR_VISA_DESTINATIONS: ReadonlyArray<{ isoCode: string; nameZh: string }> = [
  { isoCode: 'HK', nameZh: '中国香港' },
  { isoCode: 'MO', nameZh: '中国澳门' },
  { isoCode: 'JP', nameZh: '日本' },
  { isoCode: 'KR', nameZh: '韩国' },
  { isoCode: 'SG', nameZh: '新加坡' },
  { isoCode: 'TH', nameZh: '泰国' },
  { isoCode: 'MY', nameZh: '马来西亚' },
  { isoCode: 'US', nameZh: '美国' },
  { isoCode: 'GB', nameZh: '英国' },
  { isoCode: 'FR', nameZh: '法国（申根）' },
  { isoCode: 'DE', nameZh: '德国（申根）' },
  { isoCode: 'IT', nameZh: '意大利（申根）' },
  { isoCode: 'AU', nameZh: '澳大利亚' },
  { isoCode: 'NZ', nameZh: '新西兰' },
  { isoCode: 'CA', nameZh: '加拿大' },
  { isoCode: 'AE', nameZh: '阿联酋' },
];
