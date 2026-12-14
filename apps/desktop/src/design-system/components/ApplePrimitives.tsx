/** 提供共享的按钮、卡片及输入等基础控件，统一布局与反馈样式。 */

import React from 'react';

interface AppleIconBadgeProps {
  icon: React.ElementType;
  /** 渐变色或纯色 CSS 字符串，例如 linear-gradient(180deg, #32ADE6 0%, #007AFF 100%) */
  gradient?: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const BADGE_SIZE = {
  sm: { box: 'w-6 h-6', icon: 13.5 },
  md: { box: 'w-8 h-8', icon: 16.5 },
  lg: { box: 'w-10 h-10', icon: 20 },
} as const;

/**
 * macOS Sequoia 系统偏好设置同款超椭圆彩色渐变图标徽标
 */
export const AppleIconBadge: React.FC<AppleIconBadgeProps> = ({
  icon: Icon,
  gradient = 'linear-gradient(180deg, #3898FF 0%, #007AFF 100%)',
  size = 'md',
  className = '',
}) => {
  const dim = BADGE_SIZE[size];
  return (
    <span
      className={`apple-icon-squircle ${dim.box} ${className}`}
      style={{ background: gradient }}
      aria-hidden="true"
    >
      <Icon size={dim.icon} strokeWidth={2} />
    </span>
  );
};

interface ApplePageHeaderProps {
  title: string;
  subtitle?: React.ReactNode;
  eyebrow?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}

/**
 * 统一的 Apple 级页面大标题头部（清晰留白 + 右侧工具簇对齐）
 */
export const ApplePageHeader: React.FC<ApplePageHeaderProps> = ({
  title,
  subtitle,
  eyebrow,
  actions,
  className = '',
}) => {
  return (
    <header
      data-gsap-item
      className={`reader-masthead flex flex-wrap items-end justify-between gap-x-6 gap-y-3 pt-1 pb-2 ${className}`}
    >
      <div className="min-w-0">
        {eyebrow && (
          <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground">
            {eyebrow}
          </div>
        )}
        <h1 className="text-[clamp(26px,2.5vw,34px)] font-bold tracking-[-0.032em] text-foreground leading-[1.15]">
          {title}
        </h1>
        {subtitle && (
          <p className="mt-1.5 text-[13.5px] text-muted-foreground leading-relaxed max-w-2xl">
            {subtitle}
          </p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
    </header>
  );
};

interface AppleBentoCardProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
  interactive?: boolean;
  padding?: 'none' | 'sm' | 'md' | 'lg';
  as?: 'div' | 'section' | 'article';
  testId?: string;
}

const PADDING_MAP = {
  none: '',
  sm: 'p-4',
  md: 'p-5 sm:p-6',
  lg: 'p-6 sm:p-7',
} as const;

/**
 * macOS Sequoia 同心圆角 Bento 容器卡片（支持微高光描边与悬浮升起阴影）
 */
export const AppleBentoCard: React.FC<AppleBentoCardProps> = ({
  children,
  interactive = false,
  padding = 'md',
  as: Tag = 'div',
  testId,
  className = '',
  ...rest
}) => {
  return (
    <Tag
      data-gsap-item
      data-testid={testId}
      className={`apple-bento-card ${interactive ? 'apple-bento-interactive apple-pressable' : ''} ${
        PADDING_MAP[padding]
      } ${className}`}
      {...rest}
    >
      {children}
    </Tag>
  );
};

interface AppleSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel: string;
  testId?: string;
}

/**
 * Apple 原生胶囊拨杆开关
 */
export const AppleSwitch: React.FC<AppleSwitchProps> = ({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
  testId,
}) => {
  return (
    <button
      type="button"
      role="switch"
      data-testid={testId}
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      className="apple-switch"
    >
      <span className="apple-switch-thumb" />
    </button>
  );
};
