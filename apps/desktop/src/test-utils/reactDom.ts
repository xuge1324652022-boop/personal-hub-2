/** 提供 React 测试中输入模拟和异步渲染等待工具。 */

import { setTimeout as wait } from 'node:timers/promises';
import { act, createElement, type ComponentType } from 'react';

type FormControl = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

interface SetReactControlValueOptions {
  forceChange?: boolean;
  changeOnly?: boolean;
}

export function setReactControlValue(
  control: FormControl,
  value: string,
  { forceChange = false, changeOnly = false }: SetReactControlValueOptions = {}
): void {
  const previousValue = control.value;
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), 'value')?.set;
  if (setter) {
    setter.call(control, value);
  } else {
    control.value = value;
  }

  const trackedControl = control as FormControl & { _valueTracker?: { setValue(value: string): void } };
  // React compares the native value with its tracked value before dispatching onChange.
  const trackedValue = forceChange && previousValue === value
    ? (value === '' ? '__prev__' : '')
    : previousValue;
  trackedControl._valueTracker?.setValue(trackedValue);

  const EventConstructor = control.ownerDocument.defaultView?.Event ?? Event;
  if (!changeOnly) {
    control.dispatchEvent(new EventConstructor('input', { bubbles: true }));
  }
  control.dispatchEvent(new EventConstructor('change', { bubbles: true }));
}

export function createReactFlusher(defaultDelayMs: number) {
  return async (delayMs = defaultDelayMs): Promise<void> => {
    await act(async () => {
      await wait(delayMs);
    });
  };
}

export async function createRouterRenderer(Page: ComponentType, route: string) {
  const { createRoot } = await import('react-dom/client');
  const { MemoryRouter } = await import('react-router-dom');
  return (container: HTMLElement) => {
    const root = createRoot(container);
    act(() => {
      root.render(createElement(MemoryRouter, { initialEntries: [route] }, createElement(Page)));
    });
    return {
      unmount() {
        act(() => root.unmount());
      },
    };
  };
}
