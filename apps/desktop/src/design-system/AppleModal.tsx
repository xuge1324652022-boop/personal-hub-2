/** 管理多弹窗的遮罩、滚动锁、关闭限制及键盘焦点。 */

import { useEffect, useRef, type ReactNode } from 'react';

interface ModalStackEntry {
  element: HTMLDivElement;
  onClose: () => void;
  dismissible: boolean;
}

// 多层弹窗共用滚动锁并由栈顶处理键盘事件，防止背景弹窗收到同一次操作。
const modalStack: ModalStackEntry[] = [];
let unlockedOverflow = '';
const focusableSelector = [
  'a[href]', 'button:not(:disabled)', 'input:not(:disabled)', 'select:not(:disabled)',
  'textarea:not(:disabled)', '[tabindex]:not([tabindex="-1"])',
].join(',');

interface AppleModalProps {
  children: ReactNode;
  'data-testid': string;
  label: string;
  onClose: () => void;
  dismissOnBackdrop?: boolean;
  dismissible?: boolean;
  backdropClassName?: string;
}

export function AppleModal({
  children,
  'data-testid': testId,
  label,
  onClose,
  dismissOnBackdrop = true,
  dismissible = true,
  backdropClassName = 'bg-black/50',
}: AppleModalProps) {
  const element = useRef<HTMLDivElement>(null);
  const entryRef = useRef<ModalStackEntry | null>(null);

  useEffect(() => {
    if (entryRef.current) {
      entryRef.current.onClose = onClose;
      entryRef.current.dismissible = dismissible;
    }
  }, [onClose, dismissible]);

  useEffect(() => {
    const modal = element.current;
    if (!modal) return;
    const previous = document.activeElement;
    const entry: ModalStackEntry = { element: modal, onClose, dismissible };
    entryRef.current = entry;

    if (modalStack.length === 0) {
      unlockedOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    modalStack.push(entry);

    if (!modal.contains(previous)) modal.focus({ preventScroll: true });

    // 把 Tab 限制在当前弹窗可用控件内，表单保存期间仍保留焦点约束。
    const handleDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (modalStack[modalStack.length - 1] !== entry) return;

      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        if (entry.dismissible) entry.onClose();
        return;
      }
      if (event.key !== 'Tab') return;

      const controls = Array.from(modal.querySelectorAll<HTMLElement>(focusableSelector))
        .filter((control) => control.tabIndex >= 0 && control.getClientRects().length > 0);
      const first = controls[0];
      const last = controls.at(-1);
      const focused = document.activeElement;
      if (!first || !last) {
        event.preventDefault();
        modal.focus({ preventScroll: true });
      } else if (
        !modal.contains(focused) ||
        focused === modal ||
        focused === (event.shiftKey ? first : last)
      ) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };

    document.addEventListener('keydown', handleDocumentKeyDown);
    return () => {
      document.removeEventListener('keydown', handleDocumentKeyDown);
      const wasTop = modalStack[modalStack.length - 1] === entry;
      const idx = modalStack.lastIndexOf(entry);
      if (idx >= 0) modalStack.splice(idx, 1);
      entryRef.current = null;
      if (modalStack.length === 0) {
        document.body.style.overflow = unlockedOverflow;
      }
      if (wasTop && previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
    // 仅在挂载/卸载时维护弹窗栈与全局键盘监听，动态回调经 entryRef 同步
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      ref={element}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      tabIndex={-1}
      data-testid={testId}
      className={`apple-modal-backdrop-in fixed inset-0 z-50 flex items-center justify-center backdrop-blur-sm p-4 outline-none ${backdropClassName}`}
      onClick={(event) => {
        if (dismissible && dismissOnBackdrop && event.target === event.currentTarget) onClose();
      }}
    >
      {children}
    </div>
  );
}
