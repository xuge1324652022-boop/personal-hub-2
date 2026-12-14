/** 在分段选项之间移动选中指示层，并保持选项的交互状态。 */

import React, { useLayoutEffect, useRef } from 'react';
import { APPLE_MOTION, gsap, shouldSkipMotion } from './gsapEngine';

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: string;
  icon?: React.ElementType;
  badge?: number | string;
  testId?: string;
}

interface AppleSlidingSegmentedProps<T extends string = string> {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel?: string;
  className?: string;
  size?: 'sm' | 'md';
}

/**
 * macOS Sequoia 原生弹性胶囊分段控制器（GSAP 驱动高光滑块平滑位移）
 */
export function AppleSlidingSegmented<T extends string = string>({
  options,
  value,
  onChange,
  ariaLabel = '视图切换',
  className = '',
  size = 'md',
}: AppleSlidingSegmentedProps<T>) {
  const rootRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  const hasInitialized = useRef(false);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const pill = pillRef.current;
    if (!root || !pill) return;

    const updatePill = (animate: boolean) => {
      const safeVal =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(value)
          : String(value).replace(/"/g, '\\"');
      const activeBtn = root.querySelector<HTMLElement>(`[data-seg-value="${safeVal}"]`);
      if (!activeBtn) {
        if (shouldSkipMotion()) {
          pill.style.opacity = '0';
        } else {
          gsap.set(pill, { opacity: 0 });
        }
        return;
      }
      const x = activeBtn.offsetLeft;
      const width = activeBtn.offsetWidth;

      if (shouldSkipMotion()) {
        pill.style.transform = `translate3d(${x}px, 0px, 0px)`;
        pill.style.width = `${width}px`;
        pill.style.opacity = '1';
      } else if (!animate) {
        gsap.set(pill, { x, width, opacity: 1 });
      } else {
        gsap.to(pill, {
          x,
          width,
          opacity: 1,
          duration: 0.32,
          ease: APPLE_MOTION.easePill,
          overwrite: 'auto',
        });
      }
    };

    updatePill(hasInitialized.current);
    hasInitialized.current = true;

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => updatePill(false));
      observer.observe(root);
      return () => observer.disconnect();
    }
    return undefined;
  }, [value, options]);

  return (
    <div
      ref={rootRef}
      role="tablist"
      aria-label={ariaLabel}
      className={`apple-segmented-root ${className}`}
    >
      <span ref={pillRef} aria-hidden="true" className="apple-segmented-pill" />
      {options.map((option) => {
        const isSelected = option.value === value;
        const Icon = option.icon;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            data-testid={option.testId}
            data-seg-value={option.value}
            aria-selected={isSelected}
            data-active={isSelected ? 'true' : 'false'}
            onClick={() => onChange(option.value)}
            className={`apple-segmented-btn ${
              size === 'sm' ? 'px-2.5 py-1 text-[12px]' : 'px-3.5 py-1.5 text-[12.5px]'
            }`}
          >
            {Icon && <Icon size={size === 'sm' ? 13 : 14} strokeWidth={1.85} aria-hidden="true" />}
            <span>{option.label}</span>
            {option.badge !== undefined && option.badge !== 0 && (
              <span className="ml-0.5 rounded-full bg-foreground/10 px-1.5 py-0.2 text-[10.5px] font-semibold tabular-nums text-muted-foreground">
                {option.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
