/** 数字变化时插值更新显示，并按显示精度格式化。 */

import React, { useEffect, useRef } from 'react';
import { gsap, shouldSkipMotion } from './gsapEngine';

interface AppleAnimatedNumberProps {
  value: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  duration?: number;
  className?: string;
  formatter?: (val: number) => string;
}

const integerFormatter = new Intl.NumberFormat('zh-CN');

/**
 * GSAP 驱动的 Apple 丝滑数字滚动组件（支持小数、前后缀与自定义格式化，测试/无障碍环境同步渲染）
 */
export const AppleAnimatedNumber: React.FC<AppleAnimatedNumberProps> = ({
  value,
  decimals = 0,
  prefix = '',
  suffix = '',
  duration = 0.42,
  className = '',
  formatter,
}) => {
  const spanRef = useRef<HTMLSpanElement>(null);
  const prevValueRef = useRef<number>(value);
  const formatterRef = useRef(formatter);

  useEffect(() => {
    formatterRef.current = formatter;
  }, [formatter]);

  const formatVal = (v: number) => {
    if (formatter) return `${prefix}${formatter(v)}${suffix}`;
    const fixed = decimals > 0 ? v.toFixed(decimals) : integerFormatter.format(Math.round(v));
    return `${prefix}${fixed}${suffix}`;
  };

  useEffect(() => {
    const node = spanRef.current;
    if (!node) return;

    const currentValue = prevValueRef.current;
    const startVal = Number.isFinite(currentValue) ? currentValue : 0;
    let paintedText = node.textContent;
    const paint = (number: number) => {
      const customFmt = formatterRef.current;
      const nextText = customFmt
        ? `${prefix}${customFmt(number)}${suffix}`
        : `${prefix}${decimals > 0 ? number.toFixed(decimals) : integerFormatter.format(Math.round(number))}${suffix}`;
      if (nextText !== paintedText) {
        node.textContent = nextText;
        paintedText = nextText;
      }
    };

    if (shouldSkipMotion() || !Number.isFinite(value) || Object.is(currentValue, value)) {
      paint(value);
      prevValueRef.current = value;
      return;
    }

    const proxy = { current: startVal };
    paint(startVal);

    const tween = gsap.to(proxy, {
      current: value,
      duration,
      ease: 'power2.out',
      onUpdate: () => {
        prevValueRef.current = proxy.current;
        paint(proxy.current);
      },
      onComplete: () => {
        paint(value);
        prevValueRef.current = value;
      },
    });

    return () => {
      tween.kill();
    };
  }, [value, decimals, prefix, suffix, duration]);

  return (
    <span ref={spanRef} className={`tabular-nums ${className}`}>
      {formatVal(value)}
    </span>
  );
};
