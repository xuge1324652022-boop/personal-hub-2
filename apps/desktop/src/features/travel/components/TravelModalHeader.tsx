/** 为旅行及证件表单复用标题、说明和关闭按钮。 */

import type { ReactNode } from 'react';
import { X } from 'lucide-react';

interface TravelModalHeaderProps {
  children: ReactNode;
  className: string;
  onClose: () => void;
  closeLabel?: string;
  disabled?: boolean;
}

export function TravelModalHeader({ children, className, onClose, closeLabel = '关闭弹窗', disabled = false }: TravelModalHeaderProps) {
  return (
    <div className={className}>
      {children}
      <button
        type="button"
        disabled={disabled}
        onClick={onClose}
        className="p-1.5 rounded-full text-muted-foreground hover:text-foreground disabled:opacity-40 disabled:pointer-events-none"
        aria-label={closeLabel}
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
