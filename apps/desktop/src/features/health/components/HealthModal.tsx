/** 作为健康表单的共享弹窗容器，承载标题、关闭和内容区域。 */

import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { useDialogEntrance } from '@/design-system';

export function HealthModal({
  title,
  close,
  children,
}: React.PropsWithChildren<{ title: string; close: () => void }>) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = React.useId();

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  useDialogEntrance(ref, { scale: 0.965, y: 10 });

  return (
    <dialog
      ref={ref}
      className="health-dialog"
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <header>
        <h2 id={id}>{title}</h2>
        <button type="button" className="health-button apple-pressable" aria-label="关闭" onClick={close}>
          <X size={16} />
        </button>
      </header>
      {children}
    </dialog>
  );
}
