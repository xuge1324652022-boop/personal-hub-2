/** 编辑密码库条目的表单字段和分类。 */

import React, { useEffect, useMemo, useRef } from 'react';
import {
  AlertCircle,
  AppWindow,
  CreditCard,
  Eye,
  EyeOff,
  Folder,
  Globe,
  KeyRound,
  RefreshCw,
  Sliders,
  Sparkles,
  Star,
  Terminal,
  X,
} from 'lucide-react';
import {
  evaluatePasswordStrength,
  PasswordGeneratorOptions,
} from '../passwordGenerator';
import type { VaultItemCategory, VaultItemSummary } from '../passwordVaultService';
import { APPLE_MOTION, AppleIconBadge, gsap, shouldSkipMotion } from '@/design-system';

export const VAULT_ITEM_CATEGORY_MAP: Record<
  VaultItemCategory,
  { label: string; icon: React.FC<{ className?: string }> }
> = {
  web: { label: '网站服务', icon: Globe },
  app: { label: '桌面软件', icon: AppWindow },
  dev: { label: '开发运维', icon: Terminal },
  finance: { label: '资产金融', icon: CreditCard },
  other: { label: '其他凭据', icon: Folder },
};

export interface VaultItemFormData {
  title: string;
  url: string;
  username: string;
  password: string;
  notes: string;
  category: VaultItemCategory;
  is_favorite: boolean;
}

interface VaultItemModalProps {
  isOpen: boolean;
  editingItem: VaultItemSummary | null;
  emailSuggestions: string[];
  archiveEmailStatus: string;
  isReadingArchiveEmails: boolean;
  onReadArchiveEmails?: () => void;
  formData: VaultItemFormData;
  formError: string | null;
  isSaving: boolean;
  showPasswordInForm: boolean;
  showGeneratorPanel: boolean;
  generatorOpts: PasswordGeneratorOptions;
  onClose: () => void;
  onSave: (e: React.FormEvent) => void;
  onChangeForm: (next: VaultItemFormData) => void;
  onToggleShowPassword: () => void;
  onToggleGenerator: () => void;
  onChangeGeneratorOpts: (next: PasswordGeneratorOptions) => void;
  onQuickGenerate: () => void;
}

export const VaultItemModal: React.FC<VaultItemModalProps> = ({
  isOpen,
  editingItem,
  emailSuggestions,
  archiveEmailStatus,
  isReadingArchiveEmails,
  onReadArchiveEmails,
  formData,
  formError,
  isSaving,
  showPasswordInForm,
  showGeneratorPanel,
  generatorOpts,
  onClose,
  onSave,
  onChangeForm,
  onToggleShowPassword,
  onToggleGenerator,
  onChangeGeneratorOpts,
  onQuickGenerate,
}) => {
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen || !cardRef.current || shouldSkipMotion()) return;
    gsap.fromTo(
      cardRef.current,
      { opacity: 0, scale: 0.95, y: 10 },
      { opacity: 1, scale: 1, y: 0, duration: 0.26, ease: APPLE_MOTION.easePill }
    );
  }, [isOpen]);

  const passwordStrength = useMemo(
    () => evaluatePasswordStrength(formData.password),
    [formData.password]
  );

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/35 backdrop-blur-sm">
      <div
        ref={cardRef}
        className="apple-vibrancy-popover rounded-[22px] w-full max-w-lg p-6 flex flex-col gap-5 max-h-[90vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between border-b border-border/60 pb-3.5">
          <div className="flex items-center gap-2.5">
            <AppleIconBadge
              icon={KeyRound}
              gradient="linear-gradient(180deg, #64D2FF 0%, #0284C7 100%)"
              size="sm"
            />
            <h3 className="font-semibold text-[16px] text-foreground">
              {editingItem ? '编辑安全凭据' : '录入新密码凭据'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="apple-pressable p-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-foreground/[0.06]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {formError && (
          <div className="p-3 rounded-[12px] bg-destructive/10 border border-destructive/25 text-destructive text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{formError}</span>
          </div>
        )}

        <form onSubmit={onSave} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-foreground mb-1">
              网站或应用名称 <span className="text-destructive">*</span>
            </label>
            <input
              type="text"
              required
              placeholder="例如：GitHub、Google、内网系统"
              value={formData.title}
              onChange={(e) => onChangeForm({ ...formData, title: e.target.value })}
              className="w-full px-3 py-2 rounded-[10px] border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-primary/35 transition"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-foreground mb-1.5">凭据分类</label>
            <div className="grid grid-cols-5 gap-2">
              {(['web', 'app', 'dev', 'finance', 'other'] as VaultItemCategory[]).map((cat) => {
                const info = VAULT_ITEM_CATEGORY_MAP[cat];
                const IconComp = info.icon;
                const isSelected = formData.category === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => onChangeForm({ ...formData, category: cat })}
                    className={`apple-pressable flex flex-col items-center gap-1 p-2 rounded-[10px] border text-xs font-medium transition ${
                      isSelected
                        ? 'bg-primary/12 border-primary text-primary font-semibold'
                        : 'border-border/70 bg-background/60 text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <IconComp className="w-4 h-4" />
                    <span>{info.label.slice(0, 2)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-foreground mb-1">登录地址 (URL)</label>
            <input
              type="text"
              placeholder="例如：https://github.com/login"
              value={formData.url}
              onChange={(e) => onChangeForm({ ...formData, url: e.target.value })}
              className="w-full px-3 py-2 rounded-[10px] border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-primary/35 transition"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-foreground mb-1">
              账号或用户名
            </label>
            <input
              type="text"
              placeholder="例如：user@example.com 或 admin"
              value={formData.username}
              onChange={(e) => onChangeForm({ ...formData, username: e.target.value })}
              className="w-full px-3 py-2 rounded-[10px] border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-primary/35 transition"
            />
            {onReadArchiveEmails && (
              <button type="button" onClick={onReadArchiveEmails} disabled={isReadingArchiveEmails}
                className="mt-2 text-[13px] text-primary hover:underline disabled:opacity-60">
                {isReadingArchiveEmails ? '正在读取备录…' : '从原文备录查找 163 / Gmail'}
              </button>
            )}
            {archiveEmailStatus && <p role="status" className="mt-1 text-xs text-muted-foreground">{archiveEmailStatus}</p>}
            {emailSuggestions.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-xs text-muted-foreground">已有邮箱</span>
                {emailSuggestions.map(email => (
                  <button key={email} type="button" title={email}
                    onClick={() => onChangeForm({ ...formData, username: email })}
                    className="max-w-full truncate rounded-lg border border-border bg-background px-2 py-1 text-xs hover:border-primary/50 hover:text-primary">
                    {email}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-semibold text-foreground">
                密码 <span className="text-destructive">*</span>
              </label>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={onToggleGenerator}
                  className="text-xs font-medium text-primary hover:underline inline-flex items-center gap-1"
                >
                  <Sliders className="w-3 h-3" />
                  {showGeneratorPanel ? '收起生成器' : '自定义生成器'}
                </button>
                <button
                  type="button"
                  onClick={onQuickGenerate}
                  className="text-xs font-semibold text-primary hover:opacity-80 inline-flex items-center gap-1"
                  title="一键随机生成强密码"
                >
                  <Sparkles className="w-3 h-3" />
                  一键生成
                </button>
              </div>
            </div>

            <div className="relative">
              <input
                type={showPasswordInForm ? 'text' : 'password'}
                required
                placeholder="可手动输入、粘贴或使用右上角生成"
                value={formData.password}
                onChange={(e) => onChangeForm({ ...formData, password: e.target.value })}
                className="w-full px-3 py-2 pr-10 rounded-[10px] border border-border bg-background text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/35 transition"
              />
              <button
                type="button"
                onClick={onToggleShowPassword}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                {showPasswordInForm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            {formData.password && (
              <div className="mt-2 space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-muted-foreground">强度评估:</span>
                  <span className="font-semibold text-foreground">
                    {passwordStrength.label} ({passwordStrength.score}分)
                  </span>
                </div>
                <div className="h-1.5 w-full bg-foreground/[0.08] rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-300 ${passwordStrength.color}`}
                    style={{ width: `${passwordStrength.score}%` }}
                  />
                </div>
              </div>
            )}

            {showGeneratorPanel && (
              <div className="mt-3 p-3.5 rounded-[14px] border border-border/70 bg-foreground/[0.03] space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-foreground">
                    生成长度: {generatorOpts.length} 位
                  </span>
                  <input
                    type="range"
                    min="8"
                    max="36"
                    value={generatorOpts.length}
                    onChange={(e) =>
                      onChangeGeneratorOpts({ ...generatorOpts, length: Number(e.target.value) })
                    }
                    className="w-32 accent-primary"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2 text-muted-foreground">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={generatorOpts.includeUppercase}
                      onChange={(e) =>
                        onChangeGeneratorOpts({
                          ...generatorOpts,
                          includeUppercase: e.target.checked,
                        })
                      }
                      className="rounded text-primary"
                    />
                    大写字母 (A-Z)
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={generatorOpts.includeLowercase}
                      onChange={(e) =>
                        onChangeGeneratorOpts({
                          ...generatorOpts,
                          includeLowercase: e.target.checked,
                        })
                      }
                      className="rounded text-primary"
                    />
                    小写字母 (a-z)
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={generatorOpts.includeNumbers}
                      onChange={(e) =>
                        onChangeGeneratorOpts({
                          ...generatorOpts,
                          includeNumbers: e.target.checked,
                        })
                      }
                      className="rounded text-primary"
                    />
                    数字 (0-9)
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={generatorOpts.includeSymbols}
                      onChange={(e) =>
                        onChangeGeneratorOpts({
                          ...generatorOpts,
                          includeSymbols: e.target.checked,
                        })
                      }
                      className="rounded text-primary"
                    />
                    特殊符号 (!@#$)
                  </label>
                </div>

                <div className="pt-2 border-t border-border/60 flex justify-end">
                  <button
                    type="button"
                    onClick={onQuickGenerate}
                    className="apple-pressable px-3 py-1.5 rounded-[9px] bg-primary text-primary-foreground font-semibold flex items-center gap-1"
                  >
                    <RefreshCw className="w-3 h-3" />
                    应用并填充
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="is_favorite_checkbox"
              checked={formData.is_favorite}
              onChange={(e) => onChangeForm({ ...formData, is_favorite: e.target.checked })}
              className="rounded text-primary focus:ring-primary"
            />
            <label
              htmlFor="is_favorite_checkbox"
              className="text-xs font-medium text-foreground flex items-center gap-1 cursor-pointer"
            >
              <Star
                className={`w-3.5 h-3.5 ${
                  formData.is_favorite ? 'text-amber-500 fill-amber-500' : 'text-muted-foreground'
                }`}
              />
              设为常用收藏（在列表中优先置顶显示）
            </label>
          </div>

          <div>
            <label className="block text-xs font-semibold text-foreground mb-1">备注 (选填)</label>
            <textarea
              rows={2}
              placeholder="例如：绑定手机、安全问题提示等（绝不要在此输入密码明文）"
              value={formData.notes}
              onChange={(e) => onChangeForm({ ...formData, notes: e.target.value })}
              className="w-full px-3 py-2 rounded-[10px] border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-primary/35 transition"
            />
          </div>

          <div className="pt-3.5 border-t border-border/60 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="apple-pressable px-4 py-1.5 rounded-[10px] border border-border text-muted-foreground hover:text-foreground text-xs font-medium transition"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="apple-pressable px-5 py-1.5 rounded-[10px] bg-primary text-primary-foreground font-semibold text-xs shadow-sm transition flex items-center gap-1.5 disabled:opacity-50"
            >
              {isSaving && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
              {editingItem ? '保存修改' : '保存密码'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
