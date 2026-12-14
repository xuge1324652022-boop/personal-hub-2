import { useLayoutEffect, useRef } from 'react';

export function SidebarResize({ panel }: { panel: 'workspace' | 'chat' }) {
  const handle = useRef<HTMLDivElement>(null);
  const label = panel === 'workspace' ? '工作台侧栏' : 'AI 对话栏';
  useLayoutEffect(() => {
    const el = handle.current!;
    const sidebar = el.parentElement!;
    const host = sidebar.parentElement!;
    const key = 'personal-hub:sidebar-width:' + panel;
    const main = panel === 'workspace';
    const min = main ? 184 : 168;
    let preferred = 0;
    let max = 400;
    try { preferred = Number(localStorage.getItem(key)) || 0; } catch { /* storage disabled */ }
    function render() {
      const available = host.clientWidth;
      const reserve = main ? (available > 980 ? 680 : 360) : window.innerWidth > 980 ? 440 : 28;
      max = Math.max(min, Math.min(main ? 400 : 420, available - reserve));
      const initial = main ? 244 : Math.max(194, Math.min(248, window.innerWidth * 0.17));
      const width = Math.round(Math.max(min, Math.min(max, preferred || initial)));
      sidebar.style.setProperty('--panel-width', width + 'px');
      el.setAttribute('aria-valuemax', String(max));
      el.setAttribute('aria-valuenow', String(width));
    }
    function save() {
      try {
        if (preferred) localStorage.setItem(key, String(preferred));
        else localStorage.removeItem(key);
      } catch { /* still usable without persistence */ }
    }
    let drag: { id: number; x: number; width: number } | null = null;
    function start(e: PointerEvent) {
      if (e.button !== 0 || drag) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, x: e.clientX, width: sidebar.offsetWidth };
      el.classList.add('dragging');
    }
    function move(e: PointerEvent) {
      if (!drag || drag.id !== e.pointerId) return;
      preferred = Math.max(min, Math.min(max, drag.width + e.clientX - drag.x));
      render();
    }
    function finish(e: PointerEvent) {
      if (!drag || drag.id !== e.pointerId) return;
      drag = null;
      el.classList.remove('dragging');
      save();
    }
    function reset() { preferred = 0; render(); save(); }
    function keyboard(e: KeyboardEvent) {
      if (e.key === 'Enter') return reset();
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      preferred = Math.max(min, Math.min(max, sidebar.offsetWidth + (e.key === 'ArrowLeft' ? -12 : 12)));
      render();
      save();
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(render);
    observer?.observe(host);
    render();
    el.addEventListener('pointerdown', start);
    el.addEventListener('pointermove', move);
    el.addEventListener('lostpointercapture', finish);
    el.addEventListener('dblclick', reset);
    el.addEventListener('keydown', keyboard);
    window.addEventListener('resize', render);
    return () => {
      observer?.disconnect();
      el.removeEventListener('pointerdown', start);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('lostpointercapture', finish);
      el.removeEventListener('dblclick', reset);
      el.removeEventListener('keydown', keyboard);
      window.removeEventListener('resize', render);
    };
  }, [panel]);
  return <div ref={handle} className="ph-width-grip" tabIndex={0} role="separator"
    aria-orientation="vertical" aria-label={label + '宽度'} aria-valuemin={panel === 'workspace' ? 184 : 168}
    title={'拖动调整' + label + '宽度，双击恢复默认'} />;
}
