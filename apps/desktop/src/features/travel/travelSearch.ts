/** 构建足迹城市搜索索引并为查询结果排序。 */

import type { WorldCountryCheckin } from '@personal-hub/contracts';
import type { ChinaCityGeoItem, WorldCountryGeoItem } from './travelGeoData';

export type TravelMapScopeMode = 'china' | 'world';

export interface TravelMapViewState {
  zoom: number;
  pan: { x: number; y: number };
}

export const INITIAL_TRAVEL_MAP_VIEW: TravelMapViewState = {
  zoom: 1,
  pan: { x: 0, y: 0 },
};

export const MAX_TRAVEL_MAP_ZOOM = 10;

export const WHEEL_RELEASE_GRACE_MS = 320;

export interface TravelMapStageBounds {
  width: number;
  height: number;
}

/**
 * 对缩放和平移结果做平滑边界约束：
 * - zoom = 1 时强制归位 (0, 0)；
 * - zoom > 1 时保证地图最边缘最远刚好可居中到画布中心，既不限制边角聚焦，也防止拖飞出视口。
 */
export function clampTravelMapView(
  view: TravelMapViewState,
  stageBounds?: TravelMapStageBounds
): TravelMapViewState {
  const zoom = Math.max(1, Math.min(MAX_TRAVEL_MAP_ZOOM, view.zoom));
  if (zoom <= 1.001) return INITIAL_TRAVEL_MAP_VIEW;
  if (
    !stageBounds ||
    !Number.isFinite(stageBounds.width) ||
    !Number.isFinite(stageBounds.height) ||
    stageBounds.width <= 0 ||
    stageBounds.height <= 0
  ) {
    return { zoom, pan: view.pan };
  }

  const limitRatio = Math.min(zoom / 2, Math.max(0, zoom - 1));
  const maxPanX = stageBounds.width * limitRatio;
  const maxPanY = stageBounds.height * limitRatio;

  return {
    zoom,
    pan: {
      x: Number(Math.max(-maxPanX, Math.min(maxPanX, view.pan.x)).toFixed(2)),
      y: Number(Math.max(-maxPanY, Math.min(maxPanY, view.pan.y)).toFixed(2)),
    },
  };
}

export function zoomTravelMapView(
  view: TravelMapViewState,
  factor: number,
  anchor = { x: 0, y: 0 },
  stageBounds?: TravelMapStageBounds
): TravelMapViewState {
  const zoom = Math.max(1, Math.min(MAX_TRAVEL_MAP_ZOOM, view.zoom * factor));
  if (zoom <= 1.001) return INITIAL_TRAVEL_MAP_VIEW;
  if (zoom === view.zoom) return view;

  const ratio = zoom / view.zoom;
  return clampTravelMapView(
    {
      zoom,
      pan: {
        x: anchor.x + (view.pan.x - anchor.x) * ratio,
        y: anchor.y + (view.pan.y - anchor.y) * ratio,
      },
    },
    stageBounds
  );
}

export type WheelZoomDecision =
  | { action: 'ignore' }
  | { action: 'scroll_page'; showHint: boolean }
  | { action: 'zoom'; activateWheelZoom: boolean }
  | { action: 'absorb' }
  | { action: 'release_and_scroll' };

export interface ResolveWheelZoomDecisionParams {
  deltaY: number;
  ctrlKey: boolean;
  wheelZoomArmed: boolean;
  currentZoom: number;
  nowMs: number;
  lastZoomAtMs: number;
  modalOpen: boolean;
}

/**
 * 判定地图画布上滚轮事件的协同策略，实现“滚轮直接缩放地图”与“页面自由上下滑动”零冲突：
 * 1. 弹窗开启或 deltaY = 0 时不拦截；
 * 2. 按住 Ctrl（或触控板双指捏合）随时触发缩放并自动激活滚轮操控态；
 * 3. 未激活态下的普通滚轮完全放行给页面滑动，并可轻柔提示激活方式；
 * 4. 已激活态下：
 *    - 向上滚轮（放大）或当前处于放大状态（zoom > 1）时，直接拦截并平滑缩放；
 *    - 已处于 1x 最小倍率且继续向下滚轮：若刚完成缩小（320ms 惯性缓冲期内）则吸收防误滑，
 *      否则自动退出激活态并放行给页面向下滑动。
 */
export function resolveWheelZoomDecision({
  deltaY,
  ctrlKey,
  wheelZoomArmed,
  currentZoom,
  nowMs,
  lastZoomAtMs,
  modalOpen,
}: ResolveWheelZoomDecisionParams): WheelZoomDecision {
  if (modalOpen || deltaY === 0) {
    return { action: 'ignore' };
  }
  if (ctrlKey) {
    return { action: 'zoom', activateWheelZoom: true };
  }
  if (!wheelZoomArmed) {
    return { action: 'scroll_page', showHint: true };
  }
  if (deltaY > 0 && currentZoom <= 1.001) {
    if (lastZoomAtMs > 0 && nowMs - lastZoomAtMs < WHEEL_RELEASE_GRACE_MS) {
      return { action: 'absorb' };
    }
    return { action: 'release_and_scroll' };
  }
  return { action: 'zoom', activateWheelZoom: false };
}

export interface ComputeCenteredMapViewParams {
  targetPx: number;
  targetPy: number;
  svgWidth: number;
  svgHeight: number;
  stageWidth: number;
  stageHeight: number;
  targetZoom: number;
}

/**
 * 计算使 SVG 坐标 (targetPx, targetPy) 精确居中显示在地图舞台中心所需的 zoom 与 pan。
 * 对应容器 transform: `translate3d(pan.x, pan.y, 0) scale(zoom)`（transformOrigin: center center）
 * 以及内部 SVG `preserveAspectRatio="xMidYMid meet"` 居中适配。
 */
export function computeCenteredMapView({
  targetPx,
  targetPy,
  svgWidth,
  svgHeight,
  stageWidth,
  stageHeight,
  targetZoom,
}: ComputeCenteredMapViewParams): TravelMapViewState {
  const zoom = Math.max(1, Math.min(MAX_TRAVEL_MAP_ZOOM, targetZoom));
  if (
    zoom <= 1 ||
    !Number.isFinite(stageWidth) ||
    !Number.isFinite(stageHeight) ||
    stageWidth <= 0 ||
    stageHeight <= 0 ||
    svgWidth <= 0 ||
    svgHeight <= 0
  ) {
    return INITIAL_TRAVEL_MAP_VIEW;
  }

  const baseScale = Math.min(stageWidth / svgWidth, stageHeight / svgHeight);
  const dx = (targetPx - svgWidth / 2) * baseScale;
  const dy = (targetPy - svgHeight / 2) * baseScale;

  return clampTravelMapView(
    {
      zoom,
      pan: {
        x: Number((-dx * zoom).toFixed(2)),
        y: Number((-dy * zoom).toFixed(2)),
      },
    },
    { width: stageWidth, height: stageHeight }
  );
}

/** 根据国家投影尺寸推荐搜索定位时的聚焦缩放倍率 */
export function recommendFocusZoomForCountry(country: WorldCountryGeoItem): number {
  if (country.isPointMarker || country.isMicroState || (country.pixelArea ?? 0) < 1.5) {
    return 5.5;
  }
  const pixelArea = country.pixelArea ?? 0;
  if (pixelArea < 20) return 4.2;
  if (pixelArea < 160) return 3.2;
  if (pixelArea < 900) return 2.4;
  return 1.8;
}

/** 根据中国城市面积推荐搜索定位时的聚焦缩放倍率 */
export function recommendFocusZoomForCity(city: ChinaCityGeoItem): number {
  if (city.areaKm2 < 8_000) return 4.4;
  if (city.areaKm2 < 35_000) return 3.4;
  if (city.areaKm2 < 120_000) return 2.6;
  return 2.1;
}

export interface CountrySearchHit {
  kind: 'country';
  key: string;
  country: WorldCountryGeoItem;
  matchedBy: string | null;
  score: number;
}

export interface CitySearchHit {
  kind: 'city';
  key: string;
  city: ChinaCityGeoItem;
  matchedBy: string | null;
  score: number;
}

export type TravelSearchHit = CountrySearchHit | CitySearchHit;

export interface TravelSearchResultGroup {
  countries: CountrySearchHit[];
  cities: CitySearchHit[];
  totalCountries: number;
  totalCities: number;
  /** 按相关性与当前视图决定的分组展示顺序 */
  groupOrder: Array<'country' | 'city'>;
  /** 扁平有序结果（用于键盘上下导航与 Enter 直达） */
  orderedItems: TravelSearchHit[];
}

export interface SearchTravelLocationsParams {
  query: string;
  activeMode: TravelMapScopeMode;
  countries: readonly WorldCountryGeoItem[];
  cities: readonly ChinaCityGeoItem[];
  worldCheckinMap?: ReadonlyMap<string, WorldCountryCheckin>;
  countryLimit?: number;
  cityLimit?: number;
}

function stripChinaAdminSuffix(name: string): string {
  return name.replace(/(特别行政区|自治州|自治区|地区|林区|省|市|盟)$/, '');
}

/**
 * 跨视图统一检索全球国家/地区与中国城市：
 * - 国家支持中文简称、中文全称、英文名、ISO-2/ISO-3、大洲名以及已记录的海外到访城市；
 * - 城市支持中文名/简称、所属省份、拼音/英文名、6 位行政区划码。
 */
export function searchTravelLocations({
  query,
  activeMode,
  countries,
  cities,
  worldCheckinMap,
  countryLimit = 8,
  cityLimit = 8,
}: SearchTravelLocationsParams): TravelSearchResultGroup {
  const q = query.trim().toLowerCase();
  if (!q) {
    return {
      countries: [],
      cities: [],
      totalCountries: 0,
      totalCities: 0,
      groupOrder: activeMode === 'world' ? ['country', 'city'] : ['city', 'country'],
      orderedItems: [],
    };
  }

  const matchedCountries: CountrySearchHit[] = [];
  for (const country of countries) {
    const nameZh = country.nameZh.toLowerCase();
    const fullNameZh = country.fullNameZh.toLowerCase();
    const nameEn = country.nameEn.toLowerCase();
    const iso2 = country.isoCode.toLowerCase();
    const iso3 = (country.isoCode3 ?? '').toLowerCase();
    const continent = country.continent.toLowerCase();
    const visitedCitiesRaw = worldCheckinMap?.get(country.isoCode)?.visitedCities ?? '';
    const visitedCities = visitedCitiesRaw.toLowerCase();

    let score = 0;
    let matchedBy: string | null = null;

    if (nameZh === q || iso2 === q || (iso3 && iso3 === q) || nameEn === q) {
      score = 1000;
    } else if (fullNameZh === q) {
      score = 960;
    } else if (nameZh.startsWith(q)) {
      score = 840;
    } else if (nameEn.startsWith(q) || (iso3 && iso3.startsWith(q))) {
      score = 780;
    } else if (nameZh.includes(q)) {
      score = 680;
    } else if (fullNameZh.includes(q)) {
      score = 590;
    } else if (nameEn.includes(q)) {
      score = 540;
    } else if (visitedCities && visitedCities.includes(q)) {
      score = 480;
      matchedBy = `已访城市 · ${visitedCitiesRaw}`;
    } else if (continent.includes(q)) {
      score = 340;
      matchedBy = `大洲 · ${country.continent}`;
    }

    if (score > 0) {
      matchedCountries.push({
        kind: 'country',
        key: `country:${country.isoCode}`,
        country,
        matchedBy,
        score: score + (activeMode === 'world' ? 15 : 0),
      });
    }
  }

  matchedCountries.sort(
    (a, b) => b.score - a.score || a.country.nameZh.localeCompare(b.country.nameZh, 'zh-CN')
  );

  const matchedCities: CitySearchHit[] = [];
  for (const city of cities) {
    const cityName = city.cityName.toLowerCase();
    const shortCityName = stripChinaAdminSuffix(city.cityName).toLowerCase();
    const provinceName = city.provinceName.toLowerCase();
    const shortProvinceName = stripChinaAdminSuffix(city.provinceName).toLowerCase();
    const cityEn = city.cityNameEn.toLowerCase();
    const adcode = city.adcode.toLowerCase();

    let score = 0;
    let matchedBy: string | null = null;

    if (cityName === q || shortCityName === q || adcode === q || cityEn === q) {
      score = 1000;
    } else if (cityName.startsWith(q) || shortCityName.startsWith(q)) {
      score = 840;
    } else if (cityEn.startsWith(q)) {
      score = 760;
    } else if (cityName.includes(q)) {
      score = 670;
    } else if (cityEn.includes(q)) {
      score = 530;
    } else if (provinceName === q || shortProvinceName === q) {
      score = 450;
      matchedBy = `所属省区 · ${city.provinceName}`;
    } else if (provinceName.includes(q)) {
      score = 370;
      matchedBy = `所属省区 · ${city.provinceName}`;
    } else if (adcode.startsWith(q)) {
      score = 350;
      matchedBy = `区划码 · ${city.adcode}`;
    }

    if (score > 0) {
      matchedCities.push({
        kind: 'city',
        key: `city:${city.adcode}`,
        city,
        matchedBy,
        score: score + (activeMode === 'china' ? 15 : 0),
      });
    }
  }

  matchedCities.sort(
    (a, b) => b.score - a.score || a.city.adcode.localeCompare(b.city.adcode)
  );

  const topCountries = matchedCountries.slice(0, countryLimit);
  const topCities = matchedCities.slice(0, cityLimit);

  const topCountryScore = topCountries[0]?.score ?? -1;
  const topCityScore = topCities[0]?.score ?? -1;

  let groupOrder: Array<'country' | 'city'>;
  if (topCountryScore > topCityScore + 60) {
    groupOrder = ['country', 'city'];
  } else if (topCityScore > topCountryScore + 60) {
    groupOrder = ['city', 'country'];
  } else {
    groupOrder = activeMode === 'world' ? ['country', 'city'] : ['city', 'country'];
  }

  const orderedItems: TravelSearchHit[] = [];
  for (const kind of groupOrder) {
    if (kind === 'country') orderedItems.push(...topCountries);
    else orderedItems.push(...topCities);
  }

  return {
    countries: topCountries,
    cities: topCities,
    totalCountries: matchedCountries.length,
    totalCities: matchedCities.length,
    groupOrder,
    orderedItems,
  };
}
