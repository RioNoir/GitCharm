import { useRef, useCallback } from 'react';

/**
 * Drag-to-resize hook for a panel adjacent to a resize handle.
 * Returns a callback ref to attach to the panel and a mousedown handler for the handle.
 *
 * There is no fixed maximum: the panel can grow until the flexible siblings in the
 * same flex row or column (the ones with flex-grow > 0) reach their CSS min-width or
 * min-height, so on wide screens every panel can be pushed to one side. The panel itself
 * is laid out as `flex: 0 1 <size>` with a minimum of `min`, so when there is less room
 * it shrinks down to `min` instead of being clipped, and gets its size back when there is more.
 *
 * @param direction  'right' = dragging handle resizes the panel on its left
 *                   'left'  = dragging handle resizes the panel on its right
 *                   'up'    = dragging handle resizes the panel below it
 * @param initial    Initial pixel width, or height for 'up'
 * @param min        Minimum pixel width, or height for 'up'
 */
export function useResize(
  direction: 'right' | 'left' | 'up',
  initial: number,
  min: number,
) {
  const elRef = useRef<HTMLDivElement | null>(null);
  const sizeRef = useRef(initial);
  const axis: Axis = direction === 'up' ? 'height' : 'width';

  // Apply the current size whenever the panel mounts, so a panel that is unmounted
  // and mounted again (e.g. the commit detail) keeps the size the user dragged it to.
  const panelRef = useCallback((el: HTMLDivElement | null) => {
    elRef.current = el;
    if (el) applySize(el, axis, sizeRef.current, min);
  }, [axis, min]);

  const onMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const panel = elRef.current;
    if (!panel) return;
    const pointer = (ev: MouseEvent | React.MouseEvent) => axis === 'height' ? ev.clientY : ev.clientX;
    const start = pointer(e);
    const startSize = axis === 'height' ? panel.offsetHeight : panel.offsetWidth;
    const max = Math.max(startSize, maxSize(panel, axis));

    const onMove = (ev: MouseEvent) => {
      const delta = direction === 'right' ? pointer(ev) - start : start - pointer(ev);
      const next = Math.min(max, Math.max(min, startSize + delta));
      sizeRef.current = next;
      if (elRef.current) applySize(elRef.current, axis, next, min);
    };

    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    document.body.style.cursor = axis === 'height' ? 'row-resize' : 'col-resize';
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, [direction, axis, min]);

  return { panelRef, onMouseDown };
}

type Axis = 'width' | 'height';

function applySize(el: HTMLDivElement, axis: Axis, size: number, min: number) {
  el.style[axis] = `${size}px`;
  el.style.flex = `0 1 ${size}px`;
  if (axis === 'height') el.style.minHeight = `${min}px`;
  else el.style.minWidth = `${min}px`;
}

/** Largest the panel can get: the parent's size minus the fixed siblings and the minimum size of the flexible ones. */
function maxSize(panel: HTMLElement, axis: Axis): number {
  const parent = panel.parentElement;
  if (!parent) return Infinity;
  let taken = 0;
  for (const sibling of Array.from(parent.children)) {
    if (sibling === panel || !(sibling instanceof HTMLElement)) continue;
    const style = getComputedStyle(sibling);
    if (style.display === 'none' || style.position === 'absolute' || style.position === 'fixed') continue;
    const minimum = axis === 'height' ? style.minHeight : style.minWidth;
    const size = axis === 'height' ? sibling.offsetHeight : sibling.offsetWidth;
    taken += parseFloat(style.flexGrow) > 0 ? parseFloat(minimum) || 0 : size;
  }
  return (axis === 'height' ? parent.clientHeight : parent.clientWidth) - taken;
}
