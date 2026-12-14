/** 编辑旅行打卡和愿望清单条目，并处理表单提交状态。 */

import { AppleModal } from '@/design-system/AppleModal';
import { getLocalIsoDate } from '@/shared/dateTime';
import React, { useMemo, useState } from 'react';
import {
  Calendar,
  Check,
  Compass,
  Globe2,
  MapPin,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  ChinaCityCheckin,
  TravelCheckinStatus,
  UpsertChinaCityCheckinInput,
  UpsertWorldCountryCheckinInput,
  WorldCountryCheckin,
} from '@personal-hub/contracts';
import type {
  ChinaCityGeoItem,
  ChinaProvinceGeoItem,
  WorldCountryGeoItem,
} from '../travelGeoData';
import { TravelModalHeader } from './TravelModalHeader';
import type { WorldFootprintMark } from '../travelAnalytics';

interface CityCheckinEditorModalProps {
  city: ChinaCityGeoItem | null;
  existing: ChinaCityCheckin | null;
  onClose: () => void;
  onSave: (input: UpsertChinaCityCheckinInput) => Promise<void>;
  onDelete: (adcode: string) => Promise<void>;
}

/**
 * 单个中国城市打卡详情与编辑弹窗（点击地图地级市唤起）
 */
export const CityCheckinEditorModal: React.FC<CityCheckinEditorModalProps> = ({
  city,
  existing,
  onClose,
  onSave,
  onDelete,
}) => {
  const [status, setStatus] = useState<TravelCheckinStatus>('visited');
  const [visitCount, setVisitCount] = useState<number>(1);
  const [firstDate, setFirstDate] = useState<string>('');
  const [lastDate, setLastDate] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [prevCitySync, setPrevCitySync] = useState<{
    city: ChinaCityGeoItem | null;
    existing: ChinaCityCheckin | null | undefined;
  } | null>(null);

  if (!prevCitySync || prevCitySync.city !== city || prevCitySync.existing !== existing) {
    setPrevCitySync({ city, existing });
    if (city) {
      setStatus(existing?.status ?? 'visited');
      setVisitCount(existing?.visitCount ?? 1);
      setFirstDate(existing ? existing.firstVisitedOn ?? '' : getLocalIsoDate());
      setLastDate(existing?.lastVisitedOn ?? '');
      setNotes(existing?.notes ?? '');
    }
  }

  if (!city) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave({
        adcode: city.adcode,
        cityName: city.cityName,
        provinceCode: city.provinceCode,
        provinceName: city.provinceName,
        status,
        visitCount: Math.max(1, visitCount),
        firstVisitedOn: firstDate || null,
        lastVisitedOn: lastDate || firstDate || null,
        notes: notes.trim() || null,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppleModal data-testid="travel-city-editor-modal" label="编辑中国城市足迹" onClose={onClose} dismissible={!saving}>
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="apple-vibrancy-popover apple-modal-card-in w-full max-w-md rounded-[20px] p-5 space-y-4"
      >
        <TravelModalHeader className="flex items-start justify-between gap-3 border-b border-border/60 pb-3" onClose={onClose} disabled={saving}>
          <div>
            <div className="flex items-center gap-2">
              <MapPin className="w-4 h-4 text-sky-500" />
              <h3 className="text-[15px] font-semibold text-foreground">{city.cityName}</h3>
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-surface-subtle border border-border text-muted-foreground">
                {city.provinceName}
              </span>
            </div>
            <p className="text-[11px] text-muted-foreground mt-1 font-mono tabular-nums">
              区划码 {city.adcode} · 约 {Math.round(city.areaKm2).toLocaleString()} km² · {city.lat.toFixed(2)}°N, {city.lng.toFixed(2)}°E
            </p>
          </div>
        </TravelModalHeader>

        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setStatus('visited')}
              className={`h-9 rounded-[11px] border font-medium transition flex items-center justify-center gap-1.5 ${
                status === 'visited'
                  ? 'bg-sky-500/15 border-sky-500/50 text-sky-600 dark:text-sky-300'
                  : 'border-border bg-surface-subtle/50 text-muted-foreground hover:text-foreground'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>已点亮足迹</span>
            </button>
            <button
              type="button"
              onClick={() => setStatus('wishlist')}
              className={`h-9 rounded-[11px] border font-medium transition flex items-center justify-center gap-1.5 ${
                status === 'wishlist'
                  ? 'bg-indigo-500/15 border-indigo-500/50 text-indigo-600 dark:text-indigo-300'
                  : 'border-border bg-surface-subtle/50 text-muted-foreground hover:text-foreground'
              }`}
            >
              <Compass className="w-3.5 h-3.5" />
              <span>想去清单</span>
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">到访次数</label>
              <input
                type="number"
                min={1}
                max={999}
                value={visitCount}
                onChange={(e) => setVisitCount(Math.max(1, Number(e.target.value) || 1))}
                className="w-full h-8 px-2.5 rounded-[10px] border border-border bg-background text-foreground font-mono"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">首次到访</label>
              <input
                type="date"
                value={firstDate}
                onChange={(e) => setFirstDate(e.target.value)}
                className="w-full h-8 px-2 rounded-[10px] border border-border bg-background text-foreground font-mono text-[11px]"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">最近到访</label>
              <input
                type="date"
                value={lastDate}
                onChange={(e) => setLastDate(e.target.value)}
                className="w-full h-8 px-2 rounded-[10px] border border-border bg-background text-foreground font-mono text-[11px]"
              />
            </div>
          </div>

          <div>
            <label className="block text-muted-foreground mb-1 font-medium">旅行回忆 / 备注</label>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="记录打卡地点、美食、拍摄作品或同行回忆…"
              className="w-full px-3 py-2 rounded-[10px] border border-border bg-background text-foreground resize-none focus:outline-none focus:ring-2 focus:ring-sky-500/30"
            />
          </div>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-border/60">
          {existing ? (
            <button
              type="button"
              disabled={saving}
              onClick={async () => {
                setSaving(true);
                try {
                  await onDelete(city.adcode);
                  onClose();
                } finally {
                  setSaving(false);
                }
              }}
              className="inline-flex items-center gap-1 text-xs text-rose-600 dark:text-rose-400 hover:underline disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>取消点亮</span>
            </button>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="apple-pressable h-8 px-3 rounded-[10px] border border-border text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
            >
              取消
            </button>
            <button
              type="submit"
              data-testid="travel-city-save-btn"
              disabled={saving}
              className="apple-pressable h-8 px-4 rounded-[10px] bg-sky-500 text-white text-xs font-semibold hover:bg-sky-600 transition disabled:opacity-50"
            >
              {saving ? '保存中…' : existing ? '更新足迹' : '立即点亮'}
            </button>
          </div>
        </div>
      </form>
    </AppleModal>
  );
};

interface WorldCheckinEditorModalProps {
  country: WorldCountryGeoItem | null;
  existing: WorldCountryCheckin | null;
  syncedChinaCityCount: number;
  hasActiveVisa: boolean;
  onClose: () => void;
  onSave: (input: UpsertWorldCountryCheckinInput) => Promise<void>;
  onDelete: (isoCode: string) => Promise<void>;
}

/**
 * 单个国家/地区打卡详情与编辑弹窗（点击全球地图任意国家唤起）
 */
export const WorldCheckinEditorModal: React.FC<WorldCheckinEditorModalProps> = ({
  country,
  existing,
  syncedChinaCityCount,
  hasActiveVisa,
  onClose,
  onSave,
  onDelete,
}) => {
  const [status, setStatus] = useState<TravelCheckinStatus>('visited');
  const [visitCount, setVisitCount] = useState<number>(1);
  const [visitedCities, setVisitedCities] = useState<string>('');
  const [firstDate, setFirstDate] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [prevCountrySync, setPrevCountrySync] = useState<{
    country: WorldCountryGeoItem | null;
    existing: WorldCountryCheckin | null | undefined;
  } | null>(null);

  if (!prevCountrySync || prevCountrySync.country !== country || prevCountrySync.existing !== existing) {
    setPrevCountrySync({ country, existing });
    if (country) {
      setStatus(existing?.status ?? 'visited');
      setVisitCount(existing?.visitCount ?? 1);
      setVisitedCities(existing?.visitedCities ?? '');
      setFirstDate(existing?.firstVisitedOn ?? getLocalIsoDate());
      setNotes(existing?.notes ?? '');
    }
  }

  if (!country) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave({
        isoCode: country.isoCode,
        nameZh: country.nameZh,
        nameEn: country.nameEn,
        continent: country.continent,
        status,
        visitCount: Math.max(1, visitCount),
        visitedCities: visitedCities.trim() || null,
        firstVisitedOn: firstDate || null,
        lastVisitedOn: firstDate || null,
        notes: notes.trim() || null,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppleModal
      data-testid="travel-world-editor-modal"
      label="编辑全球足迹"
      onClose={onClose}
      dismissible={!saving}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="apple-vibrancy-popover apple-modal-card-in w-full max-w-md rounded-[20px] p-5 space-y-4"
      >
        <TravelModalHeader className="flex items-start justify-between gap-3 border-b border-border/60 pb-3" onClose={onClose} disabled={saving}>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <Globe2 className="w-4 h-4 text-sky-500" />
              <h3 className="text-[15px] font-semibold text-foreground">{country.nameZh}</h3>
              <span className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-surface-subtle border border-border text-muted-foreground">
                {country.isoCode}
              </span>
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-surface-subtle border border-border text-muted-foreground">
                {country.continent}
              </span>
              {hasActiveVisa && (
                <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 font-medium">
                  已持有效签证
                </span>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground mt-1">
              {syncedChinaCityCount > 0 ? `已从中国地图同步 ${syncedChinaCityCount} 个城市` : country.fullNameZh}
            </p>
          </div>
        </TravelModalHeader>

        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setStatus('visited')}
              className={`h-9 rounded-[11px] border font-medium transition flex items-center justify-center gap-1.5 ${
                status === 'visited'
                  ? 'bg-sky-500/15 border-sky-500/50 text-sky-600 dark:text-sky-300'
                  : 'border-border bg-surface-subtle/50 text-muted-foreground hover:text-foreground'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>已点亮足迹</span>
            </button>
            <button
              type="button"
              onClick={() => setStatus('wishlist')}
              className={`h-9 rounded-[11px] border font-medium transition flex items-center justify-center gap-1.5 ${
                status === 'wishlist'
                  ? 'bg-indigo-500/15 border-indigo-500/50 text-indigo-600 dark:text-indigo-300'
                  : 'border-border bg-surface-subtle/50 text-muted-foreground hover:text-foreground'
              }`}
            >
              <Compass className="w-3.5 h-3.5" />
              <span>想去清单</span>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-muted-foreground mb-1 font-medium">到访次数</label>
              <input
                type="number"
                min={1}
                max={999}
                value={visitCount}
                onChange={(e) => setVisitCount(Math.max(1, Number(e.target.value) || 1))}
                className="w-full h-8 px-2.5 rounded-[10px] border border-border bg-background text-foreground font-mono"
              />
            </div>
            <div>
              <label className="block text-muted-foreground mb-1 font-medium flex items-center gap-1">
                <Calendar className="w-3 h-3" />
                到访日期
              </label>
              <input
                type="date"
                value={firstDate}
                onChange={(e) => setFirstDate(e.target.value)}
                className="w-full h-8 px-2 rounded-[10px] border border-border bg-background text-foreground font-mono text-[11px]"
              />
            </div>
          </div>

          <div>
            <label className="block text-muted-foreground mb-1 font-medium">到访城市</label>
            <input
              type="text"
              value={visitedCities}
              onChange={(e) => setVisitedCities(e.target.value)}
              placeholder="例如：东京、大阪、京都"
              className="w-full h-8 px-3 rounded-[10px] border border-border bg-background text-foreground"
            />
          </div>

          <div>
            <label className="block text-muted-foreground mb-1 font-medium">旅行回忆 / 备注</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="记录签证体验、路线亮点或摄影心得…"
              className="w-full px-3 py-2 rounded-[10px] border border-border bg-background text-foreground resize-none"
            />
          </div>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-border/60">
          {existing ? (
            <button
              type="button"
              disabled={saving}
              onClick={async () => {
                setSaving(true);
                try {
                  await onDelete(country.isoCode);
                  onClose();
                } finally {
                  setSaving(false);
                }
              }}
              className="inline-flex items-center gap-1 text-xs text-rose-600 dark:text-rose-400 hover:underline disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>取消点亮</span>
            </button>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="apple-pressable h-8 px-3 rounded-[10px] border border-border text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
            >
              取消
            </button>
            <button
              type="submit"
              data-testid="travel-world-save-btn"
              disabled={saving}
              className="apple-pressable h-8 px-4 rounded-[10px] bg-sky-500 text-white text-xs font-semibold hover:bg-sky-600 transition disabled:opacity-50"
            >
              {saving ? '保存中…' : existing || syncedChinaCityCount > 0 ? '保存国家足迹' : '立即点亮'}
            </button>
          </div>
        </div>
      </form>
    </AppleModal>
  );
};

interface TravelQuickPickerModalProps {
  isOpen: boolean;
  mode: 'china' | 'world';
  provinces: ChinaProvinceGeoItem[];
  allCities: ChinaCityGeoItem[];
  chinaCheckinMap: ReadonlyMap<string, ChinaCityCheckin>;
  countries: WorldCountryGeoItem[];
  continents: string[];
  worldFootprintMarks: ReadonlyMap<string, WorldFootprintMark>;
  hasChinaCityVisits: boolean;
  activeVisaIsoCodes: ReadonlySet<string>;
  onClose: () => void;
  onToggleChinaCity: (city: ChinaCityGeoItem) => Promise<void>;
  onToggleWorldCountry: (country: WorldCountryGeoItem) => Promise<void>;
}

/**
 * 「点亮更多城市 / 点亮更多国家」省市级联 & 大洲快速批量点亮弹窗
 */
export const TravelQuickPickerModal: React.FC<TravelQuickPickerModalProps> = ({
  isOpen,
  mode,
  provinces,
  allCities,
  chinaCheckinMap,
  countries,
  continents,
  worldFootprintMarks,
  hasChinaCityVisits,
  activeVisaIsoCodes,
  onClose,
  onToggleChinaCity,
  onToggleWorldCountry,
}) => {
  const [query, setQuery] = useState('');
  const [selectedProvinceCode, setSelectedProvinceCode] = useState<string>('');
  const [selectedContinent, setSelectedContinent] = useState<string>('全部');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [prevOpen, setPrevOpen] = useState(false);

  if (prevOpen !== isOpen) {
    setPrevOpen(isOpen);
    if (isOpen) {
      setQuery('');
    }
  }
  if (isOpen && !selectedProvinceCode && provinces.length > 0) {
    setSelectedProvinceCode(provinces[0].provinceCode);
  }

  const filteredChinaCities = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q) {
      return allCities.filter(
        (c) =>
          c.cityName.toLowerCase().includes(q) ||
          c.provinceName.toLowerCase().includes(q) ||
          c.cityNameEn.toLowerCase().includes(q) ||
          c.adcode.includes(q)
      );
    }
    const prov = provinces.find((p) => p.provinceCode === selectedProvinceCode);
    return prov?.cities ?? [];
  }, [query, allCities, provinces, selectedProvinceCode]);

  const filteredCountries = useMemo(() => {
    const q = query.trim().toLowerCase();
    return countries.filter((c) => {
      if (selectedContinent !== '全部' && c.continent !== selectedContinent) return false;
      if (!q) return true;
      return (
        c.nameZh.toLowerCase().includes(q) ||
        c.fullNameZh.toLowerCase().includes(q) ||
        c.nameEn.toLowerCase().includes(q) ||
        c.isoCode.toLowerCase().includes(q) ||
        (c.isoCode3?.toLowerCase().includes(q) ?? false) ||
        c.continent.toLowerCase().includes(q)
      );
    });
  }, [countries, selectedContinent, query]);

  if (!isOpen) return null;

  return (
    <AppleModal
      data-testid="travel-quick-picker-modal"
      label="选择足迹地点"
      onClose={onClose}
      backdropClassName="bg-black/55"
    >
      <div className="apple-vibrancy-popover apple-modal-card-in w-full max-w-3xl max-h-[82vh] rounded-[20px] flex flex-col overflow-hidden">
        <TravelModalHeader className="px-5 py-4 border-b border-border/60 flex items-center justify-between gap-3" onClose={onClose} closeLabel="关闭窗口">
          <div>
            <h3 className="text-[15px] font-semibold text-foreground">
              {mode === 'china' ? '点亮更多中国城市' : '点亮更多全球国家与地区'}
            </h3>
            <p className="text-[11.5px] text-muted-foreground mt-0.5">
              {mode === 'china'
                ? '覆盖全国 34 个省级行政区与 372 个地级市，点击即刻点亮或取消点亮'
                : '按大洲或名称快速检索，点击即可点亮全球足迹并自动联动签证图层'}
            </p>
          </div>
        </TravelModalHeader>

        {/* 搜索条 */}
        <div className="px-5 py-3 border-b border-border/50 flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              data-testid="travel-picker-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                mode === 'china'
                  ? '输入省名、城市名或拼音快速搜索（如 北京、杭州）…'
                  : '输入国家/地区中英文名或 ISO 码（如 新加坡、Singapore、SG、JP）…'
              }
              style={{ paddingLeft: '2.1rem' }}
              className="w-full h-8 pr-3 rounded-full bg-surface-subtle border border-border text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-sky-500/30"
            />
          </div>

          {mode === 'world' && (
            <div className="flex flex-wrap items-center gap-1">
              {['全部', ...continents].map((cont) => (
                <button
                  key={cont}
                  type="button"
                  onClick={() => setSelectedContinent(cont)}
                  className={`h-7 px-2.5 rounded-full text-[11px] font-medium transition ${
                    selectedContinent === cont
                      ? 'bg-sky-500 text-white'
                      : 'bg-surface-subtle text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {cont}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* 主体列表 */}
        {mode === 'china' ? (
          <div className="flex-1 min-h-0 flex overflow-hidden">
            {!query.trim() && (
              <div className="w-44 shrink-0 border-r border-border/60 overflow-y-auto p-2 space-y-0.5 bg-surface-subtle/30">
                {provinces.map((prov) => {
                  const litInProv = prov.cities.filter(
                    (c) => chinaCheckinMap.get(c.adcode)?.status === 'visited'
                  ).length;
                  const active = prov.provinceCode === selectedProvinceCode;
                  return (
                    <button
                      key={prov.provinceCode}
                      type="button"
                      onClick={() => setSelectedProvinceCode(prov.provinceCode)}
                      className={`w-full px-2.5 py-1.5 rounded-[9px] text-left text-xs flex items-center justify-between gap-1 transition ${
                        active
                          ? 'bg-sky-500/15 text-sky-600 dark:text-sky-300 font-semibold'
                          : 'text-foreground/85 hover:bg-surface-subtle'
                      }`}
                    >
                      <span className="truncate">{prov.provinceName}</span>
                      <span className="text-[10px] font-mono tabular-nums text-muted-foreground shrink-0">
                        {litInProv}/{prov.cities.length}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-4">
              {filteredChinaCities.length === 0 ? (
                <p className="text-center text-xs text-muted-foreground py-12">
                  未找到匹配「{query}」的城市
                </p>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {filteredChinaCities.map((city) => {
                    const isLit = chinaCheckinMap.get(city.adcode)?.status === 'visited';
                    return (
                      <button
                        key={city.adcode}
                        type="button"
                        data-testid={`travel-picker-city-${city.adcode}`}
                        disabled={busyKey === city.adcode}
                        onClick={async () => {
                          setBusyKey(city.adcode);
                          try {
                            await onToggleChinaCity(city);
                          } finally {
                            setBusyKey(null);
                          }
                        }}
                        className={`px-3 py-2 rounded-[11px] border text-left text-xs transition flex items-center justify-between gap-2 apple-pressable ${
                          isLit
                            ? 'bg-sky-500/15 border-sky-500/50 text-sky-700 dark:text-sky-300 font-semibold'
                            : 'bg-card border-border/80 text-foreground hover:border-sky-500/40'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="truncate">{city.cityName}</div>
                          {query.trim() && (
                            <div className="text-[10px] text-muted-foreground truncate">
                              {city.provinceName}
                            </div>
                          )}
                        </div>
                        {isLit && <Check className="w-3.5 h-3.5 shrink-0 text-sky-500" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-4">
            {filteredCountries.length === 0 ? (
              <p className="text-center text-xs text-muted-foreground py-12">
                未找到匹配「{query}」的国家或地区
              </p>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                {filteredCountries.map((country) => {
                  const isLit = worldFootprintMarks.get(country.isoCode)?.status === 'visited';
                  const showsChinaCities = country.isoCode === 'CN' && hasChinaCityVisits;
                  const hasVisa = activeVisaIsoCodes.has(country.isoCode);
                  return (
                    <button
                      key={country.isoCode}
                      type="button"
                      data-testid={`travel-picker-country-${country.isoCode}`}
                      title={showsChinaCities ? '查看从中国地图同步的城市' : undefined}
                      disabled={busyKey === country.isoCode}
                      onClick={async () => {
                        setBusyKey(country.isoCode);
                        try {
                          await onToggleWorldCountry(country);
                        } finally {
                          setBusyKey(null);
                        }
                      }}
                      className={`px-3 py-2 rounded-[11px] border text-left text-xs transition flex items-center justify-between gap-2 apple-pressable ${
                        isLit
                          ? 'bg-sky-500/15 border-sky-500/50 text-sky-700 dark:text-sky-300 font-semibold'
                          : hasVisa
                          ? 'bg-amber-500/10 border-amber-500/40 text-foreground hover:border-amber-500/70'
                          : 'bg-card border-border/80 text-foreground hover:border-sky-500/40'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate">{country.nameZh}</div>
                        <div className="text-[10px] text-muted-foreground font-mono flex items-center gap-1">
                          <span>{country.isoCode}</span>
                          <span>· {country.continent}</span>
                          {showsChinaCities && <span>· 城市已同步</span>}
                          {hasVisa && <span className="text-amber-600 dark:text-amber-400">· 签证</span>}
                        </div>
                      </div>
                      {isLit && <Check className="w-3.5 h-3.5 shrink-0 text-sky-500" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <div className="px-5 py-3 border-t border-border/60 flex items-center justify-between text-[11px] text-muted-foreground">
          <span>所有点亮记录实时保存在本机 SQLite 数据库中</span>
          <button
            type="button"
            onClick={onClose}
            className="apple-pressable h-7 px-3.5 rounded-[9px] bg-primary text-primary-foreground text-xs font-medium"
          >
            完成
          </button>
        </div>
      </div>
    </AppleModal>
  );
};
