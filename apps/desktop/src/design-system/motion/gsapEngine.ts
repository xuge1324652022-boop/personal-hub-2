/** 在设计系统内集中加载和配置 GSAP。 */

import gsap from 'gsap';
import { useGSAP } from '@gsap/react';
import type { RefObject } from 'react';

gsap.registerPlugin(useGSAP);

/**
 * Apple HIG 标准阻尼缓动与时长配置（300–420ms 丝滑不拖沓）
 */
export const APPLE_MOTION = {
  easeOut: 'power3.out',
  easePill: 'expo.out',
  easeSpring: 'back.out(1.25)',
  durationFast: 0.24,
  durationBase: 0.36,
  durationSlow: 0.42,
  staggerTight: 0.038,
  staggerBase: 0.048,
} as const;

/**
 * 检测当前环境是否应跳过复杂动画（系统开启减少动态效果，或处于无窗口/单测 DOM 环境）
 */
export function shouldSkipMotion(): boolean {
  if (typeof window === 'undefined') return true;
  // HappyDOM / JSDOM / Node 单测环境中跳过异步补间，确保同步 DOM 断言 100% 稳定
  const winUa = window.navigator?.userAgent || '';
  const globalUa = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  if (/HappyDOM|jsdom|Node\.js/i.test(winUa) || /HappyDOM|jsdom|Node\.js/i.test(globalUa)) {
    return true;
  }
  if (typeof window.matchMedia === 'function') {
    try {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      return false;
    }
  }
  return false;
}

export function useDialogEntrance(ref: RefObject<HTMLElement>, from: { scale: number; y: number }) {
  useGSAP(() => {
    if (!ref.current || shouldSkipMotion()) return;
    gsap.fromTo(ref.current, { opacity: 0, ...from }, {
      opacity: 1,
      scale: 1,
      y: 0,
      duration: 0.28,
      ease: APPLE_MOTION.easeOut,
      clearProps: 'transform,opacity,scale',
    });
  }, { scope: ref });
}

export { gsap, useGSAP };
