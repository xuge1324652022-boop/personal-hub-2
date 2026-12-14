/** 组织中国与全球足迹的共享记录、地图交互和打卡入口。 */

import { AppleModal } from '@/design-system/AppleModal';
import { getLocalIsoDate } from '@/shared/dateTime';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronRight,
  Compass,
  Crosshair,
  Download,
  Globe2,
  Map as MapIcon,
  MapPin,
  Minus,
  Mouse,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  ChinaCityCheckin,
  UpsertChinaCityCheckinInput,
  UpsertWorldCountryCheckinInput,
  VisaRecord,
  WorldCountryCheckin,
} from '@personal-hub/contracts';
import { AppleBentoCard, AppleSlidingSegmented, type SegmentedOption } from '@/design-system';
import {
  buildWorldFootprintMarks,
  computeChinaFootprintStats,
  computeWorldFootprintStats,
} from '../travelAnalytics';
import {
  CHINA_SVG_HEIGHT,
  CHINA_SVG_WIDTH,
  loadChinaGeoBundle,
  loadWorldGeoBundle,
  WORLD_SVG_HEIGHT,
  WORLD_SVG_WIDTH,
  type ChinaCityGeoItem,
  type ChinaGeoBundle,
  type WorldCountryGeoItem,
  type WorldGeoBundle,
} from '../travelGeoData';
import {
  clampTravelMapView,
  computeCenteredMapView,
  INITIAL_TRAVEL_MAP_VIEW,
  recommendFocusZoomForCity,
  recommendFocusZoomForCountry,
  resolveWheelZoomDecision,
  searchTravelLocations,
  zoomTravelMapView,
  type TravelMapScopeMode,
  type TravelSearchHit,
} from '../travelSearch';
import { SUGGESTED_CHINA_FOOTPRINT_TEMPLATE } from '../travelRepository';
import {
  CityCheckinEditorModal,
  TravelQuickPickerModal,
  WorldCheckinEditorModal,
} from './TravelCheckinDrawerModal';

type MapScopeMode = TravelMapScopeMode;

const MAP_SCOPE_OPTIONS: SegmentedOption<MapScopeMode>[] = [
  { value: 'china', label: '中国全国', icon: MapIcon, testId: 'travel-map-mode-china' },
  { value: 'world', label: '全球足迹', icon: Globe2, testId: 'travel-map-mode-world' },
];

type FocusedMapTarget =
  | { kind: 'country'; country: WorldCountryGeoItem }
  | { kind: 'city'; city: ChinaCityGeoItem };

const QUICK_SEARCH_PRESETS: ReadonlyArray<{ label: string; query: string }> = [
  { label: '新加坡', query: '新加坡' },
  { label: '马尔代夫', query: '马尔代夫' },
  { label: '日本', query: '日本' },
  { label: '中国香港', query: '香港' },
  { label: '深圳市', query: '深圳' },
  { label: '北京市', query: '北京' },
];

interface HoverTipState {
  title: string;
  subtitle: string;
  badge: string;
  x: number;
  y: number;
}

interface ProfileTravelMapSectionProps {
  chinaCheckins: ChinaCityCheckin[];
  worldCheckins: WorldCountryCheckin[];
  visas: VisaRecord[];
  onUpsertChina: (input: UpsertChinaCityCheckinInput) => Promise<void>;
  onBatchImportChina: (
    items: UpsertChinaCityCheckinInput[],
    alsoLightChinaWorld: boolean
  ) => Promise<void>;
  onDeleteChina: (adcode: string) => Promise<void>;
  onUpsertWorld: (input: UpsertWorldCountryCheckinInput) => Promise<void>;
  onDeleteWorld: (isoCode: string) => Promise<void>;
}

/**
 * 个人主页 · 深海夜光旅行打卡点亮地图（中国 34 省 372 地级市多边形 + 全球国家/港澳标点/南极洲 + 签证图层联动）
 */
export const ProfileTravelMapSection: React.FC<ProfileTravelMapSectionProps> = ({
  chinaCheckins,
  worldCheckins,
  visas,
  onUpsertChina,
  onBatchImportChina,
  onDeleteChina,
  onUpsertWorld,
  onDeleteWorld,
}) => {
  const [mapMode, setMapMode] = useState<MapScopeMode>('china');
  const [showVisaOverlay, setShowVisaOverlay] = useState(true);
  const [chinaGeo, setChinaGeo] = useState<ChinaGeoBundle | null>(null);
  const [worldGeo, setWorldGeo] = useState<WorldGeoBundle | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);

  const [{ zoom, pan }, setMapView] = useState(INITIAL_TRAVEL_MAP_VIEW);
  const [smoothMapTransition, setSmoothMapTransition] = useState(false);
  const [wheelZoomArmed, setWheelZoomArmed] = useState(false);
  const [wheelHintVisible, setWheelHintVisible] = useState(false);
  const lastZoomAtRef = useRef<number>(0);
  const wheelHintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragState = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  }>({ active: false, moved: false, startX: 0, startY: 0, originX: 0, originY: 0 });

  const stageRef = useRef<HTMLDivElement>(null);
  const searchContainerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [hoverTip, setHoverTip] = useState<HoverTipState | null>(null);
  const [editingCity, setEditingCity] = useState<ChinaCityGeoItem | null>(null);
  const [editingCountry, setEditingCountry] = useState<WorldCountryGeoItem | null>(null);
  const [focusedTarget, setFocusedTarget] = useState<FocusedMapTarget | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeSearchIndex, setActiveSearchIndex] = useState(0);
  const [quickBusyKey, setQuickBusyKey] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [selectedTemplateCodes, setSelectedTemplateCodes] = useState<Set<string>>(
    () => new Set(SUGGESTED_CHINA_FOOTPRINT_TEMPLATE.map((c) => c.adcode))
  );
  const [importingTemplate, setImportingTemplate] = useState(false);

  const showTemporaryWheelHint = useCallback(() => {
    setWheelHintVisible(true);
    if (wheelHintTimerRef.current) {
      clearTimeout(wheelHintTimerRef.current);
    }
    wheelHintTimerRef.current = setTimeout(() => {
      setWheelHintVisible(false);
      wheelHintTimerRef.current = null;
    }, 1800);
  }, []);

  useEffect(() => {
    return () => {
      if (wheelHintTimerRef.current) {
        clearTimeout(wheelHintTimerRef.current);
      }
    };
  }, []);

  const handleChangeMapMode = useCallback((nextMode: MapScopeMode) => {
    setMapMode(nextMode);
    setSmoothMapTransition(false);
    setMapView(INITIAL_TRAVEL_MAP_VIEW);
    setWheelZoomArmed(false);
    setWheelHintVisible(false);
    setHoverTip(null);
    setGeoError(null);
    setFocusedTarget(null);
  }, []);

  // 搜索框聚焦/输入时后台预加载另一份离线地图数据，支持随时跨视图搜国家与城市
  const preloadAllGeoBundles = useCallback(() => {
    if (!chinaGeo) {
      void loadChinaGeoBundle()
        .then((bundle) => setChinaGeo((prev) => prev ?? bundle))
        .catch(() => {});
    }
    if (!worldGeo) {
      void loadWorldGeoBundle()
        .then((bundle) => setWorldGeo((prev) => prev ?? bundle))
        .catch(() => {});
    }
  }, [chinaGeo, worldGeo]);

  // 点击搜索区域外部自动收起下拉浮层
  useEffect(() => {
    if (!searchOpen) return;
    const handleOutsidePointerDown = (event: PointerEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(event.target as Node)
      ) {
        setSearchOpen(false);
      }
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown);
    return () => document.removeEventListener('pointerdown', handleOutsidePointerDown);
  }, [searchOpen]);

  // 按需懒加载离线矢量地图
  useEffect(() => {
    let cancelled = false;
    if (mapMode === 'china' && !chinaGeo) {
      loadChinaGeoBundle()
        .then((bundle) => {
          if (!cancelled) {
            setGeoError(null);
            setChinaGeo(bundle);
          }
        })
        .catch((err) => {
          if (!cancelled) setGeoError(err instanceof Error ? err.message : '中国矢量地图加载失败');
        });
    } else if (mapMode === 'world' && !worldGeo) {
      loadWorldGeoBundle()
        .then((bundle) => {
          if (!cancelled) {
            setGeoError(null);
            setWorldGeo(bundle);
          }
        })
        .catch((err) => {
          if (!cancelled) setGeoError(err instanceof Error ? err.message : '全球矢量地图加载失败');
        });
    }
    return () => {
      cancelled = true;
    };
  }, [mapMode, chinaGeo, worldGeo]);

  const visitedChinaCities = useMemo(
    () => chinaCheckins.filter((checkin) => checkin.status === 'visited'),
    [chinaCheckins]
  );
  const hasChinaCityVisits = visitedChinaCities.length > 0;

  useEffect(() => {
    if (mapMode !== 'world' || !hasChinaCityVisits || chinaGeo) return;
    let cancelled = false;
    void loadChinaGeoBundle().then((bundle) => {
      if (!cancelled) setChinaGeo(bundle);
    }).catch(() => {
      // Country totals can still use the checkins while city geometry is unavailable.
    });
    return () => { cancelled = true; };
  }, [mapMode, hasChinaCityVisits, chinaGeo]);

  // 激活滚轮缩放后，点击画布外部或按 Esc 立即交还页面滚轮滚动权
  useEffect(() => {
    if (!wheelZoomArmed) return;
    const handleOutsidePointerDown = (event: PointerEvent) => {
      if (stageRef.current && !stageRef.current.contains(event.target as Node)) {
        setWheelZoomArmed(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setWheelZoomArmed(false);
      }
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [wheelZoomArmed]);

  const anyModalOpen = Boolean(editingCity || editingCountry || pickerOpen || templateModalOpen);
  const mapReady = Boolean(mapMode === 'china' ? chinaGeo : worldGeo);
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !mapReady) return;

    const handleWheel = (event: WheelEvent) => {
      const decision = resolveWheelZoomDecision({
        deltaY: event.deltaY,
        ctrlKey: event.ctrlKey,
        wheelZoomArmed,
        currentZoom: zoom,
        nowMs: Date.now(),
        lastZoomAtMs: lastZoomAtRef.current,
        modalOpen: anyModalOpen,
      });

      if (decision.action === 'ignore') return;
      if (decision.action === 'scroll_page') {
        if (decision.showHint) showTemporaryWheelHint();
        return;
      }
      if (decision.action === 'release_and_scroll') {
        setWheelZoomArmed(false);
        return;
      }
      if (!event.cancelable) return;
      event.preventDefault();

      if (decision.action === 'absorb') return;

      if (decision.activateWheelZoom) {
        setWheelZoomArmed(true);
      }
      setWheelHintVisible(false);

      const rect = stage.getBoundingClientRect();
      // W3C WheelEvent.deltaMode: 0=PIXEL, 1=LINE, 2=PAGE
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
      const delta = Math.max(-180, Math.min(180, event.deltaY * unit));
      const anchor = {
        x: event.clientX - rect.left - rect.width / 2,
        y: event.clientY - rect.top - rect.height / 2,
      };
      const sensitivity = event.ctrlKey ? 0.0028 : 0.0022;
      lastZoomAtRef.current = Date.now();
      setSmoothMapTransition(false);
      setMapView((view) =>
        zoomTravelMapView(view, Math.exp(-delta * sensitivity), anchor, {
          width: rect.width,
          height: rect.height,
        })
      );
    };

    // React 默认以 passive 方式委托 wheel；仅在需要地图缩放时按需阻止默认页面滚动。
    stage.addEventListener('wheel', handleWheel, { passive: false });
    return () => stage.removeEventListener('wheel', handleWheel);
  }, [mapReady, wheelZoomArmed, zoom, anyModalOpen, showTemporaryWheelHint]);

  const chinaCheckinMap = useMemo(() => {
    const m = new Map<string, ChinaCityCheckin>();
    for (const c of chinaCheckins) m.set(c.adcode, c);
    return m;
  }, [chinaCheckins]);

  const worldCheckinMap = useMemo(() => {
    const m = new Map<string, WorldCountryCheckin>();
    for (const w of worldCheckins) m.set(w.isoCode.toUpperCase(), w);
    return m;
  }, [worldCheckins]);

  // 全球地图复用国内打卡生成足迹标记，两个视图切换时无需另存一份城市记录。
  const worldFootprintMarks = useMemo(
    () => buildWorldFootprintMarks(worldCheckins, hasChinaCityVisits),
    [worldCheckins, hasChinaCityVisits]
  );

  const worldCityMarkers = useMemo(() => {
    if (mapMode !== 'world' || !chinaGeo || !worldGeo) return [];
    return visitedChinaCities.flatMap((checkin) => {
      const city = chinaGeo.cityByAdcode.get(checkin.adcode);
      if (!city) return [];
      const point = worldGeo.projectLocation(city.lng, city.lat);
      return point ? [{ city, checkin, point }] : [];
    });
  }, [mapMode, chinaGeo, worldGeo, visitedChinaCities]);

  const chinaStats = useMemo(() => {
    if (!chinaGeo) {
      const visited = chinaCheckins.filter((c) => c.status === 'visited');
      const provs = new Set(visited.map((c) => c.provinceCode));
      return {
        litProvincesCount: provs.size,
        litCitiesCount: visited.length,
        wishlistCount: chinaCheckins.filter((c) => c.status === 'wishlist').length,
        unlockedAreaKm2: 0,
        unlockedAreaPercent: 0,
        southernmost: null,
        northernmost: null,
        easternmost: null,
        westernmost: null,
      };
    }
    return computeChinaFootprintStats(chinaCheckins, chinaGeo.cityByAdcode, chinaGeo.totalAreaKm2);
  }, [chinaCheckins, chinaGeo]);

  const worldStats = useMemo(
    () => computeWorldFootprintStats(
      [...worldFootprintMarks.values()],
      visas,
      worldGeo?.countryByIso ?? new Map(),
      worldGeo?.totalAreaKm2 ?? 0
    ),
    [worldFootprintMarks, visas, worldGeo]
  );

  // 避免稠密城市标签重叠的智能筛选（保留已点亮城市中彼此间距足够的标签，缩放放大后自动浮现全部标签）
  const visibleChinaLabels = useMemo(() => {
    if (!chinaGeo) return [];
    const litCities = chinaGeo.cities.filter(
      (c) => chinaCheckinMap.get(c.adcode)?.status === 'visited'
    );
    const minDist = Math.max(18, 44 / Math.sqrt(zoom));
    const placed: ChinaCityGeoItem[] = [];
    for (const city of litCities) {
      const collides = placed.some(
        (p) => Math.hypot(p.px - city.px, p.py - city.py) < minDist
      );
      if (!collides) placed.push(city);
    }
    return placed;
  }, [chinaGeo, chinaCheckinMap, zoom]);

  const visibleWorldLabels = useMemo(() => {
    if (!worldGeo) return [];
    const litCountries = worldGeo.countries.filter(
      (c) => worldFootprintMarks.get(c.isoCode)?.status === 'visited'
    );
    const minDist = Math.max(20, 46 / Math.sqrt(zoom));
    const placed: WorldCountryGeoItem[] = [];
    for (const country of litCountries) {
      const collides = placed.some(
        (p) => Math.hypot(p.px - country.px, p.py - country.py) < minDist
      );
      if (!collides) placed.push(country);
    }
    return placed;
  }, [worldGeo, worldFootprintMarks, zoom]);

  // 全球地图交互标点层：常驻重点袖珍国/地区（港澳、新加坡、马尔代夫等），并在放大或点亮/持签/搜索聚焦时显现其余微缩国家
  const visibleWorldPointMarkers = useMemo(() => {
    if (!worldGeo) return [];
    return worldGeo.countries.filter((country) => {
      if (country.isPointMarker || country.pointMarkerMode === 'always') {
        return true;
      }
      if (country.pointMarkerMode !== 'zoom_or_active') {
        return false;
      }
      const checkin = worldFootprintMarks.get(country.isoCode);
      const isFocused =
        focusedTarget?.kind === 'country' && focusedTarget.country.isoCode === country.isoCode;
      const hasVisa = showVisaOverlay && worldStats.activeVisaIsoCodes.has(country.isoCode);
      return zoom >= 2.2 || Boolean(checkin) || hasVisa || isFocused;
    });
  }, [
    worldGeo,
    worldFootprintMarks,
    focusedTarget,
    showVisaOverlay,
    worldStats.activeVisaIsoCodes,
    zoom,
  ]);

  const activePointMarkerIsoSet = useMemo(
    () => new Set(visibleWorldPointMarkers.map((item) => item.isoCode)),
    [visibleWorldPointMarkers]
  );

  // 跨视图实时检索全球国家与地区 + 中国城市
  const searchResults = useMemo(
    () =>
      searchTravelLocations({
        query: searchQuery,
        activeMode: mapMode,
        countries: worldGeo?.countries ?? [],
        cities: chinaGeo?.cities ?? [],
        worldCheckinMap,
      }),
    [searchQuery, mapMode, worldGeo, chinaGeo, worldCheckinMap]
  );

  const clampedSearchIndex =
    searchResults.orderedItems.length > 0
      ? Math.min(activeSearchIndex, searchResults.orderedItems.length - 1)
      : 0;

  const focusMapOnTarget = useCallback((target: FocusedMapTarget) => {
    const targetMode: MapScopeMode = target.kind === 'country' ? 'world' : 'china';
    const rect = stageRef.current?.getBoundingClientRect();
    const svgWidth = target.kind === 'country' ? WORLD_SVG_WIDTH : CHINA_SVG_WIDTH;
    const svgHeight = target.kind === 'country' ? WORLD_SVG_HEIGHT : CHINA_SVG_HEIGHT;
    const targetPx = target.kind === 'country' ? target.country.px : target.city.px;
    const targetPy = target.kind === 'country' ? target.country.py : target.city.py;
    const targetZoom =
      target.kind === 'country'
        ? recommendFocusZoomForCountry(target.country)
        : recommendFocusZoomForCity(target.city);

    const nextView = computeCenteredMapView({
      targetPx,
      targetPy,
      svgWidth,
      svgHeight,
      stageWidth: rect && rect.width > 0 ? rect.width : svgWidth,
      stageHeight: rect && rect.height > 0 ? rect.height : svgHeight,
      targetZoom,
    });

    setGeoError(null);
    setHoverTip(null);
    setSearchOpen(false);
    setMapMode(targetMode);
    setFocusedTarget(target);
    setWheelZoomArmed(true);
    setWheelHintVisible(false);
    lastZoomAtRef.current = Date.now();
    setSmoothMapTransition(true);
    setMapView(nextView);
  }, []);

  const handleSelectSearchHit = useCallback(
    (hit: TravelSearchHit) => {
      if (hit.kind === 'country') {
        focusMapOnTarget({ kind: 'country', country: hit.country });
      } else {
        focusMapOnTarget({ kind: 'city', city: hit.city });
      }
    },
    [focusMapOnTarget]
  );

  const handlePointerDown: React.PointerEventHandler<HTMLDivElement> = (e) => {
    if (e.button !== 0) return;
    setSmoothMapTransition(false);
    dragState.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      originX: pan.x,
      originY: pan.y,
    };
  };

  const handlePointerMove: React.PointerEventHandler<HTMLDivElement> = (e) => {
    if (!dragState.current.active) return;
    const dx = e.clientX - dragState.current.startX;
    const dy = e.clientY - dragState.current.startY;
    if (Math.hypot(dx, dy) > 5) {
      dragState.current.moved = true;
    }
    if (dragState.current.moved) {
      setWheelZoomArmed(true);
      setWheelHintVisible(false);
      const rect = stageRef.current?.getBoundingClientRect();
      const stageBounds =
        rect && rect.width > 0 && rect.height > 0
          ? { width: rect.width, height: rect.height }
          : undefined;
      const nextPan = { x: dragState.current.originX + dx, y: dragState.current.originY + dy };
      setMapView((view) => clampTravelMapView({ zoom: view.zoom, pan: nextPan }, stageBounds));
    }
  };

  const handlePointerUp = () => {
    dragState.current.active = false;
  };

  const handleStageDoubleClick: React.MouseEventHandler<HTMLDivElement> = (e) => {
    if (anyModalOpen || !mapReady) return;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;

    const anchor = {
      x: e.clientX - rect.left - rect.width / 2,
      y: e.clientY - rect.top - rect.height / 2,
    };
    setWheelZoomArmed(true);
    setWheelHintVisible(false);
    lastZoomAtRef.current = Date.now();
    setSmoothMapTransition(true);
    setMapView((view) =>
      view.zoom >= 6
        ? INITIAL_TRAVEL_MAP_VIEW
        : zoomTravelMapView(view, 2, anchor, { width: rect.width, height: rect.height })
    );
  };

  const updateTooltipPos = (
    e: React.MouseEvent,
    title: string,
    subtitle: string,
    badge: string
  ) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    setHoverTip({
      title,
      subtitle,
      badge,
      x: Math.min(rect.width - 170, Math.max(12, e.clientX - rect.left + 14)),
      y: Math.min(rect.height - 76, Math.max(12, e.clientY - rect.top - 12)),
    });
  };

  const handleQuickToggleChinaCity = async (city: ChinaCityGeoItem) => {
    const existing = chinaCheckinMap.get(city.adcode);
    if (existing?.status === 'visited') {
      await onDeleteChina(city.adcode);
    } else {
      await onUpsertChina({
        adcode: city.adcode,
        cityName: city.cityName,
        provinceCode: city.provinceCode,
        provinceName: city.provinceName,
        status: 'visited',
        visitCount: existing?.visitCount ?? 1,
        firstVisitedOn: existing?.firstVisitedOn ?? getLocalIsoDate(),
        lastVisitedOn: getLocalIsoDate(),
        notes: existing?.notes ?? null,
      });
    }
  };

  const handleQuickToggleWorldCountry = async (country: WorldCountryGeoItem) => {
    if (country.isoCode === 'CN' && hasChinaCityVisits) {
      setPickerOpen(false);
      handleChangeMapMode('china');
      return;
    }
    const existing = worldCheckinMap.get(country.isoCode);
    if (existing?.status === 'visited') {
      await onDeleteWorld(country.isoCode);
    } else {
      await onUpsertWorld({
        isoCode: country.isoCode,
        nameZh: country.nameZh,
        nameEn: country.nameEn,
        continent: country.continent,
        status: 'visited',
        visitCount: existing?.visitCount ?? 1,
        visitedCities: existing?.visitedCities ?? null,
        firstVisitedOn: existing?.firstVisitedOn ?? getLocalIsoDate(),
        lastVisitedOn: getLocalIsoDate(),
        notes: existing?.notes ?? null,
      });
    }
  };

  const handleQuickToggleSearchHit = async (hit: TravelSearchHit) => {
    setQuickBusyKey(hit.key);
    try {
      if (hit.kind === 'country') {
        await handleQuickToggleWorldCountry(hit.country);
      } else {
        await handleQuickToggleChinaCity(hit.city);
      }
    } finally {
      setQuickBusyKey(null);
    }
  };

  const isLoadingGeo =
    (mapMode === 'china' && !chinaGeo && !geoError) ||
    (mapMode === 'world' && !worldGeo && !geoError);

  return (
    <section
      data-gsap-item
      data-testid="profile-travel-map-section"
      aria-labelledby="profile-travel-map-heading"
      className="mt-6"
    >
      <AppleBentoCard padding="none" className="overflow-hidden border-[#1f3246] bg-[#0b121b]">
        {/* 深海夜光顶部控制栏 */}
        <div className="px-5 py-4 border-b border-white/[0.08] bg-gradient-to-r from-[#0e1723] via-[#111d2c] to-[#0e1723] flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#38d9f5]" />
              <h2
                id="profile-travel-map-heading"
                className="text-[16px] font-semibold tracking-tight text-slate-100"
              >
                旅行打卡点亮地图
              </h2>
              <span className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-sky-500/15 text-sky-300 border border-sky-400/25">
                {mapMode === 'china' ? '中国全国 · 34 省 372 城' : '全球足迹 · 签证联动'}
              </span>
            </div>
            <p className="text-[11.5px] text-slate-400">
              点击{mapMode === 'china' ? '城市' : '国家或地区'}打卡 · 点空白处或按 Ctrl 开启滚轮缩放（移出即滑页面）· 双击放大
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* 跨视图搜索国家与城市 */}
            <div ref={searchContainerRef} className="relative w-full sm:w-[260px] lg:w-[290px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                data-testid="travel-map-search-input"
                value={searchQuery}
                onFocus={() => {
                  preloadAllGeoBundles();
                  setSearchOpen(true);
                }}
                onChange={(e) => {
                  preloadAllGeoBundles();
                  setSearchQuery(e.target.value);
                  setActiveSearchIndex(0);
                  setSearchOpen(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setSearchOpen(false);
                    searchInputRef.current?.blur();
                    return;
                  }
                  if (!searchOpen || searchResults.orderedItems.length === 0) return;
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setActiveSearchIndex((prev) => (prev + 1) % searchResults.orderedItems.length);
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setActiveSearchIndex(
                      (prev) =>
                        (prev - 1 + searchResults.orderedItems.length) %
                        searchResults.orderedItems.length
                    );
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    const hit = searchResults.orderedItems[clampedSearchIndex];
                    if (hit) handleSelectSearchHit(hit);
                  }
                }}
                placeholder="搜索国家或城市（如 新加坡、深圳）…"
                style={{ paddingLeft: '2.1rem' }}
                className="w-full h-8 pr-7 rounded-[10px] bg-white/[0.06] border border-white/12 text-xs text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-sky-400/50 focus:bg-white/[0.09] transition"
                aria-label="搜索国家与城市"
                aria-expanded={searchOpen}
                aria-controls="travel-map-search-listbox"
              />
              {searchQuery && (
                <button
                  type="button"
                  data-testid="travel-map-search-clear"
                  onClick={() => {
                    setSearchQuery('');
                    setActiveSearchIndex(0);
                    setFocusedTarget(null);
                    searchInputRef.current?.focus();
                  }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded-full text-slate-400 hover:text-slate-100 transition"
                  aria-label="清空搜索"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}

              {/* 搜索下拉结果面板 */}
              {searchOpen && (
                <div
                  id="travel-map-search-listbox"
                  data-testid="travel-map-search-results"
                  className="absolute right-0 sm:left-0 mt-2 w-full sm:w-[360px] z-40 rounded-[16px] bg-[#0d1928]/96 border border-sky-400/25 shadow-[0_22px_50px_rgba(2,8,20,0.72)] backdrop-blur-xl overflow-hidden"
                >
                  {!searchQuery.trim() ? (
                    <div className="p-3 space-y-2">
                      <div className="flex items-center justify-between text-[11px] text-slate-400">
                        <span>热门地点快搜（支持中文、英文、拼音与 ISO 码）</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {QUICK_SEARCH_PRESETS.map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => {
                              preloadAllGeoBundles();
                              setSearchQuery(preset.query);
                              setActiveSearchIndex(0);
                              searchInputRef.current?.focus();
                            }}
                            className="px-2.5 py-1 rounded-full bg-white/[0.06] hover:bg-sky-500/20 border border-white/10 hover:border-sky-400/35 text-[11px] text-slate-200 transition"
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (!chinaGeo || !worldGeo) && searchResults.orderedItems.length === 0 ? (
                    <div className="px-4 py-6 text-center text-xs text-slate-400">
                      正在加载离线地理索引…
                    </div>
                  ) : searchResults.orderedItems.length === 0 ? (
                    <div className="px-4 py-6 text-center space-y-1">
                      <p className="text-xs text-slate-300">未找到匹配「{searchQuery}」的国家或城市</p>
                      <p className="text-[11px] text-slate-500">
                        试试中文名、英文名（如 Singapore）、拼音或 ISO 编码（如 SG）
                      </p>
                    </div>
                  ) : (
                    <div className="max-h-[360px] overflow-y-auto divide-y divide-white/[0.06]">
                      {searchResults.groupOrder.map((groupKind) => {
                        const groupItems =
                          groupKind === 'country' ? searchResults.countries : searchResults.cities;
                        if (groupItems.length === 0) return null;
                        const totalCount =
                          groupKind === 'country'
                            ? searchResults.totalCountries
                            : searchResults.totalCities;
                        return (
                          <div key={groupKind} className="p-1.5 space-y-0.5">
                            <div className="px-2.5 py-1 flex items-center justify-between text-[10.5px] font-medium text-slate-400">
                              <span className="inline-flex items-center gap-1.5">
                                {groupKind === 'country' ? (
                                  <Globe2 className="w-3 h-3 text-sky-400" />
                                ) : (
                                  <MapPin className="w-3 h-3 text-teal-400" />
                                )}
                                {groupKind === 'country' ? '国家 / 地区' : '中国城市'}
                              </span>
                              <span className="font-mono tabular-nums text-slate-500">
                                {totalCount} 项匹配
                              </span>
                            </div>

                            {groupItems.map((hit) => {
                              const flatIdx = searchResults.orderedItems.findIndex(
                                (item) => item.key === hit.key
                              );
                              const isActive = flatIdx === clampedSearchIndex;

                              if (hit.kind === 'country') {
                                const c = hit.country;
                                const mark = worldFootprintMarks.get(c.isoCode);
                                const isLit = mark?.status === 'visited';
                                const isWish = mark?.status === 'wishlist';
                                const hasVisa = worldStats.activeVisaIsoCodes.has(c.isoCode);
                                const syncedCn = c.isoCode === 'CN' && hasChinaCityVisits;
                                return (
                                  <div
                                    key={hit.key}
                                    data-testid={`travel-search-result-country-${c.isoCode}`}
                                    onMouseEnter={() => setActiveSearchIndex(flatIdx)}
                                    className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-[11px] transition ${
                                      isActive ? 'bg-sky-500/18' : 'hover:bg-white/[0.06]'
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => handleSelectSearchHit(hit)}
                                      className="flex-1 min-w-0 text-left flex items-center gap-2"
                                    >
                                      <Crosshair className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                                      <div className="min-w-0">
                                        <div className="flex items-center gap-1.5">
                                          <span className="text-xs font-semibold text-slate-100 truncate">
                                            {c.nameZh}
                                          </span>
                                          <span className="text-[10px] font-mono text-slate-400 shrink-0">
                                            {c.isoCode}
                                          </span>
                                          {hasVisa && (
                                            <span className="text-[9.5px] px-1.5 py-0.2 rounded-full bg-amber-500/20 text-amber-300 shrink-0">
                                              {c.isoCode === 'HK' || c.isoCode === 'MO'
                                                ? '有效签注'
                                                : '有效签证'}
                                            </span>
                                          )}
                                        </div>
                                        <div className="text-[10.5px] text-slate-400 truncate">
                                          {hit.matchedBy ??
                                            `${c.continent} · ${
                                              c.nameEn !== c.isoCode ? c.nameEn : c.fullNameZh
                                            }`}
                                        </div>
                                      </div>
                                    </button>

                                    <button
                                      type="button"
                                      data-testid={`travel-search-toggle-country-${c.isoCode}`}
                                      disabled={quickBusyKey === hit.key}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void handleQuickToggleSearchHit(hit);
                                      }}
                                      className={`h-6 px-2 rounded-full text-[10.5px] font-medium border shrink-0 inline-flex items-center gap-1 transition ${
                                        isLit
                                          ? 'bg-sky-500/20 border-sky-400/45 text-sky-200 hover:bg-sky-500/30'
                                          : isWish
                                          ? 'bg-indigo-500/20 border-indigo-400/45 text-indigo-200 hover:bg-indigo-500/30'
                                          : 'bg-white/[0.05] border-white/12 text-slate-300 hover:border-sky-400/40 hover:text-white'
                                      }`}
                                    >
                                      {isLit && <Check className="w-3 h-3" />}
                                      <span>
                                        {syncedCn ? '查看城市' : isLit ? '已点亮' : '点亮'}
                                      </span>
                                    </button>
                                  </div>
                                );
                              }

                              const city = hit.city;
                              const checkin = chinaCheckinMap.get(city.adcode);
                              const isLit = checkin?.status === 'visited';
                              const isWish = checkin?.status === 'wishlist';
                              return (
                                <div
                                  key={hit.key}
                                  data-testid={`travel-search-result-city-${city.adcode}`}
                                  onMouseEnter={() => setActiveSearchIndex(flatIdx)}
                                  className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-[11px] transition ${
                                    isActive ? 'bg-sky-500/18' : 'hover:bg-white/[0.06]'
                                  }`}
                                >
                                  <button
                                    type="button"
                                    onClick={() => handleSelectSearchHit(hit)}
                                    className="flex-1 min-w-0 text-left flex items-center gap-2"
                                  >
                                    <Crosshair className="w-3.5 h-3.5 text-teal-400 shrink-0" />
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-1.5">
                                        <span className="text-xs font-semibold text-slate-100 truncate">
                                          {city.cityName}
                                        </span>
                                        <span className="text-[10px] text-slate-400 shrink-0">
                                          {city.provinceName}
                                        </span>
                                      </div>
                                      <div className="text-[10.5px] text-slate-400 truncate">
                                        {hit.matchedBy ?? `${city.cityNameEn} · ${city.adcode}`}
                                      </div>
                                    </div>
                                  </button>

                                  <button
                                    type="button"
                                    data-testid={`travel-search-toggle-city-${city.adcode}`}
                                    disabled={quickBusyKey === hit.key}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleQuickToggleSearchHit(hit);
                                    }}
                                    className={`h-6 px-2 rounded-full text-[10.5px] font-medium border shrink-0 inline-flex items-center gap-1 transition ${
                                      isLit
                                        ? 'bg-sky-500/20 border-sky-400/45 text-sky-200 hover:bg-sky-500/30'
                                        : isWish
                                        ? 'bg-indigo-500/20 border-indigo-400/45 text-indigo-200 hover:bg-indigo-500/30'
                                        : 'bg-white/[0.05] border-white/12 text-slate-300 hover:border-sky-400/40 hover:text-white'
                                    }`}
                                  >
                                    {isLit && <Check className="w-3 h-3" />}
                                    <span>{isLit ? '已点亮' : '点亮'}</span>
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })}
                      <div className="px-3 py-1.5 bg-white/[0.02] text-[10.5px] text-slate-500 flex items-center justify-between">
                        <span>点击条目在地图居中定位</span>
                        <span>↑↓ 选择 · Enter 定位</span>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            <AppleSlidingSegmented
              size="sm"
              ariaLabel="切换中国全国与全球足迹视图"
              value={mapMode}
              onChange={handleChangeMapMode}
              options={MAP_SCOPE_OPTIONS}
            />

            {mapMode === 'world' && (
              <button
                type="button"
                data-testid="travel-toggle-visa-layer-btn"
                onClick={() => setShowVisaOverlay((prev) => !prev)}
                className={`apple-pressable h-8 inline-flex items-center gap-1.5 px-3 rounded-[10px] text-xs font-medium border transition ${
                  showVisaOverlay
                    ? 'bg-amber-500/15 border-amber-400/40 text-amber-300'
                    : 'bg-white/[0.04] border-white/10 text-slate-400 hover:text-slate-200'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>签证图层</span>
              </button>
            )}
          </div>
        </div>

        {/* 核心夜光矢量地图画布 */}
        <div
          ref={stageRef}
          data-testid="travel-map-canvas"
          data-wheel-zoom-armed={wheelZoomArmed ? 'true' : 'false'}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onClick={() => {
            if (dragState.current.moved || anyModalOpen) return;
            setWheelZoomArmed(true);
            setWheelHintVisible(false);
          }}
          onDoubleClick={handleStageDoubleClick}
          onPointerLeave={() => {
            handlePointerUp();
            setHoverTip(null);
            setWheelZoomArmed(false);
          }}
          className={`relative w-full h-[460px] sm:h-[520px] select-none overflow-hidden cursor-grab active:cursor-grabbing transition-shadow duration-200 ${
            wheelZoomArmed ? 'ring-1 ring-inset ring-sky-400/45' : ''
          }`}
          style={{
            background:
              'radial-gradient(circle at 52% 46%, #142233 0%, #0d1622 52%, #080e16 100%)',
          }}
        >
          {/* 细腻经纬网背景纹理 */}
          <div
            className="pointer-events-none absolute inset-0 opacity-20"
            style={{
              backgroundImage:
                'linear-gradient(to right, rgba(148,163,184,0.12) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.12) 1px, transparent 1px)',
              backgroundSize: '48px 48px',
            }}
          />

          {/* 顶部居中滚轮缩放交互态提示胶囊 */}
          {wheelZoomArmed ? (
            <div
              data-testid="travel-wheel-zoom-badge"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              className="absolute left-1/2 top-4 -translate-x-1/2 z-20 hidden sm:inline-flex items-center gap-2 px-3 py-1 rounded-full bg-sky-500/16 border border-sky-400/35 backdrop-blur-md text-[11px] text-sky-200 shadow-lg"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-sky-300 shadow-[0_0_8px_#38d9f5]" />
              <span>滚轮缩放已开启 · 移出地图或缩回 1× 下滑即可滚动页面</span>
              <button
                type="button"
                onClick={() => setWheelZoomArmed(false)}
                className="ml-0.5 text-sky-300/80 hover:text-white transition"
                aria-label="退出滚轮缩放模式"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ) : (
            wheelHintVisible && (
              <div
                data-testid="travel-wheel-zoom-hint"
                className="pointer-events-none absolute left-1/2 top-4 -translate-x-1/2 z-20 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#0f1b2b]/88 border border-white/15 backdrop-blur-md text-[11px] text-slate-200 shadow-lg"
              >
                <Mouse className="w-3 h-3 text-sky-300" />
                <span>点击地图空白处或按 Ctrl 开启滚轮缩放</span>
              </div>
            )
          )}

          {/* 右侧悬浮缩放与滚轮控制胶囊 */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            className="absolute right-4 top-4 z-20 flex flex-col items-center gap-1 rounded-[14px] p-1.5 bg-[#121e2e]/88 border border-white/10 backdrop-blur-md shadow-lg"
          >
            <button
              type="button"
              data-testid="travel-map-zoom-in"
              onClick={() => {
                const rect = stageRef.current?.getBoundingClientRect();
                const bounds =
                  rect && rect.width > 0 && rect.height > 0
                    ? { width: rect.width, height: rect.height }
                    : undefined;
                setWheelZoomArmed(true);
                setWheelHintVisible(false);
                lastZoomAtRef.current = Date.now();
                setSmoothMapTransition(true);
                setMapView((view) => zoomTravelMapView(view, 1.4, { x: 0, y: 0 }, bounds));
              }}
              className="w-8 h-8 rounded-[9px] flex items-center justify-center text-slate-200 hover:bg-white/10 transition"
              title="放大地图"
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              type="button"
              data-testid="travel-map-zoom-level"
              onClick={() => {
                setSmoothMapTransition(true);
                setMapView(INITIAL_TRAVEL_MAP_VIEW);
                setFocusedTarget(null);
              }}
              className="w-8 py-0.5 rounded-[7px] text-[10px] font-mono tabular-nums text-sky-300/90 hover:bg-white/10 transition"
              title="当前缩放倍率（点击重置 1.0×）"
            >
              {zoom.toFixed(1)}×
            </button>
            <button
              type="button"
              data-testid="travel-map-zoom-out"
              onClick={() => {
                const rect = stageRef.current?.getBoundingClientRect();
                const bounds =
                  rect && rect.width > 0 && rect.height > 0
                    ? { width: rect.width, height: rect.height }
                    : undefined;
                lastZoomAtRef.current = Date.now();
                setSmoothMapTransition(true);
                setMapView((view) => zoomTravelMapView(view, 1 / 1.4, { x: 0, y: 0 }, bounds));
              }}
              className="w-8 h-8 rounded-[9px] flex items-center justify-center text-slate-200 hover:bg-white/10 transition"
              title="缩小地图"
            >
              <Minus className="w-4 h-4" />
            </button>
            <div className="w-5 h-px bg-white/10 my-0.5" />
            <button
              type="button"
              data-testid="travel-map-wheel-toggle"
              aria-pressed={wheelZoomArmed}
              onClick={() => {
                setWheelZoomArmed((prev) => !prev);
                setWheelHintVisible(false);
              }}
              className={`w-8 h-8 rounded-[9px] flex items-center justify-center border transition ${
                wheelZoomArmed
                  ? 'bg-sky-500/22 border-sky-400/45 text-sky-300 shadow-[0_0_12px_rgba(56,217,245,0.2)]'
                  : 'border-transparent text-slate-300 hover:bg-white/10 hover:text-white'
              }`}
              title={
                wheelZoomArmed
                  ? '滚轮缩放已开启（点击恢复页面滚动）'
                  : '点击开启滚轮缩放地图（无需按 Ctrl）'
              }
            >
              <Mouse className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              data-testid="travel-map-reset-view"
              onClick={() => {
                setSmoothMapTransition(true);
                setMapView(INITIAL_TRAVEL_MAP_VIEW);
                setFocusedTarget(null);
              }}
              className="w-8 h-8 rounded-[9px] flex items-center justify-center text-slate-200 hover:bg-white/10 transition"
              title="重置视角"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* 左上角图例 */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            className="absolute left-4 top-4 z-20 flex flex-wrap items-center gap-3 px-3 py-1.5 rounded-full bg-[#111c2b]/80 border border-white/10 backdrop-blur-md text-[11px] text-slate-300"
          >
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#38d9f5] shadow-[0_0_8px_#38d9f5]" />
              <span>已点亮</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-indigo-400/80" />
              <span>想去清单</span>
            </span>
            {mapMode === 'world' && showVisaOverlay && (
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-amber-400 shadow-[0_0_6px_#f59e0b]" />
                <span>有效签证</span>
              </span>
            )}
          </div>

          {/* 地图加载 / 错误态 */}
          {isLoadingGeo && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-300 text-xs">
              <Compass className="w-6 h-6 text-[#38d9f5] animate-spin" />
              <span>正在渲染高精度离线矢量地图…</span>
            </div>
          )}

          {geoError && (
            <div className="absolute inset-0 flex items-center justify-center text-rose-300 text-xs px-6 text-center">
              矢量地图加载异常：{geoError}
            </div>
          )}

          {/* SVG 矢量渲染层 */}
          {!isLoadingGeo && !geoError && (
            <div
              className={`w-full h-full flex items-center justify-center ${
                smoothMapTransition
                  ? 'transition-transform duration-300 ease-out'
                  : 'transition-none'
              }`}
              style={{
                transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                transformOrigin: 'center center',
              }}
            >
              {mapMode === 'china' && chinaGeo && (
                <svg
                  data-testid="travel-china-svg"
                  viewBox={`0 0 ${CHINA_SVG_WIDTH} ${CHINA_SVG_HEIGHT}`}
                  className="w-full h-full max-w-full max-h-full"
                  role="img"
                  aria-label="中国全国地级市旅行打卡点亮地图"
                >
                  <defs>
                    <linearGradient id="chinaLitFill" x1="0%" y1="0%" x2="100%" y2="100%">
                      <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.48" />
                      <stop offset="100%" stopColor="#0284c7" stopOpacity="0.34" />
                    </linearGradient>
                    <filter id="chinaCyanGlow" x="-25%" y="-25%" width="150%" height="150%">
                      <feGaussianBlur stdDeviation="2.8" result="blur" />
                      <feMerge>
                        <feMergeNode in="blur" />
                        <feMergeNode in="SourceGraphic" />
                      </feMerge>
                    </filter>
                  </defs>

                  {/* 1. 全国 372 地级市基础多边形层 */}
                  <g>
                    {chinaGeo.cities.map((city) => {
                      const checkin = chinaCheckinMap.get(city.adcode);
                      const isLit = checkin?.status === 'visited';
                      const isWish = checkin?.status === 'wishlist';
                      return (
                        <path
                          key={city.adcode}
                          data-testid={`china-city-${city.adcode}`}
                          data-lit={isLit ? 'true' : 'false'}
                          d={city.pathD}
                          fill={
                            isLit
                              ? 'url(#chinaLitFill)'
                              : isWish
                              ? 'rgba(129, 140, 248, 0.24)'
                              : '#14202e'
                          }
                          stroke={
                            isLit
                              ? '#38d9f5'
                              : isWish
                              ? '#818cf8'
                              : 'rgba(148, 163, 184, 0.16)'
                          }
                          strokeWidth={isLit ? 1.15 / Math.sqrt(zoom) : 0.45 / Math.sqrt(zoom)}
                          filter={isLit ? 'url(#chinaCyanGlow)' : undefined}
                          className="cursor-pointer transition-colors duration-150 hover:fill-[#1f3b54]"
                          onMouseMove={(e) =>
                            updateTooltipPos(
                              e,
                              city.cityName,
                              `${city.provinceName} · 约 ${Math.round(city.areaKm2).toLocaleString()} km²`,
                              isLit
                                ? `已点亮${checkin?.visitCount && checkin.visitCount > 1 ? ` · ${checkin.visitCount} 次` : ''}`
                                : isWish
                                ? '想去清单'
                                : '点击点亮'
                            )
                          }
                          onClick={() => {
                            if (dragState.current.moved) return;
                            setEditingCity(city);
                          }}
                        />
                      );
                    })}
                  </g>

                  {/* 2. 省级行政区边界描边层（清晰勾勒 34 省轮廓） */}
                  <g className="pointer-events-none">
                    {chinaGeo.provinces.map((prov) => (
                      <path
                        key={prov.provinceCode}
                        d={prov.pathD}
                        fill="none"
                        stroke="rgba(148, 163, 184, 0.34)"
                        strokeWidth={0.85 / Math.sqrt(zoom)}
                      />
                    ))}
                  </g>

                  {/* 3. 已点亮城市发光锚点与浮动中文名称 */}
                  <g className="pointer-events-none">
                    {chinaGeo.cities
                      .filter((c) => chinaCheckinMap.get(c.adcode)?.status === 'visited')
                      .map((city) => (
                        <g key={`pin-${city.adcode}`} transform={`translate(${city.px}, ${city.py})`}>
                          <circle
                            r={5.2 / Math.sqrt(zoom)}
                            fill="rgba(56, 217, 245, 0.25)"
                          />
                          <circle
                            r={2.4 / Math.sqrt(zoom)}
                            fill="#a5f3fc"
                            stroke="#0891b2"
                            strokeWidth={0.7 / Math.sqrt(zoom)}
                          />
                        </g>
                      ))}

                    {visibleChinaLabels.map((city) => (
                      <text
                        key={`lbl-${city.adcode}`}
                        x={city.px}
                        y={city.py - 6 / Math.sqrt(zoom)}
                        textAnchor="middle"
                        fill="#e2f8ff"
                        stroke="#09111b"
                        strokeWidth={2.6 / Math.sqrt(zoom)}
                        style={{
                          paintOrder: 'stroke',
                          fontSize: `${Math.max(8, 11 / Math.sqrt(zoom))}px`,
                          fontWeight: 600,
                        }}
                      >
                        {city.cityName}
                      </text>
                    ))}

                    {/* 搜索定位脉冲瞄准环（中国城市） */}
                    {focusedTarget?.kind === 'city' && (
                      <g
                        data-testid={`china-focus-ring-${focusedTarget.city.adcode}`}
                        transform={`translate(${focusedTarget.city.px}, ${focusedTarget.city.py})`}
                      >
                        <circle
                          r={14 / Math.sqrt(zoom)}
                          fill="rgba(56, 217, 245, 0.14)"
                          stroke="#38d9f5"
                          strokeWidth={1.3 / Math.sqrt(zoom)}
                          strokeDasharray={`${3 / Math.sqrt(zoom)} ${2 / Math.sqrt(zoom)}`}
                        />
                        <circle
                          r={7.5 / Math.sqrt(zoom)}
                          fill="rgba(56, 217, 245, 0.25)"
                          stroke="#a5f3fc"
                          strokeWidth={1.1 / Math.sqrt(zoom)}
                        />
                        <circle r={2.8 / Math.sqrt(zoom)} fill="#ffffff" />
                        <text
                          y={-17 / Math.sqrt(zoom)}
                          textAnchor="middle"
                          fill="#ffffff"
                          stroke="#06101c"
                          strokeWidth={3 / Math.sqrt(zoom)}
                          style={{
                            paintOrder: 'stroke',
                            fontSize: `${Math.max(9, 12 / Math.sqrt(zoom))}px`,
                            fontWeight: 700,
                          }}
                        >
                          {focusedTarget.city.cityName}
                        </text>
                      </g>
                    )}
                  </g>

                  {/* 4. 规范南海诸岛九段线小图框 */}
                  <g transform="translate(838, 520)" className="pointer-events-none">
                    <rect
                      x={0}
                      y={0}
                      width={96}
                      height={120}
                      rx={6}
                      fill="rgba(12, 21, 33, 0.85)"
                      stroke="rgba(148, 163, 184, 0.32)"
                      strokeWidth={1}
                    />
                    <path
                      d="M14,22 L20,38 M18,52 L22,68 M24,84 L34,96 M46,104 L60,100 M70,90 L78,76 M82,62 L85,46 M84,34 L82,20 M76,12 L68,6"
                      fill="none"
                      stroke="rgba(148, 163, 184, 0.65)"
                      strokeWidth={1.3}
                      strokeLinecap="round"
                    />
                    <circle cx={34} cy={22} r={2.2} fill="rgba(56, 217, 245, 0.55)" />
                    <circle cx={48} cy={46} r={1.6} fill="rgba(148, 163, 184, 0.55)" />
                    <circle cx={58} cy={78} r={1.6} fill="rgba(148, 163, 184, 0.55)" />
                    <text
                      x={48}
                      y={113}
                      textAnchor="middle"
                      fill="rgba(148, 163, 184, 0.78)"
                      style={{ fontSize: '9px' }}
                    >
                      南海诸岛
                    </text>
                  </g>
                </svg>
              )}

              {mapMode === 'world' && worldGeo && (
                <svg
                  data-testid="travel-world-svg"
                  viewBox={`0 0 ${WORLD_SVG_WIDTH} ${WORLD_SVG_HEIGHT}`}
                  className="w-full h-full max-w-full max-h-full"
                  role="img"
                  aria-label="全球国家与地区旅行打卡点亮地图"
                >
                  <defs>
                    <linearGradient id="worldLitFill" x1="0%" y1="0%" x2="100%" y2="100%">
                      <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.48" />
                      <stop offset="100%" stopColor="#0284c7" stopOpacity="0.34" />
                    </linearGradient>
                    <filter id="worldCyanGlow" x="-20%" y="-20%" width="140%" height="140%">
                      <feGaussianBlur stdDeviation="2.4" result="blur" />
                      <feMerge>
                        <feMergeNode in="blur" />
                        <feMergeNode in="SourceGraphic" />
                      </feMerge>
                    </filter>
                  </defs>

                  <g>
                    {worldGeo.countries
                      .filter((c) => !c.isPointMarker && Boolean(c.pathD))
                      .map((country) => {
                        const checkin = worldFootprintMarks.get(country.isoCode);
                        const isLit = checkin?.status === 'visited';
                        const isWish = checkin?.status === 'wishlist';
                        const hasVisa =
                          showVisaOverlay && worldStats.activeVisaIsoCodes.has(country.isoCode);

                        const fill = isLit
                          ? 'url(#worldLitFill)'
                          : hasVisa
                          ? 'rgba(245, 158, 11, 0.22)'
                          : isWish
                          ? 'rgba(129, 140, 248, 0.24)'
                          : '#14202e';
                        const stroke = isLit
                          ? hasVisa
                            ? '#fbbf24'
                            : '#38d9f5'
                          : hasVisa
                          ? '#f59e0b'
                          : isWish
                          ? '#818cf8'
                          : 'rgba(148, 163, 184, 0.24)';

                        const hasInteractiveMarker = activePointMarkerIsoSet.has(country.isoCode);
                        const isFocused =
                          focusedTarget?.kind === 'country' &&
                          focusedTarget.country.isoCode === country.isoCode;

                        return (
                          <path
                            key={country.isoCode}
                            data-testid={
                              hasInteractiveMarker
                                ? `world-country-poly-${country.isoCode}`
                                : `world-country-${country.isoCode}`
                            }
                            data-lit={isLit ? 'true' : 'false'}
                            data-has-visa={hasVisa ? 'true' : 'false'}
                            d={country.pathD}
                            fill={fill}
                            stroke={isFocused ? '#67e8f9' : stroke}
                            strokeWidth={
                              isFocused
                                ? 1.6 / Math.sqrt(zoom)
                                : isLit || hasVisa
                                ? 1.15 / Math.sqrt(zoom)
                                : 0.5 / Math.sqrt(zoom)
                            }
                            filter={isLit || isFocused ? 'url(#worldCyanGlow)' : undefined}
                            className="cursor-pointer transition-colors duration-150 hover:fill-[#1f3b54]"
                            onMouseMove={(e) =>
                              updateTooltipPos(
                                e,
                                `${country.nameZh} (${country.isoCode})`,
                                country.isoCode === 'CN' && hasChinaCityVisits
                                  ? `已同步 ${visitedChinaCities.length} 个中国城市`
                                  : `${country.continent} · ${country.fullNameZh}`,
                                isLit
                                  ? hasVisa
                                    ? '已点亮 · 持有效签证'
                                    : '已点亮足迹'
                                  : hasVisa
                                  ? '持有有效签证'
                                  : isWish
                                  ? '想去清单'
                                  : '点击点亮'
                              )
                            }
                            onClick={() => {
                              if (dragState.current.moved) return;
                              setEditingCountry(country);
                            }}
                          />
                        );
                      })}
                  </g>

                  {/* 袖珍国家与重点地区交互标点层（新加坡 SG、马尔代夫 MV、中国香港 HK、中国澳门 MO 及放大/激活态微国） */}
                  <g>
                    {visibleWorldPointMarkers.map((marker) => {
                      const checkin = worldFootprintMarks.get(marker.isoCode);
                      const isLit = checkin?.status === 'visited';
                      const isWish = checkin?.status === 'wishlist';
                      const hasVisa =
                        showVisaOverlay && worldStats.activeVisaIsoCodes.has(marker.isoCode);
                      const isFocused =
                        focusedTarget?.kind === 'country' &&
                        focusedTarget.country.isoCode === marker.isoCode;
                      const permitWord =
                        marker.isoCode === 'HK' || marker.isoCode === 'MO' ? '签注' : '签证';

                      const coreFill = isLit
                        ? '#38d9f5'
                        : hasVisa
                        ? '#fbbf24'
                        : isWish
                        ? '#818cf8'
                        : isFocused
                        ? '#67e8f9'
                        : '#94a3b8';
                      const ringStroke = isLit
                        ? hasVisa
                          ? '#fbbf24'
                          : '#67e8f9'
                        : hasVisa
                        ? '#f59e0b'
                        : isWish
                        ? '#a5b4fc'
                        : isFocused
                        ? '#38d9f5'
                        : 'rgba(148, 163, 184, 0.65)';
                      const outerRadius =
                        (isLit || hasVisa || isFocused ? 6.4 : 5.0) / Math.sqrt(zoom);
                      const coreRadius =
                        (isLit || hasVisa || isFocused ? 2.9 : 2.3) / Math.sqrt(zoom);

                      return (
                        <g
                          key={`marker-${marker.isoCode}`}
                          data-testid={`world-country-${marker.isoCode}`}
                          data-point-marker="true"
                          data-lit={isLit ? 'true' : 'false'}
                          data-has-visa={hasVisa ? 'true' : 'false'}
                          transform={`translate(${marker.px}, ${marker.py})`}
                          className="cursor-pointer"
                          onMouseMove={(e) =>
                            updateTooltipPos(
                              e,
                              `${marker.nameZh} (${marker.isoCode})`,
                              `${marker.continent} · ${marker.fullNameZh}`,
                              isLit
                                ? hasVisa
                                  ? `已点亮 · 持有效${permitWord}`
                                  : '已点亮足迹'
                                : hasVisa
                                ? `持有有效${permitWord}`
                                : isWish
                                ? '想去清单'
                                : '点击点亮'
                            )
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            if (dragState.current.moved) return;
                            setEditingCountry(marker);
                          }}
                        >
                          <circle r={8 / Math.sqrt(zoom)} fill="transparent" />
                          <circle
                            r={outerRadius}
                            fill={
                              isLit
                                ? 'rgba(56, 217, 245, 0.24)'
                                : hasVisa
                                ? 'rgba(245, 158, 11, 0.22)'
                                : isFocused
                                ? 'rgba(56, 217, 245, 0.22)'
                                : 'rgba(148, 163, 184, 0.16)'
                            }
                            stroke={ringStroke}
                            strokeWidth={(isFocused ? 1.25 : 0.9) / Math.sqrt(zoom)}
                          />
                          <circle r={coreRadius} fill={coreFill} />
                        </g>
                      );
                    })}
                  </g>

                  <g data-testid="world-china-city-markers">
                    {worldCityMarkers.map(({ city, checkin, point: [x, y] }) => {
                      const openCity = () => {
                        setHoverTip(null);
                        setEditingCity(city);
                      };
                      return (
                        <g
                          key={city.adcode}
                          data-testid={`world-china-city-${city.adcode}`}
                          transform={`translate(${x}, ${y})`}
                          role="button"
                          tabIndex={0}
                          aria-label={`查看${city.cityName}足迹`}
                          className="cursor-pointer"
                          onMouseMove={(e) => updateTooltipPos(
                            e,
                            city.cityName,
                            [city.provinceName, checkin.firstVisitedOn].filter(Boolean).join(' · '),
                            '已同步'
                          )}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!dragState.current.moved) openCity();
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              openCity();
                            }
                          }}
                        >
                          <circle r={5 / Math.sqrt(zoom)} fill="transparent" />
                          <circle
                            r={2.2 / Math.sqrt(zoom)}
                            fill="#a5f3fc"
                            stroke="#0e7490"
                            strokeWidth={0.75 / Math.sqrt(zoom)}
                          />
                        </g>
                      );
                    })}
                  </g>

                  <g className="pointer-events-none">
                    {visibleWorldLabels.map((country) => (
                      <g key={`wlbl-${country.isoCode}`}>
                        <circle
                          cx={country.px}
                          cy={country.py}
                          r={2.4 / Math.sqrt(zoom)}
                          fill="#a5f3fc"
                        />
                        <text
                          x={country.px}
                          y={country.py - 5.5 / Math.sqrt(zoom)}
                          textAnchor="middle"
                          fill="#e2f8ff"
                          stroke="#09111b"
                          strokeWidth={2.5 / Math.sqrt(zoom)}
                          style={{
                            paintOrder: 'stroke',
                            fontSize: `${Math.max(8, 10.5 / Math.sqrt(zoom))}px`,
                            fontWeight: 600,
                          }}
                        >
                          {country.nameZh}
                        </text>
                      </g>
                    ))}

                    {/* 搜索定位脉冲瞄准环（全球国家/地区） */}
                    {focusedTarget?.kind === 'country' && (
                      <g
                        data-testid={`world-focus-ring-${focusedTarget.country.isoCode}`}
                        transform={`translate(${focusedTarget.country.px}, ${focusedTarget.country.py})`}
                      >
                        <circle
                          r={14 / Math.sqrt(zoom)}
                          fill="rgba(56, 217, 245, 0.14)"
                          stroke="#38d9f5"
                          strokeWidth={1.3 / Math.sqrt(zoom)}
                          strokeDasharray={`${3 / Math.sqrt(zoom)} ${2 / Math.sqrt(zoom)}`}
                        />
                        <circle
                          r={7.5 / Math.sqrt(zoom)}
                          fill="rgba(56, 217, 245, 0.24)"
                          stroke="#a5f3fc"
                          strokeWidth={1.1 / Math.sqrt(zoom)}
                        />
                        <text
                          y={-17 / Math.sqrt(zoom)}
                          textAnchor="middle"
                          fill="#ffffff"
                          stroke="#06101c"
                          strokeWidth={3 / Math.sqrt(zoom)}
                          style={{
                            paintOrder: 'stroke',
                            fontSize: `${Math.max(9, 12 / Math.sqrt(zoom))}px`,
                            fontWeight: 700,
                          }}
                        >
                          {focusedTarget.country.nameZh}
                        </text>
                      </g>
                    )}
                  </g>
                </svg>
              )}
            </div>
          )}

          {/* 搜索定位后的悬浮快捷操作卡 */}
          {focusedTarget && (
            <div
              data-testid="travel-map-focus-card"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              className="absolute bottom-4 left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 px-3.5 py-2.5 rounded-[14px] bg-[#0e1b2c]/94 border border-sky-400/35 backdrop-blur-xl shadow-[0_14px_36px_rgba(2,8,20,0.65)] max-w-[92%]"
            >
              {focusedTarget.kind === 'country' ? (
                (() => {
                  const c = focusedTarget.country;
                  const mark = worldFootprintMarks.get(c.isoCode);
                  const isLit = mark?.status === 'visited';
                  const syncedCn = c.isoCode === 'CN' && hasChinaCityVisits;
                  return (
                    <>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <Globe2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                          <span className="text-xs font-semibold text-white truncate">
                            {c.nameZh} ({c.isoCode})
                          </span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-white/[0.08] text-slate-300 shrink-0">
                            {c.continent}
                          </span>
                        </div>
                        <p className="text-[10.5px] text-slate-400 truncate mt-0.5">
                          {c.nameEn !== c.isoCode ? `${c.nameEn} · ` : ''}
                          {c.fullNameZh}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          data-testid="travel-focus-quick-toggle-btn"
                          onClick={() => void handleQuickToggleWorldCountry(c)}
                          className={`h-7 px-2.5 rounded-[9px] text-[11px] font-medium border transition ${
                            isLit
                              ? 'bg-sky-500/20 border-sky-400/45 text-sky-200 hover:bg-sky-500/30'
                              : 'bg-sky-500 text-white border-sky-400 hover:bg-sky-400'
                          }`}
                        >
                          {syncedCn ? '查看中国城市' : isLit ? '取消点亮' : '一键点亮'}
                        </button>
                        <button
                          type="button"
                          data-testid="travel-focus-edit-btn"
                          onClick={() => setEditingCountry(c)}
                          className="h-7 px-2.5 rounded-[9px] text-[11px] font-medium bg-white/[0.07] hover:bg-white/[0.14] border border-white/15 text-slate-200 transition"
                        >
                          打卡详情
                        </button>
                        <button
                          type="button"
                          onClick={() => setFocusedTarget(null)}
                          className="p-1 rounded-full text-slate-400 hover:text-white transition"
                          aria-label="关闭定位提示"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </>
                  );
                })()
              ) : (
                (() => {
                  const city = focusedTarget.city;
                  const isLit = chinaCheckinMap.get(city.adcode)?.status === 'visited';
                  return (
                    <>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <MapPin className="w-3.5 h-3.5 text-teal-400 shrink-0" />
                          <span className="text-xs font-semibold text-white truncate">
                            {city.cityName}
                          </span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-white/[0.08] text-slate-300 shrink-0">
                            {city.provinceName}
                          </span>
                        </div>
                        <p className="text-[10.5px] text-slate-400 truncate mt-0.5">
                          区划码 {city.adcode} · 约 {Math.round(city.areaKm2).toLocaleString()} km²
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          data-testid="travel-focus-quick-toggle-btn"
                          onClick={() => void handleQuickToggleChinaCity(city)}
                          className={`h-7 px-2.5 rounded-[9px] text-[11px] font-medium border transition ${
                            isLit
                              ? 'bg-sky-500/20 border-sky-400/45 text-sky-200 hover:bg-sky-500/30'
                              : 'bg-sky-500 text-white border-sky-400 hover:bg-sky-400'
                          }`}
                        >
                          {isLit ? '取消点亮' : '一键点亮'}
                        </button>
                        <button
                          type="button"
                          data-testid="travel-focus-edit-btn"
                          onClick={() => setEditingCity(city)}
                          className="h-7 px-2.5 rounded-[9px] text-[11px] font-medium bg-white/[0.07] hover:bg-white/[0.14] border border-white/15 text-slate-200 transition"
                        >
                          打卡详情
                        </button>
                        <button
                          type="button"
                          onClick={() => setFocusedTarget(null)}
                          className="p-1 rounded-full text-slate-400 hover:text-white transition"
                          aria-label="关闭定位提示"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </>
                  );
                })()
              )}
            </div>
          )}

          {/* 跟随鼠标的玻璃拟态悬浮信息卡 */}
          {hoverTip && (
            <div
              className="pointer-events-none absolute z-30 px-3 py-2 rounded-[11px] bg-[#0f1b2b]/92 border border-sky-400/30 backdrop-blur-md shadow-xl text-left max-w-[230px]"
              style={{ left: hoverTip.x, top: hoverTip.y }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-white truncate">{hoverTip.title}</span>
                <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-sky-500/20 text-sky-300 shrink-0">
                  {hoverTip.badge}
                </span>
              </div>
              <p className="text-[10.5px] text-slate-400 mt-0.5 truncate">{hoverTip.subtitle}</p>
            </div>
          )}
        </div>

        {/* 底部参考图同款 HUD 统计卡片 */}
        <div
          data-testid="travel-map-hud"
          className="px-5 py-4 bg-gradient-to-b from-[#132032] to-[#0f1927] border-t border-white/[0.08] space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            {mapMode === 'china' ? (
              <div className="space-y-1.5">
                <div className="flex items-baseline gap-1.5 text-slate-200 flex-wrap">
                  <span className="text-sm font-medium text-slate-300">累计点亮</span>
                  <span
                    data-testid="travel-china-province-count"
                    className="text-[28px] leading-none font-bold font-mono tabular-nums text-[#5eead4]"
                  >
                    {chinaStats.litProvincesCount}
                  </span>
                  <span className="text-sm font-medium text-slate-300 mr-1">省</span>
                  <span
                    data-testid="travel-china-city-count"
                    className="text-[28px] leading-none font-bold font-mono tabular-nums text-[#38d9f5]"
                  >
                    {chinaStats.litCitiesCount}
                  </span>
                  <span className="text-sm font-medium text-slate-300">市</span>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                  <span
                    data-testid="travel-china-area-pct"
                    className="px-2.5 py-0.5 rounded-[7px] bg-sky-500/15 border border-sky-400/25 text-sky-300 font-medium tabular-nums"
                  >
                    已解锁 {chinaStats.unlockedAreaPercent.toFixed(2)}% 国土面积
                  </span>
                  {chinaStats.wishlistCount > 0 && (
                    <span className="px-2.5 py-0.5 rounded-[7px] bg-indigo-500/15 border border-indigo-400/25 text-indigo-300 font-medium">
                      想去清单 {chinaStats.wishlistCount} 城
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                <div className="flex items-baseline gap-1.5 text-slate-200 flex-wrap">
                  <span className="text-sm font-medium text-slate-300">累计点亮</span>
                  <span
                    data-testid="travel-world-country-count"
                    className="text-[28px] leading-none font-bold font-mono tabular-nums text-[#38d9f5]"
                  >
                    {worldStats.litCountriesCount}
                  </span>
                  <span className="text-sm font-medium text-slate-300 mr-1">个国家/地区 ·</span>
                  <span
                    data-testid="travel-world-continent-count"
                    className="text-[28px] leading-none font-bold font-mono tabular-nums text-[#5eead4]"
                  >
                    {worldStats.litContinentsCount}
                  </span>
                  <span className="text-sm font-medium text-slate-300">大洲</span>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                  <span
                    data-testid="travel-world-area-pct"
                    className="px-2.5 py-0.5 rounded-[7px] bg-sky-500/15 border border-sky-400/25 text-sky-300 font-medium tabular-nums"
                  >
                    已解锁全球 {worldStats.unlockedAreaPercent.toFixed(2)}% 陆地面积
                  </span>
                  <span className="px-2.5 py-0.5 rounded-[7px] bg-amber-500/15 border border-amber-400/25 text-amber-300 font-medium tabular-nums">
                    持有有效签证 {worldStats.activeVisaIsoCodes.size} 国
                  </span>
                  {hasChinaCityVisits && (
                    <button
                      type="button"
                      data-testid="travel-world-china-city-count"
                      onClick={() => handleChangeMapMode('china')}
                      className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-[7px] bg-teal-500/15 border border-teal-400/25 text-teal-200 font-medium hover:bg-teal-500/25"
                    >
                      中国城市 {visitedChinaCities.length} 城
                      <ChevronRight className="w-3 h-3" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              {mapMode === 'china' && SUGGESTED_CHINA_FOOTPRINT_TEMPLATE.length > 0 && chinaCheckins.length === 0 && (
                <button
                  type="button"
                  data-testid="travel-import-template-btn"
                  onClick={() => {
                    setSelectedTemplateCodes(
                      new Set(SUGGESTED_CHINA_FOOTPRINT_TEMPLATE.map((c) => c.adcode))
                    );
                    setTemplateModalOpen(true);
                  }}
                  className="apple-pressable h-9 inline-flex items-center gap-1.5 px-3 rounded-[11px] bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 text-slate-200 text-xs font-medium transition"
                >
                  <Download className="w-3.5 h-3.5 text-teal-300" />
                  <span>导入参考足迹（{SUGGESTED_CHINA_FOOTPRINT_TEMPLATE.length} 城）</span>
                </button>
              )}

              <button
                type="button"
                data-testid="travel-open-picker-btn"
                onClick={() => setPickerOpen(true)}
                className="apple-pressable h-9 inline-flex items-center gap-1 px-3.5 rounded-[11px] bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/35 text-sky-200 text-xs font-semibold transition"
              >
                <span>{mapMode === 'china' ? '点亮更多城市' : '点亮更多国家/地区'}</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* 极值方向足迹栏（最南 / 最北 / 最东 / 最西） */}
          <div className="pt-2.5 border-t border-white/[0.07] flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[12px] text-slate-300">
            {mapMode === 'china' ? (
              <>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-4 h-4 rounded-full bg-slate-700 text-[10px] font-bold text-sky-300 inline-flex items-center justify-center">
                    S
                  </span>
                  <span className="text-slate-400">最南城市：</span>
                  <strong className="font-medium text-slate-100">
                    {chinaStats.southernmost?.cityName ?? '暂未点亮'}
                  </strong>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-4 h-4 rounded-full bg-slate-700 text-[10px] font-bold text-sky-300 inline-flex items-center justify-center">
                    N
                  </span>
                  <span className="text-slate-400">最北城市：</span>
                  <strong className="font-medium text-slate-100">
                    {chinaStats.northernmost?.cityName ?? '暂未点亮'}
                  </strong>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-4 h-4 rounded-full bg-slate-700 text-[10px] font-bold text-teal-300 inline-flex items-center justify-center">
                    E
                  </span>
                  <span className="text-slate-400">最东：</span>
                  <strong className="font-medium text-slate-100">
                    {chinaStats.easternmost?.cityName ?? '—'}
                  </strong>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-4 h-4 rounded-full bg-slate-700 text-[10px] font-bold text-teal-300 inline-flex items-center justify-center">
                    W
                  </span>
                  <span className="text-slate-400">最西：</span>
                  <strong className="font-medium text-slate-100">
                    {chinaStats.westernmost?.cityName ?? '—'}
                  </strong>
                </span>
              </>
            ) : (
              <>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-4 h-4 rounded-full bg-slate-700 text-[10px] font-bold text-sky-300 inline-flex items-center justify-center">
                    S
                  </span>
                  <span className="text-slate-400">最南足迹：</span>
                  <strong className="font-medium text-slate-100">
                    {worldStats.southernmost?.nameZh ?? '暂未点亮'}
                  </strong>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-4 h-4 rounded-full bg-slate-700 text-[10px] font-bold text-sky-300 inline-flex items-center justify-center">
                    N
                  </span>
                  <span className="text-slate-400">最北足迹：</span>
                  <strong className="font-medium text-slate-100">
                    {worldStats.northernmost?.nameZh ?? '暂未点亮'}
                  </strong>
                </span>
                {Object.entries(worldStats.continentCounts).map(([cont, cnt]) => (
                  <span
                    key={cont}
                    className="text-[11px] px-2 py-0.5 rounded-full bg-white/[0.06] text-slate-300"
                  >
                    {cont} {cnt}
                  </span>
                ))}
              </>
            )}
          </div>
        </div>
      </AppleBentoCard>

      {/* 单城打卡编辑弹窗 */}
      <CityCheckinEditorModal
        city={editingCity}
        existing={editingCity ? chinaCheckinMap.get(editingCity.adcode) ?? null : null}
        onClose={() => setEditingCity(null)}
        onSave={onUpsertChina}
        onDelete={onDeleteChina}
      />

      {/* 单国打卡编辑弹窗 */}
      <WorldCheckinEditorModal
        country={editingCountry}
        existing={editingCountry ? worldCheckinMap.get(editingCountry.isoCode) ?? null : null}
        syncedChinaCityCount={editingCountry?.isoCode === 'CN' ? visitedChinaCities.length : 0}
        hasActiveVisa={
          editingCountry ? worldStats.activeVisaIsoCodes.has(editingCountry.isoCode) : false
        }
        onClose={() => setEditingCountry(null)}
        onSave={onUpsertWorld}
        onDelete={onDeleteWorld}
      />

      {/* 「点亮更多城市 / 国家」批量搜索弹窗 */}
      <TravelQuickPickerModal
        isOpen={pickerOpen}
        mode={mapMode}
        provinces={chinaGeo?.provinces ?? []}
        allCities={chinaGeo?.cities ?? []}
        chinaCheckinMap={chinaCheckinMap}
        countries={worldGeo?.countries ?? []}
        continents={worldGeo?.continents ?? []}
        worldFootprintMarks={worldFootprintMarks}
        hasChinaCityVisits={hasChinaCityVisits}
        activeVisaIsoCodes={worldStats.activeVisaIsoCodes}
        onClose={() => setPickerOpen(false)}
        onToggleChinaCity={handleQuickToggleChinaCity}
        onToggleWorldCountry={handleQuickToggleWorldCountry}
      />

      {/* 用户显式确认后导入参考足迹弹窗（零静默写入） */}
      {templateModalOpen && (
        <AppleModal
          data-testid="travel-template-import-modal"
          label="确认导入参考足迹城市"
          onClose={() => setTemplateModalOpen(false)}
          backdropClassName="bg-black/55" dismissible={!importingTemplate}
        >
          <div className="apple-vibrancy-popover apple-modal-card-in w-full max-w-lg rounded-[20px] p-5 space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-border/60 pb-3">
              <div>
                <h3 className="text-[15px] font-semibold text-foreground">
                  确认导入参考足迹城市
                </h3>
                <p className="text-[11.5px] text-muted-foreground mt-0.5">
                  勾选你确认去过的城市后点击导入；未勾选的城市不会写入账户统计。
                </p>
              </div>
              <button
                type="button"
                disabled={importingTemplate}
                onClick={() => setTemplateModalOpen(false)}
                className="p-1.5 rounded-full text-muted-foreground hover:text-foreground"
                aria-label="关闭窗口"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-64 overflow-y-auto pr-1">
              {SUGGESTED_CHINA_FOOTPRINT_TEMPLATE.map((item) => {
                const checked = selectedTemplateCodes.has(item.adcode);
                return (
                  <button
                    key={item.adcode}
                    type="button"
                    data-testid={`travel-template-item-${item.adcode}`}
                    onClick={() => {
                      setSelectedTemplateCodes((prev) => {
                        const next = new Set(prev);
                        if (next.has(item.adcode)) next.delete(item.adcode);
                        else next.add(item.adcode);
                        return next;
                      });
                    }}
                    className={`px-2.5 py-2 rounded-[10px] border text-left text-xs flex items-center justify-between gap-1.5 transition ${
                      checked
                        ? 'bg-sky-500/15 border-sky-500/50 text-sky-700 dark:text-sky-300 font-semibold'
                        : 'bg-card border-border/80 text-muted-foreground'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="truncate">{item.cityName}</div>
                      <div className="text-[10px] opacity-75 truncate">{item.provinceName}</div>
                    </div>
                    {checked && <Check className="w-3.5 h-3.5 shrink-0 text-sky-500" />}
                  </button>
                );
              })}
            </div>

            <p className="text-xs text-muted-foreground">点亮的城市会自动显示在全球足迹。</p>

            <div className="flex items-center justify-between pt-2 border-t border-border/60">
              <span className="text-[11px] text-muted-foreground">
                已勾选 {selectedTemplateCodes.size} / {SUGGESTED_CHINA_FOOTPRINT_TEMPLATE.length} 城
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={importingTemplate}
                  onClick={() => setTemplateModalOpen(false)}
                  className="apple-pressable h-8 px-3 rounded-[10px] border border-border text-xs text-muted-foreground hover:text-foreground"
                >
                  取消
                </button>
                <button
                  type="button"
                  data-testid="travel-template-confirm-btn"
                  disabled={importingTemplate || selectedTemplateCodes.size === 0}
                  onClick={async () => {
                    setImportingTemplate(true);
                    try {
                      const items = SUGGESTED_CHINA_FOOTPRINT_TEMPLATE.filter((c) =>
                        selectedTemplateCodes.has(c.adcode)
                      );
                      await onBatchImportChina(items, false);
                      setTemplateModalOpen(false);
                    } finally {
                      setImportingTemplate(false);
                    }
                  }}
                  className="apple-pressable h-8 px-4 rounded-[10px] bg-sky-500 text-white text-xs font-semibold hover:bg-sky-600 transition disabled:opacity-50"
                >
                  {importingTemplate ? '导入中…' : `确认导入 (${selectedTemplateCodes.size})`}
                </button>
              </div>
            </div>
          </div>
        </AppleModal>
      )}
    </section>
  );
};
