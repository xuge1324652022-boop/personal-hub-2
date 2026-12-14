/** 管理文件拖拽进入、离开、放置和遮罩复位状态。 */

import { type DragEvent, useEffect, useMemo, useRef, useState } from 'react';

function consumeDragEvent(event: DragEvent) {
  event.preventDefault();
  event.stopPropagation();
}

export function useFileDrop(resetKey: string | boolean | null | undefined, { filesOnly = false } = {}) {
  const depth = useRef(0);
  const dragScope = useMemo(() => ({ resetKey }), [resetKey]);
  const [activeScope, setActiveScope] = useState<typeof dragScope | null>(null);
  const isDragOver = activeScope === dragScope;

  useEffect(() => {
    depth.current = 0;
  }, [dragScope]);

  function accepts(event: DragEvent) {
    if (!filesOnly) return true;
    const data = event.dataTransfer;
    return Boolean(data?.files?.length || Array.from(data?.types ?? []).includes('Files'));
  }

  function onDragEnter(event: DragEvent) {
    if (!accepts(event)) return;
    consumeDragEvent(event);
    depth.current++;
    setActiveScope(dragScope);
  }

  function onDragOver(event: DragEvent) {
    if (!accepts(event)) return;
    consumeDragEvent(event);
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    setActiveScope(dragScope);
  }

  function onDragLeave(event: DragEvent) {
    // Some browsers hide DataTransfer metadata on dragleave.
    if (filesOnly && depth.current === 0 && !isDragOver) return;
    consumeDragEvent(event);
    depth.current = Math.max(0, depth.current - 1);
    if (depth.current === 0) setActiveScope(null);
  }

  function resetDrag() {
    depth.current = 0;
    setActiveScope(null);
  }

  function getDropData(event: DragEvent): DataTransfer | null {
    consumeDragEvent(event);
    resetDrag();
    return event.dataTransfer;
  }

  return { isDragOver, onDragEnter, onDragOver, onDragLeave, getDropData, resetDrag };
}
