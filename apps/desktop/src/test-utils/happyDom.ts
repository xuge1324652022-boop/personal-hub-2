/** 为组件测试安装与恢复 Happy DOM 环境。 */

import { GlobalWindow } from 'happy-dom';

interface HappyDomOptions {
  width?: number;
  height?: number;
  url?: string;
  localStorage?: boolean;
}

export function installHappyDom({
  width,
  height,
  url = 'http://localhost:5173',
  localStorage = false,
}: HappyDomOptions = {}) {
  const window = new GlobalWindow({ url });
  Object.assign(globalThis, {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    HTMLFormElement: window.HTMLFormElement,
    HTMLInputElement: window.HTMLInputElement,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
    HTMLSelectElement: window.HTMLSelectElement,
    HTMLButtonElement: window.HTMLButtonElement,
    Event: window.Event,
    CustomEvent: window.CustomEvent,
    InputEvent: window.InputEvent,
    PopStateEvent: window.PopStateEvent,
    KeyboardEvent: window.KeyboardEvent,
    MouseEvent: window.MouseEvent,
    File: window.File,
    Blob: window.Blob,
    FileReader: window.FileReader,
    DataTransfer: window.DataTransfer,
    customElements: window.customElements,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  if (!window.HTMLElement.prototype.scrollIntoView) {
    window.HTMLElement.prototype.scrollIntoView = () => {};
  }
  if (localStorage) {
    Object.assign(globalThis, { localStorage: window.localStorage });
  }
  if (width !== undefined) {
    window.innerWidth = width;
    Object.assign(globalThis, { innerWidth: width });
  }
  if (height !== undefined) {
    window.innerHeight = height;
    Object.assign(globalThis, { innerHeight: height });
  }
  return window;
}
