import React, { useRef, useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { LaidOutCommit, GraphLayout } from '../utils/graphLayout';
import { GraphOverlay, CommitDot, laneX } from './CommitGraph';
import { ROW_HEIGHT, LANE_WIDTH, getRowMaxX } from '../utils/graphLayout';
import type { BranchInfo, RepoMeta } from '../../shared/types';
import { isPrimaryBranch } from '../../shared/branchUtils';
import { BranchContextMenu, BranchMenuPopup } from './BranchSidebar';
import { RefBadge, getBadgeBranches } from './RefBadge';
import { groupRefs, branchColor, tagColor, headColor } from '../utils/refs';
import type { RefGroup } from '../utils/refs';
import { Codicon } from '../../shared/Codicon';
import { getVsCodeApi } from '../../shared/vscodeApi';
import type { LogToHostMsg, LogColumns } from '../../../host/types/messages';
import { selectionGroups } from '../utils/commitSelection';
import { AuthorAvatar } from '../../shared/AuthorAvatar';
import { forgeSha } from '../../shared/avatars';
import { formatDateTime, formatDateOnly, formatDateCompact } from '../../shared/dateUtils';
import * as l10n from '@vscode/l10n';
import { plural } from '../../shared/l10n';
import { isImeComposing } from '../../shared/ime';
import { CompareVennIcon } from './CompareVennIcon';
import { showMessage } from '../../shared/gitmojiDisplay';


interface Props {
  layout: GraphLayout;
  selectedHash: string | null;
  repoColors: Record<string, string>;
  repos: RepoMeta[];
  branches: BranchInfo[];
  activeRepoId?: string | null;
  currentBranchByRepo: Record<string, string>;
  headHashByRepo: Record<string, string>;
  onSelect: (commit: LaidOutCommit) => void;
  onMultiSelectionChange?: (commits: LaidOutCommit[]) => void;
  onLoadMore: () => void;
  hasMore: boolean;
  storeHasMore: boolean;
  loading: boolean;
  backgroundLoading?: boolean;
  scrollTarget?: { hash: string; repoId: string } | null;
  onScrollTargetHandled?: () => void;
  aiEnabled?: boolean;
  themeVersion?: number;
  activeProfile?: { name: string; gitName: string; gitEmail: string; builtIn?: 'local' | 'global' };
  /** Replaces the default "No commits yet" message, e.g. for an empty compare range. */
  emptyState?: { title: string; subtitle?: string };
  /** Set in a compare of both sides: the refs a commit's `compareSide` stands for. */
  compareSideLabels?: { target: string; base: string };
  /** Leave the date column out whatever the width (the hover popover still shows it). */
  hideDate?: boolean;
  /** What each row shows besides the graph and the message (the gitcharm.gitLog.show* settings). */
  columns?: LogColumns;
  /** Set when the list stops at gitcharm.graphMaxCommits though git has more: that number. */
  commitLimitReached?: number | null;
}

interface RepoBlock {
  repoId: string;
  name: string;
  color: string;
  startRow: number;
  rowCount: number;
}

const ALL_COLUMNS: LogColumns = { author: true, avatar: true, date: true, hash: true, refs: true };

const REPO_LABEL_WIDTH = 6;
const REPO_LABEL_WIDTH_EXPANDED = 110;
/** Visual gap painted between repo blocks in multi-repo view. Purely cosmetic — an
 * overlay drawn over the row boundary, not a real gap in row height/virtualization. */
const BLOCK_GAP = 4;

function generateId() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

// Suppresses hover handling for a brief window after a keyboard-driven scroll. Comparing the
// cursor's exact coordinates isn't reliable here: arrowing down snaps the new row to the
// bottom edge of the viewport, which is exactly where a user holding the down arrow tends to
// rest the mouse — so ordinary hardware jitter reads as "real" movement and defeats a
// position check. A short timed suppression window sidesteps that: any hover event that
// fires immediately after a scroll-into-view is almost certainly the scroll sliding a row
// under the pointer, not the user choosing to hover it.
let suppressHoverUntil = 0;
function suppressHoverBriefly(): void {
  suppressHoverUntil = Date.now() + 150;
}
function isHoverSuppressed(): boolean {
  return Date.now() < suppressHoverUntil;
}

const BG_ANIM_STYLE = `
@keyframes gitcharm-bg-load {
  0%   { transform: translateX(-100%); }
  50%  { transform: translateX(150%); }
  100% { transform: translateX(150%); }
}
@keyframes gitcharm-skeleton-pulse {
  0%, 100% { opacity: 1; }
  50%       { opacity: 0.4; }
}
.gitcharm-commit-list:focus-visible {
  outline: 1px solid var(--vscode-focusBorder);
  outline-offset: -1px;
}
`;

function CommitSkeleton() {
  const rows = Math.ceil(window.innerHeight / ROW_HEIGHT) + 2;
  return (
    <div style={skeletonStyles.container}>
      <style>{BG_ANIM_STYLE}</style>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} style={skeletonStyles.row(i, rows)}>
          <div style={skeletonStyles.graph} />
          <div style={skeletonStyles.message(i)} />
          <div style={skeletonStyles.meta} />
        </div>
      ))}
    </div>
  );
}

export interface ScrollAnchor {
  /** Index the anchor commit occupied in `list`. */
  index: number;
  hash: string;
  /** Pixels the anchor row was scrolled past, i.e. scrollTop - index * ROW_HEIGHT. */
  offset: number;
  /** The array the anchor was captured from, for walking to predecessors. */
  list: ReadonlyArray<{ hash: string }>;
}

/**
 * Work out where a captured scroll anchor lives in a freshly swapped-in commit
 * list, so the viewport can be put back over the same commit.
 *
 * Returns null when no scrolling is needed — which is the common case, and is
 * reached in O(1).
 *
 * Ordered by how often each case actually happens:
 *  1. Same array, or anchor still at its old index (every append, and every
 *     refresh that changed nothing above the viewport) — no work.
 *  2. Anchor shifted a little, because a few commits arrived at the top —
 *     found by probing outward from the old index.
 *  3. Anchor shifted a lot, or vanished (amend, rebase, branch switch) — one
 *     hash->index map, then the anchor, then its predecessors walking toward
 *     HEAD, so the user stays in the same neighbourhood of history.
 *  4. Nothing that was on screen survived — go to the top.
 */
export function resolveAnchor(
  a: ScrollAnchor,
  commits: ReadonlyArray<{ hash: string }>,
): { index: number; offset: number } | null {
  if (commits.length === 0) return null;
  if (a.list === commits) return null;
  if (commits[a.index]?.hash === a.hash) return null;

  for (let d = 1; d <= ANCHOR_PROBE; d++) {
    if (commits[a.index + d]?.hash === a.hash) return { index: a.index + d, offset: a.offset };
    if (commits[a.index - d]?.hash === a.hash) return { index: a.index - d, offset: a.offset };
  }

  const pos = new Map<string, number>();
  for (let i = 0; i < commits.length; i++) pos.set(commits[i].hash, i);

  const found = pos.get(a.hash);
  if (found !== undefined) return { index: found, offset: a.offset };

  for (let i = a.index - 1; i >= 0; i--) {
    const p = pos.get(a.list[i].hash);
    if (p !== undefined) return { index: p, offset: a.offset };
  }

  return { index: 0, offset: 0 };
}

/**
 * How far to probe either side of the old index before falling back to a map.
 * A refresh normally only prepends the commits that landed since the last one,
 * so the anchor is almost always within a row or two of where it was.
 */
const ANCHOR_PROBE = 32;

const SKELETON_MIN_MS = 400;

// Shift+dragging within this many px of the list's top/bottom edge scrolls it, this many px a frame
const DRAG_SCROLL_EDGE = 24;
const DRAG_SCROLL_STEP = 8;

/** Identifies a row across repos — the same hash can show up in several. */
const commitKey = (c: { hash: string; repoId: string }) => `${c.hash}:${c.repoId}`;

export function CommitList({ layout, selectedHash, repoColors: _repoColors, repos, branches, activeRepoId, currentBranchByRepo, headHashByRepo, onSelect, onMultiSelectionChange, onLoadMore, hasMore, storeHasMore, loading, backgroundLoading, scrollTarget, onScrollTargetHandled, aiEnabled, activeProfile, emptyState, compareSideLabels, hideDate, columns = ALL_COLUMNS, commitLimitReached }: Props) {
  const { commits, segments, refColors } = layout;

  // graphWidth is stable: it only grows, never shrinks, so adding new commits
  // doesn't cause the existing rows to shift right.
  const graphWidthRef = useRef(0);
  const graphWidth = Math.max(graphWidthRef.current, layout.totalCols * LANE_WIDTH + 4);
  graphWidthRef.current = graphWidth;

  const parentRef = useRef<HTMLDivElement>(null);
  // Start as true — skeleton is always shown until commits arrive (handles first load correctly)
  const [showSkeleton, setShowSkeleton] = useState(true);
  const skeletonTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shownSinceRef = useRef<number | null>(null);

  useEffect(() => {
    if (commits.length === 0 && (repos.length === 0 || !storeHasMore)) {
      // No repos, or server confirmed no commits (isLast=true with empty batch) — exit skeleton immediately
      if (skeletonTimerRef.current) clearTimeout(skeletonTimerRef.current);
      setShowSkeleton(false);
      return;
    }
    if (commits.length === 0) {
      // Reset: show skeleton again (e.g. on reload/refresh)
      if (skeletonTimerRef.current) clearTimeout(skeletonTimerRef.current);
      setShowSkeleton(true);
      shownSinceRef.current = Date.now();
    } else if (showSkeleton) {
      // Commits arrived — hide skeleton, but respect the minimum display time
      const elapsed = shownSinceRef.current ? Date.now() - shownSinceRef.current : SKELETON_MIN_MS;
      const remaining = Math.max(0, SKELETON_MIN_MS - elapsed);
      if (skeletonTimerRef.current) clearTimeout(skeletonTimerRef.current);
      skeletonTimerRef.current = setTimeout(() => setShowSkeleton(false), remaining);
    }
    return () => { if (skeletonTimerRef.current) clearTimeout(skeletonTimerRef.current); };
  }, [commits.length, repos.length, storeHasMore]);

  useEffect(() => () => { if (clickTimerRef.current) clearTimeout(clickTimerRef.current); }, []);

  useEffect(() => {
    const id = 'gitcharm-log-action-btn-hover';
    if (document.getElementById(id)) return;
    const s = document.createElement('style');
    s.id = id;
    s.textContent = `[data-log-action-btn]:hover { background: var(--vscode-toolbar-hoverBackground) !important; opacity: 1 !important; }
[data-top-action-btn]:hover { background: var(--vscode-toolbar-hoverBackground) !important; opacity: 1 !important; }
[data-ctx-item]:hover { background: var(--vscode-menu-selectionBackground) !important; color: var(--vscode-menu-selectionForeground) !important; }`;
    document.head.appendChild(s);
  }, []);

  const [expandedRepos, setExpandedRepos] = useState<Set<string>>(new Set());
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [contextMenu, setContextMenu] = useState<{ commit: LaidOutCommit; x: number; y: number; multiSelected: LaidOutCommit[] } | null>(null);
  const [branchMenu, setBranchMenu] = useState<{ repoId: string; group: RefGroup; x: number; y: number } | null>(null);
  const [popover, setPopover] = useState<{ commit: LaidOutCommit; rowTop: number; listRect: DOMRect; mouseX: number } | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const popoverHoveredRef = useRef(false);
  const closePopoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openBranchMenu = (event: React.MouseEvent<HTMLSpanElement>, repoId: string, group?: RefGroup) => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    setPopover(null);
    setContextMenu(null);
    setBranchMenu(group && getBadgeBranches(group, repoId, branches).length > 0
      ? { repoId, group, x: event.clientX, y: event.clientY }
      : null);
  };
  const [multiSelectHashes, setMultiSelectHashes] = useState<Set<string>>(new Set());
  const multiSelectedCommits = useMemo(
    () => commits.filter(c => multiSelectHashes.has(`${c.hash}:${c.repoId}`)),
    [commits, multiSelectHashes],
  );
  useEffect(() => onMultiSelectionChange?.(multiSelectedCommits), [multiSelectedCommits, onMultiSelectionChange]);
  // Where a Shift range starts: the last commit picked on its own or with Ctrl/Cmd
  const anchorKeyRef = useRef<string | null>(selectedHash);
  // The moving end of a Shift+Up/Down range
  const rangeEndKeyRef = useRef<string | null>(null);
  useEffect(() => {
    anchorKeyRef.current = selectedHash;
    rangeEndKeyRef.current = null;
  }, [selectedHash]);

  // Selects every commit between the anchor and row `targetIndex` — `additive` (Ctrl/Cmd held)
  // keeps what is already selected. Commits and stashes alike join; the working-tree rows never do.
  const selectRange = useCallback((targetIndex: number, additive: boolean) => {
    const target = commits[targetIndex];
    if (!target) return;
    const anchorIndex = anchorKeyRef.current ? commits.findIndex(c => commitKey(c) === anchorKeyRef.current) : -1;
    const from = anchorIndex >= 0 ? anchorIndex : targetIndex;
    rangeEndKeyRef.current = commitKey(target);
    setMultiSelectHashes(prev => {
      const next = new Set(additive ? prev : []);
      for (let i = Math.min(from, targetIndex); i <= Math.max(from, targetIndex); i++) {
        if (!commits[i].isWorkingTree) next.add(commitKey(commits[i]));
      }
      // A range of one row is just that row: leave it to the single selection
      return next.size > 1 || additive ? next : new Set();
    });
  }, [commits]);

  // Shift+drag: the range follows the pointer — scrolling with the wheel, or by holding it past
  // the top/bottom edge — until the button is released
  const dragSelectRef = useRef<{ additive: boolean; clientY: number; lastIndex: number } | null>(null);
  const selectRangeRef = useRef(selectRange);
  selectRangeRef.current = selectRange;
  const commitCountRef = useRef(commits.length);
  commitCountRef.current = commits.length;
  const startDragSelect = useCallback((index: number, additive: boolean, clientY: number) => {
    dragSelectRef.current = { additive, clientY, lastIndex: index };
    selectRangeRef.current(index, additive);
    const onMove = (e: MouseEvent) => { if (dragSelectRef.current) dragSelectRef.current.clientY = e.clientY; };
    const onUp = () => {
      dragSelectRef.current = null;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    const tick = () => {
      const drag = dragSelectRef.current;
      const el = parentRef.current;
      if (!drag || !el) return;
      const rect = el.getBoundingClientRect();
      if (drag.clientY < rect.top + DRAG_SCROLL_EDGE) el.scrollTop -= DRAG_SCROLL_STEP;
      else if (drag.clientY > rect.bottom - DRAG_SCROLL_EDGE) el.scrollTop += DRAG_SCROLL_STEP;
      const y = Math.min(Math.max(drag.clientY, rect.top), rect.bottom - 1);
      const rowIndex = Math.min(commitCountRef.current - 1, Math.max(0, Math.floor((y - rect.top + el.scrollTop) / ROW_HEIGHT)));
      if (rowIndex !== drag.lastIndex) {
        drag.lastIndex = rowIndex;
        selectRangeRef.current(rowIndex, drag.additive);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, []);

  const [containerWidth, setContainerWidth] = useState<number>(9999);
  const containerRoRef = useRef<ResizeObserver | null>(null);

  // The date column is as wide as the widest date the current format can produce, so dates
  // line up on every row. Digits are tabular, so only the parts
  // whose length varies (a 1- or 2-digit hour, AM/PM) need sampling.
  const dateFormat = containerWidth > 550 ? formatDateTime : containerWidth > 380 ? formatDateOnly : formatDateCompact;
  const dateSamples = useMemo(() => {
    const samples = new Set<string>();
    for (const hour of [0, 9, 12, 21]) samples.add(dateFormat(new Date(2026, 11, 28, hour, 58).toISOString()));
    return [...samples];
  }, [dateFormat]);
  const dateMeasureRef = useRef<HTMLDivElement>(null);
  const [dateWidth, setDateWidth] = useState<number | undefined>(undefined);

  const repoMeta = useMemo(() => {
    const map: Record<string, RepoMeta> = {};
    repos.forEach(r => { map[r.id] = r; });
    return map;
  }, [repos]);

  const multiRepo = repos.length > 1 && !activeRepoId;

  const repoBlocks = useMemo((): RepoBlock[] => {
    if (!multiRepo || commits.length === 0) return [];
    const blocks: RepoBlock[] = [];
    let cur: RepoBlock | null = null;
    for (let i = 0; i < commits.length; i++) {
      const c = commits[i];
      const meta = repoMeta[c.repoId];
      if (!cur || cur.repoId !== c.repoId) {
        cur = { repoId: c.repoId, name: meta?.name ?? c.repoId, color: meta?.color ?? '#888', startRow: i, rowCount: 1 };
        blocks.push(cur);
      } else {
        cur.rowCount++;
      }
    }
    return blocks;
  }, [commits, repoMeta, multiRepo]);


  const virtualizer = useVirtualizer({
    count: commits.length,
    getScrollElement: () => parentRef.current,
    // Every row is exactly ROW_HEIGHT. This is load-bearing, not just a hint:
    // it makes index <-> pixel an exact multiplication, which is what lets
    // scroll anchoring below restore a position without measuring anything.
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
  });

  const items = virtualizer.getVirtualItems();

  const hasMoreRef = useRef(hasMore);
  hasMoreRef.current = hasMore;
  const onLoadMoreRef = useRef(onLoadMore);
  onLoadMoreRef.current = onLoadMore;

  const scrollRafRef = useRef<number | null>(null);

  // Scroll anchor: which commit sits at the top of the viewport, and by how many
  // pixels it is scrolled past. Captured continuously as the user scrolls (one
  // array index + two subtractions per animation frame) so that when the list is
  // swapped out by a refresh, the restore below needs no cooperation from the
  // store, no signalling, and no ordering assumptions — the anchor is simply
  // always current. `list` is a reference to the array the anchor was taken
  // from, kept so a vanished anchor can walk back to its predecessors.
  const anchorRef = useRef<ScrollAnchor | null>(null);
  const commitsRef = useRef(commits);
  commitsRef.current = commits;
  // Set below, once scrollRowIntoView exists
  const onListShrinkRef = useRef((_previousHeight: number) => {});

  const captureAnchor = useCallback((scrollTop: number) => {
    const list = commitsRef.current;
    if (list.length === 0) { anchorRef.current = null; return; }
    const index = Math.max(0, Math.min(list.length - 1, Math.floor(scrollTop / ROW_HEIGHT)));
    anchorRef.current = { index, hash: list[index].hash, offset: scrollTop - index * ROW_HEIGHT, list };
  }, []);

  // Attach scroll listener once via callback ref — avoids dependency on parentRef timing
  const scrollListenerRef = useRef<(() => void) | null>(null);
  const containerRefCb = useCallback((el: HTMLDivElement | null) => {
    if (containerRoRef.current) { containerRoRef.current.disconnect(); containerRoRef.current = null; }
    if (scrollListenerRef.current && (parentRef as React.MutableRefObject<HTMLDivElement | null>).current) {
      (parentRef as React.MutableRefObject<HTMLDivElement | null>).current!.removeEventListener('scroll', scrollListenerRef.current);
      scrollListenerRef.current = null;
    }
    (parentRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
    if (!el) return;
    setContainerWidth(el.clientWidth);
    let height = el.clientHeight;
    const ro = new ResizeObserver(entries => {
      setContainerWidth(entries[0]?.contentRect.width ?? el.clientWidth);
      const previousHeight = height;
      height = el.clientHeight;
      // 0 while the view is hidden, as when its section is collapsed
      if (height > 0 && height < previousHeight) onListShrinkRef.current(previousHeight);
    });
    ro.observe(el);
    containerRoRef.current = ro;
    const listener = () => {
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        captureAnchor(el.scrollTop);
        const nearBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - ROW_HEIGHT * 15;
        if (hasMoreRef.current && nearBottom) onLoadMoreRef.current();
      });
    };
    scrollListenerRef.current = listener;
    el.addEventListener('scroll', listener, { passive: true });
  }, [captureAnchor]);

  const scrollToIndexExact = useCallback((index: number, offset: number) => {
    const el = parentRef.current;
    if (!el) return;
    // Go through the virtualizer's own scrollToOffset (rather than writing el.scrollTop
    // directly) so its scheduleScrollReconcile() loop still supervises the browser actually
    // landing on the target and retries if the write gets clamped (e.g. total size not yet
    // grown to the new bottom).
    virtualizer.scrollToOffset(Math.max(0, index * ROW_HEIGHT + offset), { align: 'start' });
    // scrollToOffset() only writes the DOM (el.scrollTo), which the browser applies to
    // el.scrollTop SYNCHRONOUSLY — but the virtualizer's own idea of the scroll position
    // (`virtualizer.scrollOffset`, the field getVirtualItems()/calculateRange() actually
    // render from) is a SEPARATE internal field that virtual-core only updates once it
    // observes the real native `scroll` event, which the browser always dispatches on a
    // later task/frame, never synchronously. Any render that happens in between — e.g. the
    // setMultiSelectHashes() call right after this returns in handleKeyDown — reads the
    // virtualizer's STALE range while el.scrollTop is already at the NEW position, painting
    // rows from the wrong part of the list for one frame before the real scroll event
    // corrects it. `scrollOffset` is a plain public field, so we patch it ourselves,
    // synchronously, from the scrollTop the browser just committed — closing the gap
    // outright instead of racing it. The eventual real scroll event reconciles onto the
    // same value (within its own tolerance), so this never fights the library, it just
    // tells it the truth one tick early.
    virtualizer.scrollOffset = el.scrollTop;
    // Read back rather than reusing the requested value: the browser clamps at
    // both ends, and `offset` may be negative when centring a row. Re-capturing
    // from the real scrollTop keeps the anchor normalised (offset always within
    // one row) so a later restore can't derive an out-of-range index.
    captureAnchor(el.scrollTop);
  }, [captureAnchor, virtualizer]);

  // Restore the scroll anchor whenever the commit array is replaced under us.
  //
  // A layout effect, so it lands before the browser paints — the swap is never
  // visible as a jump. Appends hit the O(1) early-out on the first check: the
  // list only grew at the tail, so the anchor row is still at its old index and
  // there is nothing to do. Only a genuine reshuffle pays for a lookup.
  //
  // Runs before the scrollToHash effect below (layout effects precede passive
  // ones), which is the precedence we want: an explicit navigation request from
  // the host always overrides a passive anchor restore.
  useLayoutEffect(() => {
    const a = anchorRef.current;
    if (!a || !parentRef.current) return;
    const resolved = resolveAnchor(a, commits);
    if (resolved) {
      scrollToIndexExact(resolved.index, resolved.offset);
    } else if (a.list !== commits && commits.length > 0) {
      // No scrolling needed, but re-point the anchor at the current array so the
      // next swap short-circuits on identity and the old array can be collected.
      a.list = commits;
    }
  }, [commits, scrollToIndexExact]);

  useEffect(() => {
    if (!scrollTarget || showSkeleton) return;
    const idx = commits.findIndex(c => c.hash === scrollTarget.hash && c.repoId === scrollTarget.repoId);
    if (idx >= 0) {
      // Centre the target row: exact arithmetic, since every row is ROW_HEIGHT.
      const el = parentRef.current;
      const centreOffset = el ? -Math.max(0, (el.clientHeight - ROW_HEIGHT) / 2) : 0;
      scrollToIndexExact(idx, centreOffset);
      setMultiSelectHashes(new Set());
      onSelect(commits[idx]);
      onScrollTargetHandled?.();
      return;
    }
    // Commit not yet in the loaded list — keep fetching batches until found or exhausted.
    if (hasMore && !loading) {
      onLoadMore();
    } else if (!hasMore && !loading) {
      onScrollTargetHandled?.();
    }
  }, [scrollTarget, commits, hasMore, loading, showSkeleton, scrollToIndexExact]);

  const anyExpanded = expandedRepos.size > 0;
  const labelColWidth = multiRepo ? (anyExpanded ? REPO_LABEL_WIDTH_EXPANDED + 6 : REPO_LABEL_WIDTH + 8) : 0;


  function toggleRepo(repoId: string) {
    setExpandedRepos(prev => {
      const next = new Set(prev);
      if (next.has(repoId)) next.delete(repoId); else next.add(repoId);
      return next;
    });
  }

  // Keyboard navigation: Up/Down/PageUp/PageDown/Home/End move the single selection through
  // the loaded commits, same as a click would — always through onSelect, so main.tsx stays
  // the single writer of the store's selectedCommit. Scrolls the new row into view only when
  // it isn't already visible, so repeated presses inside the viewport don't fight the user's
  // own scroll position.
  const scrollRowIntoView = useCallback((index: number) => {
    const el = parentRef.current;
    if (!el) return;
    const rowTop = index * ROW_HEIGHT;
    const rowBottom = rowTop + ROW_HEIGHT;
    if (rowTop < el.scrollTop) {
      suppressHoverBriefly();
      scrollToIndexExact(index, 0);
    } else if (rowBottom > el.scrollTop + el.clientHeight) {
      suppressHoverBriefly();
      scrollToIndexExact(index, ROW_HEIGHT - el.clientHeight);
    }
  }, [scrollToIndexExact]);

  // When the list gets shorter, as when the commit detail opens below it, the selected commit
  // stays in view if any of it was visible before.
  onListShrinkRef.current = (previousHeight: number) => {
    const el = parentRef.current;
    const index = selectedHash ? commits.findIndex(c => commitKey(c) === selectedHash) : -1;
    if (!el || index < 0) return;
    const rowTop = index * ROW_HEIGHT;
    const wasVisible = rowTop + ROW_HEIGHT > el.scrollTop && rowTop < el.scrollTop + previousHeight;
    if (wasVisible) scrollRowIntoView(index);
  };

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (commits.length === 0) return;
    // Shift+Up/Down grows or shrinks a range from the selected commit
    if (e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const endKey = rangeEndKeyRef.current ?? anchorKeyRef.current;
      const endIndex = endKey ? commits.findIndex(c => commitKey(c) === endKey) : -1;
      if (endIndex < 0) return;
      e.preventDefault();
      const nextIndex = e.key === 'ArrowDown' ? Math.min(commits.length - 1, endIndex + 1) : Math.max(0, endIndex - 1);
      if (nextIndex === endIndex) return;
      scrollRowIntoView(nextIndex);
      selectRange(nextIndex, false);
      return;
    }
    const currentIndex = selectedHash ? commits.findIndex(c => `${c.hash}:${c.repoId}` === selectedHash) : -1;
    // With nothing selected yet, start from the row the mouse is hovering — the first
    // Up/Down press lands on that row itself rather than jumping past it.
    const baseIndex = currentIndex >= 0 ? currentIndex : (hoveredIndex ?? -1);
    const hasBase = baseIndex >= 0;

    let nextIndex: number | null = null;
    switch (e.key) {
      case 'ArrowDown':
        nextIndex = !hasBase ? 0 : currentIndex < 0 ? baseIndex : Math.min(commits.length - 1, baseIndex + 1);
        break;
      case 'ArrowUp':
        nextIndex = !hasBase ? 0 : currentIndex < 0 ? baseIndex : Math.max(0, baseIndex - 1);
        break;
      case 'PageDown': {
        const pageSize = Math.max(1, Math.floor((parentRef.current?.clientHeight ?? ROW_HEIGHT) / ROW_HEIGHT));
        nextIndex = Math.min(commits.length - 1, (hasBase ? baseIndex : 0) + pageSize);
        break;
      }
      case 'PageUp': {
        const pageSize = Math.max(1, Math.floor((parentRef.current?.clientHeight ?? ROW_HEIGHT) / ROW_HEIGHT));
        nextIndex = Math.max(0, (hasBase ? baseIndex : 0) - pageSize);
        break;
      }
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = commits.length - 1;
        break;
      default:
        return;
    }

    e.preventDefault();
    if (nextIndex === null || nextIndex === currentIndex) return;

    scrollRowIntoView(nextIndex);
    setMultiSelectHashes(new Set());
    onSelect(commits[nextIndex]);
  }, [commits, selectedHash, hoveredIndex, onSelect, scrollRowIntoView, selectRange]);

  useLayoutEffect(() => {
    const el = dateMeasureRef.current;
    if (!el) return;
    let max = 0;
    for (const child of Array.from(el.children)) max = Math.max(max, (child as HTMLElement).offsetWidth);
    if (max > 0) setDateWidth(Math.ceil(max));
  }, [dateSamples, showSkeleton, commits.length === 0]);

  if (showSkeleton) {
    return <CommitSkeleton />;
  }

  if (commits.length === 0 && !storeHasMore) {
    const emptySubtitle = emptyState ? emptyState.subtitle : l10n.t('Make your first commit to see the history here');
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', flex: 1, alignSelf: 'stretch', height: '100%', gap: '8px', fontFamily: 'var(--vscode-font-family)', userSelect: 'none' }}>
        <Codicon name={emptyState ? 'git-compare' : 'git-commit'} style={{ fontSize: '32px', opacity: 0.3, color: 'var(--vscode-foreground)' }} />
        <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--vscode-foreground)', opacity: 0.6 }}>{emptyState?.title ?? l10n.t('No commits yet')}</span>
        {emptySubtitle && (
          <span style={{ fontSize: '12px', color: 'var(--vscode-foreground)', opacity: 0.4 }}>{emptySubtitle}</span>
        )}
      </div>
    );
  }

  return (
    <div style={styles.outerWrapper}>
    <div
      ref={containerRefCb}
      className="gitcharm-commit-list"
      style={styles.container}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onClick={() => { setContextMenu(null); setPopover(null); }}
    >
      <style>{BG_ANIM_STYLE}</style>
      <div ref={dateMeasureRef} style={styles.dateMeasure} aria-hidden>
        {dateSamples.map(d => <span key={d} style={{ ...styles.date, marginLeft: 0, display: 'inline-block', overflow: 'visible' }}>{d}</span>)}
      </div>
      <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>

        {/* Repo label strips — inset by BLOCK_GAP/2 top and bottom (except at the very
            start/end of the list) so consecutive blocks don't touch, matching the pre-#41
            gap. Rows themselves stay exactly ROW_HEIGHT; only this cosmetic strip shrinks,
            so virtualization/anchor math is untouched. */}
        {multiRepo && repoBlocks.map((block, i) => {
          const hasGapBefore = i > 0;
          const hasGapAfter = i < repoBlocks.length - 1;
          const topPx = block.startRow * ROW_HEIGHT + (hasGapBefore ? BLOCK_GAP / 2 : 0);
          const bottomPx = (block.startRow + block.rowCount) * ROW_HEIGHT - (hasGapAfter ? BLOCK_GAP / 2 : 0);
          const heightPx = bottomPx - topPx;
          const expanded = expandedRepos.has(block.repoId);
          return (
            <div
              key={`strip-${block.repoId}-${block.startRow}`}
              style={styles.repoStrip(topPx, heightPx, block.color, expanded)}
              onClick={() => toggleRepo(block.repoId)}
              title={block.name}
            >
              <span style={styles.repoStripBar(block.color)} />
              {expanded && (
                <span style={styles.repoStripName}>{block.name}</span>
              )}
            </div>
          );
        })}

        {/* Graph overlay SVG — single SVG covering the entire virtual height */}
        <GraphOverlay
          segments={segments}
          visibleRows={items}
          totalHeight={virtualizer.getTotalSize()}
          graphWidth={graphWidth}
          offsetX={labelColWidth}
        />

        {/* Commit rows (virtual) */}
        {items.map((vrow) => {
          const commit = commits[vrow.index];
          if (!commit) return null;
          const isSelected = `${commit.hash}:${commit.repoId}` === selectedHash;
          const isCurrentHead = headHashByRepo[commit.repoId] === commit.hash;
          const isMultiSelected = multiSelectHashes.has(`${commit.hash}:${commit.repoId}`);
          const rowMaxX = Math.max(getRowMaxX(vrow.index, segments), laneX(commit.lane ?? 0));
          const rawTextStart = rowMaxX + LANE_WIDTH / 2 + 10;
          // Snap to the nearest LANE_WIDTH boundary so adjacent rows with near-identical
          // graph widths align rather than showing a few-pixel stagger.
          const textStart = Math.ceil(rawTextStart / LANE_WIDTH) * LANE_WIDTH + labelColWidth;

          return (
            <div
              key={commit.hash}
              style={{ ...styles.row(vrow.start, isSelected, isMultiSelected, hoveredIndex === vrow.index, !isSelected && contextMenu?.commit.hash === commit.hash && contextMenu?.commit.repoId === commit.repoId), paddingLeft: textStart }}
              onMouseEnter={(e) => {
                if (isHoverSuppressed()) return;
                setHoveredIndex(vrow.index);
                // Hovering makes the list keyboard-navigable from that row without a click
                // first — but never steal focus away from a text field the user is typing
                // into (e.g. the filter box) just because the mouse passed over the list, and
                // never steal focus from outside the webview (e.g. an open VS Code QuickPick,
                // which lives in the host window and would close if this webview took focus).
                if (document.hasFocus()) {
                  const active = document.activeElement;
                  const isTyping = active instanceof HTMLElement && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable);
                  if (!isTyping) parentRef.current?.focus({ preventScroll: true });
                }
                if (closePopoverTimerRef.current) clearTimeout(closePopoverTimerRef.current);
                if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
                // Don't restart the open-timer if popover for this commit is already showing
                if (popover?.commit.hash === commit.hash) return;
                setPopover(null);
                // The popover summarises a commit; the working-tree row's detail pane already says it all
                if (commit.isWorkingTree) return;
                const rowEl = e.currentTarget as HTMLElement;
                const mouseX = e.clientX;
                hoverTimerRef.current = setTimeout(() => {
                  const rect = rowEl.getBoundingClientRect();
                  const listRect = parentRef.current!.getBoundingClientRect();
                  setPopover({ commit, rowTop: rect.top, listRect, mouseX });
                }, 1000);
              }}
              onMouseLeave={() => {
                if (isHoverSuppressed()) return;
                setHoveredIndex(null);
                if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
                // Delay closing so mouse can travel into the popover
                closePopoverTimerRef.current = setTimeout(() => {
                  if (!popoverHoveredRef.current) setPopover(null);
                }, 120);
              }}
              // Shift+click/drag picks a range of commits, not a run of text
              onMouseDown={(e) => {
                if (!e.shiftKey) return;
                e.preventDefault();
                if (e.button === 0 && !commit.isWorkingTree) startDragSelect(vrow.index, e.ctrlKey || e.metaKey, e.clientY);
              }}
              onClick={(e) => {
                // Row divs aren't focusable themselves, and a click doesn't bubble focus to
                // an ancestor tabIndex on its own — grab it explicitly so arrow-key nav works
                // immediately after clicking a commit, not just after clicking empty space.
                parentRef.current?.focus();
                const extending = e.shiftKey || e.ctrlKey || e.metaKey;
                // The working-tree row can't be part of a multi-selection: it has no revision to compare.
                // Ctrl/Shift-clicking it leaves a multi-selection alone rather than throwing it away.
                if (extending && commit.isWorkingTree && multiSelectHashes.size > 0) return;
                if (e.shiftKey && !commit.isWorkingTree) {
                  if (clickTimerRef.current) { clearTimeout(clickTimerRef.current); clickTimerRef.current = null; }
                  selectRange(vrow.index, e.ctrlKey || e.metaKey);
                } else if ((e.ctrlKey || e.metaKey) && !commit.isWorkingTree) {
                  const key = commitKey(commit);
                  anchorKeyRef.current = key;
                  rangeEndKeyRef.current = null;
                  const next = new Set(multiSelectHashes);
                  // Starting a multi-selection takes the single-selected commit along — commits,
                  // stashes and repos all mix; the working-tree row stays out
                  if (next.size === 0 && selectedHash && selectedHash !== key) {
                    const selectedCommit = commits.find(c => commitKey(c) === selectedHash);
                    if (selectedCommit && !selectedCommit.isWorkingTree) next.add(selectedHash);
                  }
                  if (next.has(key)) next.delete(key); else next.add(key);
                  if (next.size > 1) {
                    setMultiSelectHashes(next);
                  } else {
                    // Down to one commit: that is a single selection, shown as such
                    setMultiSelectHashes(new Set());
                    const only = commits.find(c => next.has(commitKey(c)));
                    if (only && commitKey(only) !== selectedHash) onSelect(only);
                  }
                } else {
                  setMultiSelectHashes(new Set());
                  // Defer: a double-click fires this same onClick twice before onDoubleClick
                  // — selecting/toggling on every click would flash the detail pane open and
                  // shut right before onDoubleClick opens the full detail view. Wait a tick so
                  // onDoubleClick can cancel it first.
                  if (clickTimerRef.current) clearTimeout(clickTimerRef.current);
                  clickTimerRef.current = setTimeout(() => {
                    clickTimerRef.current = null;
                    onSelect(commit);
                  }, 200);
                }
              }}
              onDoubleClick={e => {
                e.stopPropagation();
                if (clickTimerRef.current) { clearTimeout(clickTimerRef.current); clickTimerRef.current = null; }
                getVsCodeApi().postMessage(commit.isWorkingTree
                  ? { type: 'LOG_OPEN_WORKING_TREE_CHANGES', repoId: commit.repoId } satisfies LogToHostMsg
                  : { type: 'LOG_OPEN_EXTENDED_DETAIL', repoId: commit.repoId, hash: commit.hash } satisfies LogToHostMsg);
              }}
              onContextMenu={e => {
                e.preventDefault();
                e.stopPropagation();
                if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
                setPopover(null);
                const key = `${commit.hash}:${commit.repoId}`;
                const isInMulti = multiSelectHashes.has(key) && multiSelectHashes.size > 1;
                const multiSelected = isInMulti
                  ? commits.filter(c => multiSelectHashes.has(`${c.hash}:${c.repoId}`))
                  : [];
                if (!isInMulti) setMultiSelectHashes(new Set());
                setBranchMenu(null);
                setContextMenu({ commit, x: e.clientX, y: e.clientY, multiSelected });
              }}
            >
              <CommitDot
                commit={commit}
                isSelected={isSelected}
                graphWidth={graphWidth}
                offsetX={labelColWidth}
              />

              {columns.refs && commit.refs.length > 0 && (() => {
                const allGroups = mergeLocalRemote(groupRefs(commit.refs));
                const headBranchGroup = allGroups.find(g => g.isHead && !g.isDetached);
                const remoteHeadGroup = allGroups.find(g => g.isRemoteHead);
                const headAndRemoteHead = headBranchGroup && remoteHeadGroup;
                const hc = headColor();

                // Build the flat badge list in display order:
                //   1. All branch/tag/remoteHead groups from mergeLocalRemote (unchanged order)
                //      — remoteHead is skipped only when it is absorbed into the HEAD badge
                //   2. A synthetic HEAD sentinel appended last (when HEAD branch exists)
                // The HEAD sentinel is a separate entry so the branch badge ("origin & main")
                // and the HEAD arrow badge are independent items in the MAX/overflow logic.
                const HEAD_SENTINEL = '__HEAD__' as const;
                type DisplayItem = RefGroup | '__HEAD__';
                const displayItems: DisplayItem[] = [
                  ...(headBranchGroup ? [HEAD_SENTINEL] : []),
                  ...allGroups.filter(g => !(headAndRemoteHead && g === remoteHeadGroup)),
                ];

                const refsSpace = containerWidth - labelColWidth - 340;
                const MAX = refsSpace < 130 ? 0 : refsSpace < 220 ? 1 : 2;
                const visible = displayItems.slice(0, MAX);
                const overflow = displayItems.slice(MAX);

                const renderBadge = (item: DisplayItem, key: string | number) => {
                  if (item === HEAD_SENTINEL) {
                    const title = headAndRemoteHead
                      ? `HEAD → ${headBranchGroup!.label} (${remoteHeadGroup!.remoteName}/HEAD)`
                      : `HEAD → ${headBranchGroup!.label}`;
                    return (
                      <RefBadge key={key} style={styles.refBadge(hc, false, true, isSelected)} title={title}
                        onBranchContextMenu={event => openBranchMenu(event, commit.repoId, headBranchGroup)}>
                        {headAndRemoteHead
                          ? <Codicon name="milestone" style={{ fontSize: '11px', flexShrink: 0, lineHeight: 1 }} />
                          : <Codicon name="arrow-right" style={{ fontSize: '9px', flexShrink: 0, lineHeight: 1 }} />}
                        <span style={styles.refBadgeLabel}>{headAndRemoteHead ? `${remoteHeadGroup!.remoteName} & HEAD` : 'HEAD'}</span>
                      </RefBadge>
                    );
                  }
                  const color = badgeColor(item, commit.repoId, refColors);
                  return (
                    <RefBadge
                      key={key}
                      style={styles.refBadge(color, item.isTag, (item.isHead || item.isDetached) && !item.isRemoteHead, isSelected)}
                      title={badgeTitle(item)}
                      onBranchContextMenu={event => openBranchMenu(event, commit.repoId, item)}
                    >
                      <RefBadgeIcon group={item} />
                      <span style={styles.refBadgeLabel}>
                        {item.isRemoteHead ? `${item.remoteName}/HEAD` : item.isLocal && item.isRemote ? `${item.remoteName || 'remote'} & ${item.label}` : item.isRemote ? remoteLabel(item) : item.label}
                      </span>
                    </RefBadge>
                  );
                };

                const overflowColor = (item: DisplayItem) => item === HEAD_SENTINEL ? hc : badgeColor(item as RefGroup, commit.repoId, refColors);

                return (
                  <div style={styles.refs}>
                    {visible.map((item, i) => renderBadge(item, i))}
                    {overflow.length > 0 && (() => {
                      const STEP = 4;
                      // The front label itself stands in for overflow[0] — only the remaining
                      // items get a stacked layer behind it, so the number of visible "cards"
                      // (layers + label) always matches overflow.length instead of over-counting.
                      const layers = overflow.slice(1, 4).reverse();
                      const totalShift = layers.length * STEP;
                      const frontColor = overflowColor(overflow[0]);
                      return (
                        <RefBadge
                          style={{ ...styles.overflowWrapper, marginRight: totalShift }}
                          title={overflow.map(g => g === HEAD_SENTINEL ? `HEAD → ${headBranchGroup!.label}` : badgeTitle(g as RefGroup)).join('\n')}
                        >
                          {layers.map((g, i) => (
                            <span key={i} style={styles.overflowStackLayer(overflowColor(g), (layers.length - i) * STEP, isSelected)} />
                          ))}
                          <span style={styles.overflowLabel(frontColor, isSelected)}>{visible.length === 0 ? `${overflow.length}` : `+${overflow.length}`}</span>
                        </RefBadge>
                      );
                    })()}
                  </div>
                );
              })()}
              <div style={styles.info}>
                {columns.refs && commit.isStash && (
                  <RefBadge style={{ ...styles.refBadge(commit.dotColor, false, false, isSelected), marginRight: '4px' }}>
                    <Codicon name="git-stash" style={{ fontSize: '10px', flexShrink: 0, lineHeight: 1 }} />
                    <span style={styles.refBadgeLabel}>{commit.stashRef}</span>
                  </RefBadge>
                )}
                <span style={{ ...styles.message, ...(isCurrentHead ? { fontWeight: 700 } : {}), ...(commit.parents.length >= 2 ? { opacity: 0.5 } : {}), ...(commit.isWorkingTree ? { fontStyle: 'italic', opacity: 0.5 } : {}) }}>{showMessage(commit.message.split('\n')[0])}</span>
              </div>

              {hoveredIndex === vrow.index && commit.isWorkingTree && (
                <div style={styles.inlineActions}>
                  <button
                    data-log-action-btn=""
                    style={styles.inlineActionBtn}
                    title={l10n.t('Open Changes')}
                    onClick={e => { e.stopPropagation(); getVsCodeApi().postMessage({ type: 'LOG_OPEN_WORKING_TREE_CHANGES', repoId: commit.repoId } satisfies LogToHostMsg); }}
                  >
                    <Codicon name="diff-multiple" style={{ fontSize: '16px', lineHeight: 1 }} />
                  </button>
                </div>
              )}
              {hoveredIndex === vrow.index && !commit.isWorkingTree && (
                <div style={styles.inlineActions}>
                  <button
                    data-log-action-btn=""
                    style={styles.inlineActionBtn}
                    title={l10n.t('Open Commit Detail')}
                    onClick={e => { e.stopPropagation(); getVsCodeApi().postMessage({ type: 'LOG_OPEN_EXTENDED_DETAIL', repoId: commit.repoId, hash: commit.hash } satisfies LogToHostMsg); }}
                  >
                    <Codicon name="open-in-product" style={{ fontSize: '16px', lineHeight: 1 }} />
                  </button>
                  <button
                    data-log-action-btn=""
                    style={styles.inlineActionBtn}
                    title={l10n.t('Open Changes')}
                    onClick={e => { e.stopPropagation(); getVsCodeApi().postMessage({ type: 'LOG_OPEN_COMMIT_CHANGES', repoId: commit.repoId, hash: commit.hash } satisfies LogToHostMsg); }}
                  >
                    <Codicon name="diff-multiple" style={{ fontSize: '16px', lineHeight: 1 }} />
                  </button>
                </div>
              )}
              {compareSideLabels && commit.compareSide && (
                // The mode button's Venn icon, filled on this commit's side only
                <CompareVennIcon
                  target={commit.compareSide === 'target'}
                  base={commit.compareSide === 'base'}
                  size={14}
                  title={l10n.t('Only on {0}', compareSideLabels[commit.compareSide])}
                />
              )}
              {commit.incoming && (
                <Codicon name="arrow-down" style={styles.incomingIcon} title={l10n.t('Not pulled')} />
              )}
              {commit.unpushed && (
                <Codicon name="arrow-up" style={styles.unpushedIcon} title={l10n.t('Not pushed')} />
              )}
              {(columns.avatar || (columns.author && containerWidth > 550)) && (
                <div style={columns.author && containerWidth > 550 ? styles.metaWithAuthor : styles.meta}>
                  {columns.avatar && <AuthorAvatar authorName={commit.isStash ? (activeProfile?.gitName ?? l10n.t('You')) : commit.authorName} authorEmail={commit.isStash ? (activeProfile?.gitEmail ?? '') : commit.authorEmail} size={20} isYou={(commit.isStash || commit.isWorkingTree) && !activeProfile} repoId={commit.repoId} sha={forgeSha(commit)} />}
                  {columns.author && containerWidth > 550 && <span style={styles.author}>{formatAuthorName(commit.isStash ? (activeProfile?.gitName ?? l10n.t('You')) : commit.authorName)}</span>}
                </div>
              )}
              {columns.date && !hideDate && containerWidth > 330 && (
                <span style={{ ...styles.date, minWidth: dateWidth }}>
                  {dateFormat(commit.authorDate)}
                </span>
              )}
              {columns.hash && containerWidth > 550 && (
                <span style={styles.shortHash} title={commit.isWorkingTree ? undefined : commit.hash}>{commit.shortHash}</span>
              )}
            </div>
          );
        })}
      </div>

      {/* Under the last row: the list stopped at the configured ceiling, not at the end of history */}
      {commitLimitReached != null && (
        <div style={styles.limitFooter} onClick={e => e.stopPropagation()}>
          <Codicon name="info" style={{ fontSize: '12px', flexShrink: 0 }} />
          <span style={styles.limitFooterText}>
            {l10n.t('Showing the first {0} commits. Older commits are past the Log Panel limit.', commitLimitReached)}
          </span>
          <button
            data-log-action-btn=""
            style={styles.limitFooterBtn}
            onClick={() => getVsCodeApi().postMessage({ type: 'LOG_OPEN_MAX_COMMITS_SETTING' } satisfies LogToHostMsg)}
          >
            {l10n.t('Change Limit')}
          </button>
        </div>
      )}

      {popover && (
        <CommitPopover
          commit={popover.commit}
          rowTop={popover.rowTop}
          listRect={popover.listRect}
          mouseX={popover.mouseX}
          onClose={() => setPopover(null)}
          popoverHoveredRef={popoverHoveredRef}
          closePopoverTimerRef={closePopoverTimerRef}
          refColors={refColors}
          activeProfile={activeProfile}
        />
      )}

      {branchMenu && (() => {
        const { repoId, group, x, y } = branchMenu;
        const isRemote = group.isRemote && !group.isLocal;
        const remoteNames = group.remoteName.split(' & ');
        const candidates = getBadgeBranches(group, repoId, branches);
        if (candidates.length === 0) return null;
        if (isRemote && remoteNames.length > 1) {
          return <BranchMenuPopup x={x} y={y} onClose={() => setBranchMenu(null)} items={candidates.map(branch => ({
            icon: 'git-branch',
            label: branch.name,
            action: () => setBranchMenu({ ...branchMenu, group: { ...group, remoteName: branch.remoteName ?? branch.name.slice(0, -group.label.length - 1) } }),
          }))} />;
        }
        const branch = candidates[0];
        const refName = branch.name;
        const defaultBranch = repos.find(r => r.id === repoId)?.defaultBranch;
        const isDefault = defaultBranch ? group.label === defaultBranch : isPrimaryBranch(group.label);
        const post = (msg: LogToHostMsg) => {
          getVsCodeApi().postMessage(msg);
          setBranchMenu(null);
        };
        return (
          <BranchContextMenu
            branchName={group.label}
            x={x}
            y={y}
            canDelete={!branch.isHead && !(isRemote && isDefault)}
            onClose={() => setBranchMenu(null)}
            onCheckout={() => post({ type: 'LOG_CHECKOUT', requestId: generateId(), repoId, branchName: refName })}
            onNewBranch={() => post({ type: 'LOG_NEW_BRANCH_FROM', repoIds: [repoId], fromBranch: refName })}
            onMerge={() => post({ type: 'LOG_MERGE', requestId: generateId(), repoId, from: refName })}
            onRebase={() => post({ type: 'LOG_REBASE', requestId: generateId(), repoId, onto: refName })}
            onInteractiveRebase={!branch.isHead ? () => post({ type: 'LOG_INTERACTIVE_REBASE', repoId, onto: refName }) : undefined}
            onRename={!isRemote ? () => post({ type: 'LOG_RENAME_BRANCH_MULTI', requestId: generateId(), repoIds: [repoId], oldName: group.label }) : undefined}
            onPull={!isRemote ? () => post({ type: 'LOG_PULL_BRANCH_PICK', repoIds: [repoId], branchName: group.label }) : undefined}
            onPush={!isRemote ? () => post({ type: 'LOG_PUSH_BRANCH_PICK', repoIds: [repoId], branchName: group.label }) : undefined}
            onDelete={() => post({ type: 'LOG_DELETE_BRANCH_MULTI', requestId: generateId(), repoIds: [repoId], branchName: refName })}
          />
        );
      })()}

      {contextMenu && (
        <CommitContextMenu
          commit={contextMenu.commit}
          x={contextMenu.x}
          y={contextMenu.y}
          multiSelected={contextMenu.multiSelected}
          allCommits={commits}
          currentBranchByRepo={currentBranchByRepo}
          headHashByRepo={headHashByRepo}
          aiEnabled={aiEnabled}
          onClose={() => setContextMenu(null)}
          onSquash={(selected) => {
            setContextMenu(null);
            getVsCodeApi().postMessage({
              type: 'LOG_SQUASH_COMMITS',
              requestId: generateId(),
              repoId: selected[0].repoId,
              hashes: selected.map(c => c.hash),
            } satisfies LogToHostMsg);
            setMultiSelectHashes(new Set());
          }}
        />
      )}
    </div>

    {(backgroundLoading || (hasMore && loading)) && (
      <div style={styles.bgLoadingBar}>
        <div style={styles.bgLoadingBarFill} />
      </div>
    )}
    </div>
  );
}

function CommitPopover({ commit, rowTop, listRect, mouseX, onClose, popoverHoveredRef, closePopoverTimerRef, refColors, activeProfile }: {
  commit: LaidOutCommit;
  rowTop: number;
  listRect: DOMRect;
  mouseX: number;
  onClose: () => void;
  popoverHoveredRef: React.MutableRefObject<boolean>;
  closePopoverTimerRef: React.MutableRefObject<ReturnType<typeof setTimeout> | null>;
  refColors?: Map<string, string>;
  activeProfile?: { name: string; gitName: string; gitEmail: string; builtIn?: 'local' | 'global' };
}) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [stats, setStats] = useState<{ files: number; added: number; removed: number } | null>(null);
  // null = measuring, object = positioned and visible
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  // Fetch file stats on mount
  useEffect(() => {
    const reqId = generateId();
    const handler = (event: MessageEvent) => {
      const msg = event.data;
      if (msg?.type === 'LOG_COMMIT_FILES' && msg.requestId === reqId) {
        window.removeEventListener('message', handler);
        const files = msg.files as Array<{ added?: number; removed?: number }>;
        const added = files.reduce((s: number, f: { added?: number }) => s + (f.added ?? 0), 0);
        const removed = files.reduce((s: number, f: { removed?: number }) => s + (f.removed ?? 0), 0);
        setStats({ files: files.length, added, removed });
      }
    };
    window.addEventListener('message', handler);
    getVsCodeApi().postMessage({ type: 'LOG_REQUEST_COMMIT_FILES', requestId: reqId, repoId: commit.repoId, hash: commit.hash } satisfies LogToHostMsg);
    return () => window.removeEventListener('message', handler);
  }, [commit.hash]);

  // Once stats arrive and the element is in the DOM (invisible), measure and position it
  useLayoutEffect(() => {
    if (!stats) return;
    const el = popoverRef.current;
    if (!el) return;
    const { offsetWidth: w, offsetHeight: h } = el;
    // Center on mouse X, clamped inside the list
    const left = Math.max(listRect.left, Math.min(listRect.right - w, mouseX - w / 2));
    // Prefer above the row; fall back to below if no room inside the list
    const preferTop = rowTop - h - 6;
    const top = preferTop >= listRect.top ? preferTop : rowTop + ROW_HEIGHT + 6;
    setPos({ top, left });
  }, [stats, rowTop, listRect, mouseX]);

  // Close on window blur
  useEffect(() => {
    const close = () => onClose();
    window.addEventListener('blur', close);
    return () => window.removeEventListener('blur', close);
  }, [onClose]);

  // Reset hover flag on unmount
  useEffect(() => () => { popoverHoveredRef.current = false; }, []);

  // Don't render at all until stats are fetched
  if (!stats) return null;

  const refGroups = mergeLocalRemote(groupRefs(commit.refs));

  // Render invisible for measurement on first paint, visible once pos is computed
  const visible = pos !== null;

  return createPortal(
    <div
      ref={popoverRef}
      style={{
        ...popoverStyles.container,
        top: pos?.top ?? 0,
        left: pos?.left ?? 0,
        visibility: visible ? 'visible' : 'hidden',
        pointerEvents: visible ? 'auto' : 'none',
      }}
      onMouseEnter={() => {
        popoverHoveredRef.current = true;
        if (closePopoverTimerRef.current) clearTimeout(closePopoverTimerRef.current);
      }}
      onMouseLeave={() => {
        popoverHoveredRef.current = false;
        onClose();
      }}
    >
      {/* Hash */}
      <div style={popoverStyles.row}>
        <Codicon name="git-commit" style={popoverStyles.icon} />
        <span style={popoverStyles.hash}>{commit.shortHash}</span>
      </div>

      {/* Author + date */}
      <div style={popoverStyles.row}>
        <AuthorAvatar authorName={commit.isStash ? (activeProfile?.gitName ?? l10n.t('You')) : commit.authorName} authorEmail={commit.isStash ? (activeProfile?.gitEmail ?? '') : commit.authorEmail} size={16} isYou={commit.isStash && !activeProfile} repoId={commit.repoId} sha={forgeSha(commit)} />
        <span style={popoverStyles.author}>{commit.isStash ? (activeProfile?.gitName ?? l10n.t('You')) : commit.authorName}</span>
        <span style={popoverStyles.dot}>·</span>
        <span style={popoverStyles.date}>{formatDateTime(commit.authorDate)}</span>
      </div>

      {/* File stats */}
      <div style={popoverStyles.row}>
        <Codicon name="diff" style={popoverStyles.icon} />
        <span style={popoverStyles.statText}>
          {plural(stats.files, l10n.t('1 file changed'), l10n.t('{0} files changed', stats.files))}
        </span>
        {stats.added > 0 && <span style={popoverStyles.added}>+{stats.added}</span>}
        {stats.removed > 0 && <span style={popoverStyles.removed}>-{stats.removed}</span>}
      </div>

      {/* Ref badges */}
      {refGroups.length > 0 && (() => {
        const popoverHeadGroup = refGroups.find(g => g.isHead && !g.isDetached);
        const popoverRemoteHeadGroup = refGroups.find(g => g.isRemoteHead);
        const headAndRemoteHead = popoverHeadGroup && popoverRemoteHeadGroup;
        const displayGroups = headAndRemoteHead ? refGroups.filter(g => g !== popoverRemoteHeadGroup) : refGroups;
        const hc = headColor();
        return (
          <div style={popoverStyles.refs}>
            {popoverHeadGroup && (
              <span style={popoverStyles.badge(hc, true)} title={headAndRemoteHead ? `HEAD → ${popoverHeadGroup.label} (${popoverRemoteHeadGroup.remoteName}/HEAD)` : `HEAD → ${popoverHeadGroup.label}`}>
                {headAndRemoteHead
                  ? <Codicon name="milestone" style={{ fontSize: '11px', flexShrink: 0, lineHeight: 1 }} />
                  : <Codicon name="arrow-right" style={{ fontSize: '9px', flexShrink: 0, lineHeight: 1 }} />}
                <span style={popoverStyles.badgeLabel}>{headAndRemoteHead ? `${popoverRemoteHeadGroup.remoteName} & HEAD` : 'HEAD'}</span>
              </span>
            )}
            {displayGroups.map(group => {
              const color = badgeColor(group, commit.repoId, refColors);
              return (
                <span key={group.key} style={popoverStyles.badge(color, (group.isHead || group.isDetached) && !group.isRemoteHead)} title={badgeTitle(group)}>
                  <RefBadgeIcon group={group} />
                  <span style={popoverStyles.badgeLabel}>
                    {group.isRemoteHead ? `${group.remoteName}/HEAD` : group.isLocal && group.isRemote ? `${group.remoteName || 'remote'} & ${group.label}` : group.isRemote ? remoteLabel(group) : group.label}
                  </span>
                </span>
              );
            })}
          </div>
        );
      })()}

      <div style={popoverStyles.hint}>{l10n.t('Click for more details')}</div>
    </div>,
    document.body
  );
}

const popoverStyles = {
  container: {
    position: 'fixed',
    zIndex: 1000,
    background: 'var(--vscode-editorWidget-background)',
    border: '1px solid var(--vscode-widget-border)',
    borderRadius: '6px',
    padding: '8px 10px',
    display: 'flex',
    flexDirection: 'column',
    gap: '5px',
    boxShadow: '0 4px 16px rgba(0,0,0,0.3)',
    minWidth: '260px',
    maxWidth: '420px',
    fontFamily: 'var(--vscode-font-family)',
    fontSize: '12px',
    color: 'var(--vscode-foreground)',
  } as React.CSSProperties,
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
  } as React.CSSProperties,
  icon: {
    fontSize: '12px',
    opacity: 0.6,
    flexShrink: 0,
  } as React.CSSProperties,
  hash: {
    fontFamily: 'var(--vscode-editor-font-family, monospace)',
    fontWeight: 600,
    fontSize: '12px',
    flexShrink: 0,
  } as React.CSSProperties,
  fullHash: {
    fontFamily: 'var(--vscode-editor-font-family, monospace)',
    fontSize: '10px',
    opacity: 0.45,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap' as const,
    minWidth: 0,
  },
  author: {
    fontWeight: 500,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap' as const,
    minWidth: 0,
  } as React.CSSProperties,
  dot: { opacity: 0.4, flexShrink: 0 } as React.CSSProperties,
  date: { opacity: 0.6, flexShrink: 0, fontSize: '11px' } as React.CSSProperties,
  statText: { opacity: 0.75 } as React.CSSProperties,
  added: {
    color: 'var(--vscode-gitDecoration-addedResourceForeground)',
    fontWeight: 600,
    fontSize: '11px',
    flexShrink: 0,
  } as React.CSSProperties,
  removed: {
    color: 'var(--vscode-gitDecoration-deletedResourceForeground)',
    fontWeight: 600,
    fontSize: '11px',
    flexShrink: 0,
  } as React.CSSProperties,
  refs: {
    display: 'flex',
    flexWrap: 'wrap' as const,
    gap: '3px',
    marginTop: '1px',
  } as React.CSSProperties,
  badge: (color: string, isHead = false): React.CSSProperties => ({
    fontSize: '10px',
    padding: '0 5px',
    height: '16px',
    lineHeight: '16px',
    borderRadius: '3px',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '3px',
    background: `${color}33`,
    color,
    border: `1px solid ${color}88`,
    maxWidth: '180px',
    overflow: 'hidden',
    flexShrink: 0,
    boxSizing: 'border-box' as const,
    fontWeight: isHead ? 700 : 500,
  }),
  badgeLabel: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
  } as React.CSSProperties,
  hint: {
    fontSize: '10px',
    opacity: 0.4,
    textAlign: 'center',
    marginTop: '2px',
  } as React.CSSProperties,
};

function CommitContextMenu({ commit, x, y, multiSelected, allCommits, currentBranchByRepo, headHashByRepo, aiEnabled, onClose, onSquash }: {
  commit: LaidOutCommit;
  x: number;
  y: number;
  multiSelected: LaidOutCommit[];
  allCommits: LaidOutCommit[];
  currentBranchByRepo: Record<string, string>;
  headHashByRepo: Record<string, string>;
  aiEnabled?: boolean;
  onClose: () => void;
  onSquash: (selected: LaidOutCommit[]) => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);

  // Tags from commit refs (format "tag: <name>")
  const tagsFromRefs = commit.refs
    .filter(r => r.startsWith('tag: '))
    .map(r => r.replace('tag: ', ''));

  // Normalise a raw ref token to a display name (strips refs/heads/, refs/remotes/, remotes/).
  const normaliseRefName = (r: string): string => {
    if (r.startsWith('refs/heads/')) return r.slice('refs/heads/'.length);
    if (r.startsWith('refs/remotes/')) return r.slice('refs/remotes/'.length);
    if (r.startsWith('remotes/')) return r.slice('remotes/'.length);
    if (r.startsWith('HEAD -> ')) return r.slice('HEAD -> '.length);
    return r;
  };
  // Local branch names from commit refs (exclude tags, HEAD marker, remote refs)
  const localBranchesFromRefs = commit.refs
    .filter(r => !r.startsWith('tag: ') && r !== 'HEAD' && !r.startsWith('refs/remotes/') && !r.startsWith('remotes/'))
    .map(normaliseRefName)
    .filter(r => !r.includes('/'));
  // Remote-only branch names (origin/branch), used as fallback when no local branch is on this commit.
  const remoteBranchesFromRefs = commit.refs
    .filter(r => r.startsWith('refs/remotes/') || r.startsWith('remotes/') || (r.includes('/') && !r.startsWith('tag: ') && !r.startsWith('refs/heads/')))
    .map(normaliseRefName)
    .filter(r => !r.toUpperCase().endsWith('/HEAD'));
  const branchesFromRefs = localBranchesFromRefs.length > 0 ? localBranchesFromRefs : remoteBranchesFromRefs;
  const primaryBranch = branchesFromRefs[0] ?? null;

  useEffect(() => {
    const onBlur = () => onClose();
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => { if (isImeComposing(e)) return; if (e.key === 'Escape') onClose(); };
    window.addEventListener('blur', onBlur);
    document.addEventListener('mousedown', onMouseDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('mousedown', onMouseDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  // Smart repositioning: open upward if not enough space below; scroll as last resort
  const [menuPos, setMenuPos] = useState<{ left: number; top: number; maxHeight?: number }>({ left: x, top: y });
  useLayoutEffect(() => {
    if (!menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 4;
    const left = rect.right > vw ? Math.max(margin, x - (rect.right - vw) - margin) : x;
    let top = y;
    let maxHeight: number | undefined;
    if (y + rect.height + margin > vh) {
      const topIfUp = y - rect.height;
      if (topIfUp >= margin) {
        top = topIfUp;
      } else {
        top = margin;
        maxHeight = vh - margin * 2;
      }
    }
    setMenuPos({ left, top, maxHeight });
  }, []);

  const isMulti = multiSelected.length > 1 && multiSelected.every(c => c.repoId === multiSelected[0].repoId);
  const allUnpushed = isMulti && multiSelected.every(c => c.unpushed);
  const isHead = headHashByRepo[commit.repoId] === commit.hash;

  function send(msg: LogToHostMsg) {
    getVsCodeApi().postMessage(msg);
    onClose();
  }

  function copyHash() {
    // A stash's hash is its ref; the revision number is the stash commit's own hash
    navigator.clipboard.writeText(commit.isStash ? (commit.stashHash ?? commit.hash) : commit.hash).catch(() => {});
    onClose();
  }

  if (commit.isWorkingTree) {
    return (
      <>
        <div style={ctxStyles.backdrop} onClick={onClose} />
        <div ref={menuRef} style={ctxStyles.menu(menuPos.left, menuPos.top, menuPos.maxHeight)}>
          <div data-ctx-item="" style={ctxStyles.item} onClick={() => send({ type: 'LOG_OPEN_WORKING_TREE_CHANGES', repoId: commit.repoId })}>
            <Codicon name="diff-multiple" style={ctxStyles.icon} />
            <span>{l10n.t('Open Changes')}</span>
          </div>
          <div data-ctx-item="" style={ctxStyles.item} onClick={() => send({ type: 'LOG_SHOW_IN_COMMIT_PANEL' })}>
            <Codicon name="git-commit" style={ctxStyles.icon} />
            <span>{l10n.t('Show in Commit Panel')}</span>
          </div>
        </div>
      </>
    );
  }

  // Build index map once for sorting (higher index = older commit in log)
  const indexMap = new Map<string, number>();
  allCommits.forEach((c, i) => indexMap.set(c.hash, i));
  const sortedOldestFirst = [...multiSelected].sort((a, b) => (indexMap.get(b.hash) ?? 0) - (indexMap.get(a.hash) ?? 0));
  const sortedNewestFirst = [...multiSelected].sort((a, b) => (indexMap.get(a.hash) ?? 0) - (indexMap.get(b.hash) ?? 0));

  const repoId = isMulti ? multiSelected[0].repoId : commit.repoId;

  const hasStashInMulti = isMulti && multiSelected.some(c => c.isStash);

  // Viewing the selection together works for any mix — commits, stashes, several repos
  const viewCombinedDiffItem = (
    <div data-ctx-item="" style={ctxStyles.item} onClick={() => send({ type: 'LOG_VIEW_COMBINED_DIFF', groups: selectionGroups(multiSelected) })}>
      <Codicon name="diff-multiple" style={ctxStyles.icon} />
      <span>{l10n.t('View Combined Diff')}</span>
    </div>
  );

  // Several repos: every action other than viewing works on one repo
  if (multiSelected.length > 1 && !isMulti) {
    return (
      <>
        <div style={ctxStyles.backdrop} onClick={onClose} />
        <div ref={menuRef} style={ctxStyles.menu(menuPos.left, menuPos.top, menuPos.maxHeight)}>
          <div style={ctxStyles.header}>
            {l10n.t('{0} commits selected in {1} repositories', multiSelected.length, new Set(multiSelected.map(c => c.repoId)).size)}
          </div>
          <div style={ctxStyles.separator} />
          {viewCombinedDiffItem}
        </div>
      </>
    );
  }

  if (isMulti) {
    return (
      <>
        <div style={ctxStyles.backdrop} onClick={onClose} />
        <div ref={menuRef} style={ctxStyles.menu(menuPos.left, menuPos.top, menuPos.maxHeight)}>
          <div style={ctxStyles.header}>{plural(multiSelected.length, l10n.t('1 commit selected'), l10n.t('{0} commits selected', multiSelected.length))}</div>
          <div style={ctxStyles.separator} />
          {viewCombinedDiffItem}
          {!hasStashInMulti && (
            <>
              <div style={ctxStyles.separator} />
              <div data-ctx-item="" style={ctxStyles.item} onClick={() => send({ type: 'LOG_CREATE_PATCH_MULTI', requestId: generateId(), repoId, hashes: multiSelected.map(c => c.hash) })}>
                <Codicon name="diff" style={ctxStyles.icon} />
                <span>{l10n.t('Create Patch...')}</span>
              </div>
              <div data-ctx-item="" style={ctxStyles.item} onClick={() => send({ type: 'LOG_CHERRY_PICK_MULTI', requestId: generateId(), repoId, hashes: sortedOldestFirst.map(c => c.hash) })}>
                <Codicon name="git-commit" style={ctxStyles.icon} />
                <span>{l10n.t('Cherry-Pick All')}</span>
              </div>
              <div style={ctxStyles.separator} />
              <div style={ctxStyles.itemDisabled}>
                <Codicon name="history" style={ctxStyles.icon} />
                <span>{l10n.t('Reset Current Branch to Here')}</span>
              </div>
              <div data-ctx-item="" style={ctxStyles.item} onClick={() => send({ type: 'LOG_REVERT_COMMITS', requestId: generateId(), repoId, hashes: sortedNewestFirst.map(c => c.hash) })}>
                <Codicon name="discard" style={ctxStyles.icon} />
                <span>{l10n.t('Revert Commits')}</span>
              </div>
              {allUnpushed && (
                <>
                  <div style={ctxStyles.separator} />
                  <div
                    data-ctx-item="" style={{ ...ctxStyles.item, color: 'var(--vscode-errorForeground)' }}
                    onClick={() => send({ type: 'LOG_DROP_COMMITS', requestId: generateId(), repoId, hashes: multiSelected.map(c => c.hash) })}
                  >
                    <Codicon name="trash" style={ctxStyles.icon} />
                    <span>{l10n.t('Drop Commits')}</span>
                  </div>
                  <div data-ctx-item="" style={ctxStyles.item} onClick={() => onSquash(multiSelected)}>
                    <Codicon name="fold-down" style={ctxStyles.icon} />
                    <span>{plural(multiSelected.length, l10n.t('Squash 1 Commit...'), l10n.t('Squash {0} Commits...', multiSelected.length))}</span>
                  </div>
                </>
              )}
            </>
          )}
          {hasStashInMulti && (
            <>
              <div style={ctxStyles.separator} />
              <div style={{ ...ctxStyles.header, opacity: 0.45, fontSize: '11px' }}>
                {l10n.t("Other actions don't apply to stashes")}
              </div>
            </>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <div style={ctxStyles.backdrop} onClick={onClose} />
      <div
        ref={menuRef}
        style={ctxStyles.menu(menuPos.left, menuPos.top, menuPos.maxHeight)}
      >
        <div data-ctx-item="" style={ctxStyles.item} onClick={copyHash}>
          <Codicon name="copy" style={ctxStyles.icon} />
          <span>{l10n.t('Copy Revision Number')}</span>
        </div>
        <div style={ctxStyles.separator} />
        <div
          data-ctx-item=""
          style={ctxStyles.item}
          onClick={() =>
            send({
              type: "LOG_OPEN_EXTENDED_DETAIL",
              repoId: commit.repoId,
              hash: commit.hash,
            })
          }
        >
          <Codicon name="open-in-product" style={ctxStyles.icon} />
          <span>{l10n.t('Open Full Detail')}</span>
        </div>
        <div
          data-ctx-item=""
          style={ctxStyles.item}
          onClick={() =>
            send({
              type: "LOG_OPEN_COMMIT_CHANGES",
              repoId: commit.repoId,
              hash: commit.hash,
            })
          }
        >
          <Codicon name="diff-multiple" style={ctxStyles.icon} />
          <span>{l10n.t('Open Changes')}</span>
        </div>
        {!commit.isStash && (
          <div
            data-ctx-item=""
            style={ctxStyles.item}
            onClick={() =>
              send({
                type: "LOG_COMPARE_COMMIT_WITH",
                repoId: commit.repoId,
                hash: commit.hash,
              })
            }
          >
            <Codicon name="git-compare" style={ctxStyles.icon} />
            <span>{l10n.t('Compare with…')}</span>
          </div>
        )}
        {aiEnabled && (
          <div
            data-ctx-item=""
            style={ctxStyles.item}
            onClick={() =>
              send({
                type: "LOG_EXPLAIN_COMMIT",
                repoId: commit.repoId,
                hash: commit.hash,
              })
            }
          >
            <Codicon name="sparkle" style={ctxStyles.icon} />
            <span>{l10n.t('Explain with AI')}</span>
          </div>
        )}
        {commit.isStash ? (
          <>
            <div style={ctxStyles.separator} />
            <div
              data-ctx-item=""
              style={ctxStyles.item}
              onClick={() =>
                send({
                  type: "LOG_STASH_POP",
                  requestId: generateId(),
                  repoId: commit.repoId,
                  stashRef: commit.hash,
                })
              }
            >
              <Codicon name="git-stash-pop" style={ctxStyles.icon} />
              <span>{l10n.t('Pop Stash')}</span>
            </div>
            <div
              data-ctx-item=""
              style={ctxStyles.item}
              onClick={() =>
                send({
                  type: "LOG_STASH_APPLY",
                  requestId: generateId(),
                  repoId: commit.repoId,
                  stashRef: commit.hash,
                })
              }
            >
              <Codicon name="git-stash-apply" style={ctxStyles.icon} />
              <span>{l10n.t('Apply Stash')}</span>
            </div>
            <div style={ctxStyles.separator} />
            <div
              data-ctx-item=""
              style={{
                ...ctxStyles.item,
                color: "var(--vscode-errorForeground)",
              }}
              onClick={() =>
                send({
                  type: "LOG_STASH_DROP",
                  requestId: generateId(),
                  repoId: commit.repoId,
                  stashRef: commit.hash,
                })
              }
            >
              <Codicon name="trash" style={ctxStyles.icon} />
              <span>{l10n.t('Delete Stash')}</span>
            </div>
          </>
        ) : (
          <>
            <div style={ctxStyles.separator} />
            <div
              data-ctx-item=""
              style={ctxStyles.item}
              onClick={() =>
                send({
                  type: "LOG_NEW_BRANCH_FROM_COMMIT",
                  requestId: generateId(),
                  repoId: commit.repoId,
                  hash: commit.hash,
                })
              }
            >
              <Codicon name="git-branch" style={ctxStyles.icon} />
              <span>{l10n.t('New Branch...')}</span>
            </div>
            {tagsFromRefs.length === 0 ? (
              <div
                data-ctx-item=""
                style={ctxStyles.item}
                onClick={() =>
                  send({
                    type: "LOG_CREATE_TAG",
                    requestId: generateId(),
                    repoId: commit.repoId,
                    hash: commit.hash,
                  })
                }
              >
                <Codicon name="tag" style={ctxStyles.icon} />
                <span>{l10n.t('New Tag...')}</span>
              </div>
            ) : (
              <div
                data-ctx-item=""
                style={ctxStyles.item}
                onClick={() => {
                  const currentBranch =
                    currentBranchByRepo[commit.repoId] ?? "";
                  send({
                    type: "LOG_MANAGE_COMMIT_TAGS",
                    repoId: commit.repoId,
                    hash: commit.hash,
                    currentBranch,
                  } satisfies LogToHostMsg);
                }}
              >
                <Codicon name="tag" style={ctxStyles.icon} />
                <span>{l10n.t('Manage Tags...')}</span>
              </div>
            )}
            <div style={ctxStyles.separator} />
            {primaryBranch ? (
              <div
                data-ctx-item=""
                style={ctxStyles.item}
                onClick={() =>
                  send({
                    type: "LOG_CHECKOUT_COMMIT",
                    requestId: generateId(),
                    repoId: commit.repoId,
                    hash: commit.hash,
                    branchName: primaryBranch,
                  })
                }
              >
                <Codicon name="arrow-right" style={ctxStyles.icon} />
                <span>{l10n.t('Checkout...')}</span>
              </div>
            ) : (
              <div
                data-ctx-item=""
                style={ctxStyles.item}
                onClick={() =>
                  send({
                    type: "LOG_CHECKOUT_COMMIT",
                    requestId: generateId(),
                    repoId: commit.repoId,
                    hash: commit.hash,
                  })
                }
              >
                <Codicon name="arrow-right" style={ctxStyles.icon} />
                <span>{l10n.t('Checkout Revision')}</span>
              </div>
            )}
            {primaryBranch && (
              <div
                data-ctx-item=""
                style={ctxStyles.item}
                onClick={() =>
                  send({
                    type: "LOG_SHOW_BRANCH_OPTIONS",
                    repoId: commit.repoId,
                    branchName: primaryBranch,
                  })
                }
              >
                <Codicon name="git-branch" style={ctxStyles.icon} />
                <span>{l10n.t('Branch options...')}</span>
              </div>
            )}
            <div style={ctxStyles.separator} />
            <div
              data-ctx-item=""
              style={ctxStyles.item}
              onClick={() =>
                send({
                  type: "LOG_CREATE_PATCH",
                  requestId: generateId(),
                  repoId: commit.repoId,
                  hash: commit.hash,
                })
              }
            >
              <Codicon name="diff" style={ctxStyles.icon} />
              <span>{l10n.t('Create Patch...')}</span>
            </div>
            <div
              data-ctx-item=""
              style={ctxStyles.item}
              onClick={() =>
                send({
                  type: "LOG_CHERRY_PICK",
                  requestId: generateId(),
                  repoId: commit.repoId,
                  hash: commit.hash,
                })
              }
            >
              <Codicon name="git-commit" style={ctxStyles.icon} />
              <span>{l10n.t('Cherry-Pick')}</span>
            </div>
            <div style={ctxStyles.separator} />
            <div
              data-ctx-item=""
              style={ctxStyles.item}
              onClick={() =>
                send({
                  type: "LOG_RESET_TO_PICK",
                  repoId: commit.repoId,
                  hash: commit.hash,
                } satisfies LogToHostMsg)
              }
            >
              <Codicon name="history" style={ctxStyles.icon} />
              <span>{l10n.t('Reset Current Branch to Here...')}</span>
            </div>
            <div
              data-ctx-item=""
              style={ctxStyles.item}
              onClick={() =>
                send({
                  type: "LOG_INTERACTIVE_REBASE",
                  repoId: commit.repoId,
                  hash: commit.hash,
                } satisfies LogToHostMsg)
              }
            >
              <Codicon name="list-ordered" style={ctxStyles.icon} />
              <span>{l10n.t('Interactively Rebase from Here...')}</span>
            </div>
            <div
              data-ctx-item=""
              style={ctxStyles.item}
              onClick={() =>
                send({
                  type: "LOG_REVERT_COMMIT",
                  requestId: generateId(),
                  repoId: commit.repoId,
                  hash: commit.hash,
                })
              }
            >
              <Codicon name="discard" style={ctxStyles.icon} />
              <span>{l10n.t('Revert Commit')}</span>
            </div>
            {commit.unpushed && isHead && (
              <>
                <div style={ctxStyles.separator} />
                <div
                  data-ctx-item=""
                  style={ctxStyles.item}
                  onClick={() =>
                    send({
                      type: "LOG_EDIT_COMMIT_MESSAGE",
                      requestId: generateId(),
                      repoId: commit.repoId,
                      hash: commit.hash,
                      currentMessage: commit.message,
                    })
                  }
                >
                  <Codicon name="edit" style={ctxStyles.icon} />
                  <span>{l10n.t('Edit Commit Message')}</span>
                </div>
                <div
                  data-ctx-item=""
                  style={ctxStyles.item}
                  onClick={() =>
                    send({
                      type: "LOG_UNDO_COMMIT",
                      requestId: generateId(),
                      repoId: commit.repoId,
                    })
                  }
                >
                  <Codicon name="arrow-left" style={ctxStyles.icon} />
                  <span>{l10n.t('Undo Commit')}</span>
                </div>
              </>
            )}
            {commit.unpushed && (
              <>
                <div style={ctxStyles.separator} />
                <div
                  data-ctx-item=""
                  style={{
                    ...ctxStyles.item,
                    color: "var(--vscode-errorForeground)",
                  }}
                  onClick={() =>
                    send({
                      type: "LOG_DROP_COMMIT",
                      requestId: generateId(),
                      repoId: commit.repoId,
                      hash: commit.hash,
                    })
                  }
                >
                  <Codicon name="trash" style={ctxStyles.icon} />
                  <span>{l10n.t('Drop Commit')}</span>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}

const ctxStyles = {
  backdrop: {
    position: 'fixed' as const,
    inset: 0,
    zIndex: 200,
  },
  menu: (x: number, y: number, maxHeight?: number): React.CSSProperties => ({
    position: 'fixed' as const,
    left: x,
    top: y,
    zIndex: 201,
    background: 'var(--vscode-menu-background)',
    border: '1px solid var(--vscode-menu-border)',
    borderRadius: '4px',
    boxShadow: '0 2px 8px rgba(0,0,0,0.2)',
    minWidth: '220px',
    padding: '4px 0',
    fontSize: '12px',
    userSelect: 'none' as const,
    ...(maxHeight ? { maxHeight, overflowY: 'auto' as const } : {}),
  }),
  header: {
    padding: '4px 12px',
    fontSize: '11px',
    opacity: 0.55,
    color: 'var(--vscode-menu-foreground)',
    whiteSpace: 'nowrap' as const,
  } as React.CSSProperties,
  item: {
    padding: '4px 12px',
    cursor: 'pointer',
    color: 'var(--vscode-menu-foreground)',
    whiteSpace: 'nowrap' as const,
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
  } as React.CSSProperties,
  itemDisabled: {
    padding: '4px 12px',
    cursor: 'default',
    color: 'var(--vscode-menu-foreground)',
    whiteSpace: 'nowrap' as const,
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    opacity: 0.35,
    pointerEvents: 'none' as const,
  } as React.CSSProperties,
  icon: {
    fontSize: '14px',
    flexShrink: 0,
    opacity: 0.8,
  } as React.CSSProperties,
  separator: {
    height: '1px',
    background: 'var(--vscode-menu-separatorBackground)',
    margin: '4px 0',
  } as React.CSSProperties,
};

// A branch can live on several remotes (origin/main + upstream/main) — keep them all.
function joinRemoteNames(a: string, b: string): string {
  if (!a) return b;
  if (!b || a.split(' & ').includes(b)) return a;
  return `${a} & ${b}`;
}

function mergeLocalRemote(groups: RefGroup[]): RefGroup[] {
  const merged: RefGroup[] = [];
  const seen = new Map<string, RefGroup>();
  for (const g of groups) {
    if (!g.isTag && !g.isRemoteHead && !g.isDetached && seen.has(g.label)) {
      const existing = seen.get(g.label)!;
      const combined: RefGroup = { ...existing, isLocal: existing.isLocal || g.isLocal, isRemote: existing.isRemote || g.isRemote, remoteName: joinRemoteNames(existing.remoteName, g.remoteName) };
      seen.set(g.label, combined);
      const idx = merged.findIndex(x => x.key === existing.key);
      if (idx >= 0) merged[idx] = combined;
    } else {
      seen.set(g.label, g);
      merged.push(g);
    }
  }
  // Order: detached HEAD, local branches, remote branches, tags, origin/HEAD last
  merged.sort((a, b) => {
    const rank = (g: RefGroup): number => {
      if (g.isDetached) return 0;
      if (g.isRemoteHead) return 4;
      if (g.isTag) return 3;
      if (g.isRemote) return 2;
      return 1; // local (including isHead branch)
    };
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    return a.label.localeCompare(b.label);
  });
  return merged;
}

function formatAuthorName(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length < 2) return name;
  return `${parts[0]} ${parts[parts.length - 1][0]}.`;
}

function remoteLabel(group: RefGroup): string {
  const r = group.remoteName || 'remote';
  return `${r}/${group.label}`;
}

function badgeTitle(group: RefGroup): string {
  if (group.isRemoteHead) return l10n.t('Remote HEAD ({0})', `${group.remoteName}/HEAD`);
  if (group.isDetached && group.isHead) return l10n.t('HEAD (detached)');
  if (group.isTag) return group.isDetached ? l10n.t('Tag: {0} (HEAD)', group.label) : l10n.t('Tag: {0}', group.label);
  if (group.isLocal && group.isRemote) return l10n.t('Local & remote: {0}', group.label);
  if (group.isRemote) return l10n.t('Remote: {0}', remoteLabel(group));
  return l10n.t('Local: {0}', group.label);
}

function badgeColor(group: RefGroup, repoId: string, refColors?: Map<string, string>): string {
  if (group.isRemoteHead || (group.isHead && group.isDetached)) return headColor();
  if (group.isTag) return tagColor();
  if (refColors && repoId) {
    // Remote badge: look up "origin/beta" key first, fall back to bare "beta"
    // Local badge: look up "beta" directly
    const remoteKey = group.remoteName ? `${repoId}:${group.remoteName}/${group.label}` : null;
    const localKey  = `${repoId}:${group.label}`;
    const c = (remoteKey ? refColors.get(remoteKey) : undefined) ?? refColors.get(localKey);
    if (c) return c;
  }
  return branchColor(group.label, false);
}

function RefBadgeIcon({ group }: { group: RefGroup }) {
  const s: React.CSSProperties = { fontSize: '11px', flexShrink: 0, lineHeight: 1 };
  if (group.isRemoteHead) return <Codicon name="milestone" style={s} />;
  if (group.isDetached && group.isHead) return <Codicon name="warning" style={s} />;
  if (group.isTag) return <Codicon name="tag" style={s} />;
  if (group.isLocal && group.isRemote) return (
    <>
      <Codicon name="git-branch" style={s} />
      <Codicon name="cloud" style={{ ...s, opacity: 0.7 }} />
    </>
  );
  if (group.isRemote) return <Codicon name="cloud" style={s} />;
  if (group.isHead) return <Codicon name="git-branch" style={{ ...s, opacity: 1 }} />;
  return <Codicon name="git-branch" style={s} />;
}


const skeletonStyles = {
  container: {
    flex: 1,
    minHeight: 0,
    overflowY: 'hidden' as const,
    overflowX: 'hidden' as const,
    background: 'var(--vscode-editor-background)',
    display: 'flex',
    flexDirection: 'column' as const,
    alignSelf: 'stretch' as const,
  },
  row: (i: number, total: number): React.CSSProperties => ({
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    height: ROW_HEIGHT,
    paddingRight: '8px',
    flexShrink: 0,
    opacity: 1 - i * (0.6 / total),
    animation: `gitcharm-skeleton-pulse 1.8s ease-in-out ${(i * 0.04).toFixed(2)}s infinite`,
  }),
  graph: {
    width: 24,
    height: 12,
    borderRadius: 6,
    background: 'var(--vscode-editor-foreground)',
    opacity: 0.1,
    flexShrink: 0,
  } as React.CSSProperties,
  message: (i: number): React.CSSProperties => ({
    flex: 1,
    height: 10,
    borderRadius: 5,
    background: 'var(--vscode-editor-foreground)',
    opacity: 0.08,
    maxWidth: `${55 + ((i * 37) % 30)}%`,
  }),
  meta: {
    width: 120,
    height: 10,
    borderRadius: 5,
    background: 'var(--vscode-editor-foreground)',
    opacity: 0.06,
    flexShrink: 0,
  } as React.CSSProperties,
};

const styles = {
  outerWrapper: {
    flex: 1,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column' as const,
  },
  container: {
    flex: 1,
    overflowY: 'auto' as const,
    overflowX: 'hidden' as const,
    position: 'relative' as const,
    background: 'var(--vscode-editor-background)',
    outline: 'none',
  },
  repoStrip: (top: number, height: number, color: string, expanded: boolean): React.CSSProperties => ({
    position: 'absolute',
    top,
    left: 0,
    width: expanded ? REPO_LABEL_WIDTH_EXPANDED : REPO_LABEL_WIDTH,
    height,
    display: 'flex',
    flexDirection: 'row',
    alignItems: 'stretch',
    cursor: 'pointer',
    zIndex: 3,
    userSelect: 'none' as const,
    overflow: 'hidden',
    borderRadius: expanded ? '0 3px 3px 0' : '0',
    background: expanded ? `${color}22` : 'transparent',
    border: expanded ? `1px solid ${color}55` : 'none',
    borderLeft: 'none',
    transition: 'width 0.15s ease, background 0.1s',
  }),
  repoStripBar: (color: string): React.CSSProperties => ({
    width: REPO_LABEL_WIDTH,
    minWidth: REPO_LABEL_WIDTH,
    height: '100%',
    background: color,
    opacity: 0.85,
    flexShrink: 0,
  }),
  repoStripName: {
    fontSize: '10px',
    fontWeight: 'bold' as const,
    textTransform: 'uppercase' as const,
    letterSpacing: '0.06em',
    color: 'var(--vscode-foreground)',
    opacity: 0.8,
    whiteSpace: 'nowrap' as const,
    padding: '0 6px',
    display: 'block',
    overflow: 'hidden',
    textOverflow: 'ellipsis' as const,
    lineHeight: `${ROW_HEIGHT}px`,
  } as React.CSSProperties,
  row: (top: number, selected: boolean, multiSelected = false, hovered = false, ctxActive = false): React.CSSProperties => ({
    position: 'absolute' as const,
    top,
    left: 0,
    right: 0,
    height: ROW_HEIGHT,
    display: 'flex',
    alignItems: 'center',
    gap: '4px',
    paddingRight: '8px',
    overflow: 'hidden',
    cursor: 'pointer',
    background: selected
      ? 'var(--vscode-list-activeSelectionBackground)'
      : multiSelected
      ? 'var(--vscode-list-inactiveSelectionBackground)'
      : ctxActive
      ? 'var(--vscode-list-inactiveSelectionBackground)'
      : hovered
      ? 'var(--vscode-list-hoverBackground)'
      : 'var(--vscode-editor-background)',
    color: selected ? 'var(--vscode-list-activeSelectionForeground)' : 'var(--vscode-foreground)',
    fontSize: '12px',
  }),
  refsMeasureRow: (labelColWidth: number): React.CSSProperties => ({
    position: 'absolute',
    visibility: 'hidden',
    pointerEvents: 'none',
    display: 'flex',
    alignItems: 'center',
    gap: '4px',
    paddingRight: '8px',
    left: labelColWidth,
    right: 0,
    height: 0,
    overflow: 'hidden',
  }),
  refsMeasureFixed: {
    // Represents graph SVG + meta columns — fixed placeholder so refs gets compressed realistically.
    // 60px graph estimate + 180px meta estimate + some gap.
    flex: '1 3 0',
    minWidth: '300px',
    maxWidth: '500px',
  } as React.CSSProperties,
  info: {
    flex: '1 1 auto',
    display: 'flex',
    alignItems: 'center',
    overflow: 'hidden',
    minWidth: '60px',
  },
  refs: {
    display: 'flex',
    gap: '3px',
    flex: '0 0 auto',
    alignItems: 'center',
  },
  refBadge: (color: string, isTag: boolean, isHead = false, isRowSelected = false): React.CSSProperties => ({
    fontSize: '10px',
    padding: '0 6px',
    height: '16px',
    lineHeight: '16px',
    borderRadius: '3px',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '3px',
    background: isRowSelected ? color : `${color}33`,
    color: isRowSelected ? 'var(--vscode-editor-background)' : color,
    border: `1px solid ${isRowSelected ? color : `${color}88`}`,
    maxWidth: '160px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap' as const,
    flexShrink: 0,
    boxSizing: 'border-box' as const,
    fontWeight: isHead ? 700 : 500,
  }),
  refBadgeLabel: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    minWidth: 0,
  } as React.CSSProperties,
  overflowWrapper: {
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    height: '16px',
    flexShrink: 0,
  } as React.CSSProperties,
  overflowStackLayer: (color: string, shift: number, isRowSelected = false): React.CSSProperties => ({
    position: 'absolute',
    inset: 0,
    borderRadius: '3px',
    boxSizing: 'border-box',
    background: isRowSelected ? color : `${color}33`,
    border: `1px solid ${isRowSelected ? color : `${color}88`}`,
    transform: `translateX(${shift}px)`,
    opacity: isRowSelected ? 0.7 : 1,
  }),
  overflowLabel: (color: string, isRowSelected = false): React.CSSProperties => ({
    position: 'relative',
    fontSize: '10px',
    fontWeight: 600,
    height: '16px',
    lineHeight: '14px',
    borderRadius: '3px',
    border: `1px solid ${isRowSelected ? color : `${color}88`}`,
    background: isRowSelected ? color : `color-mix(in srgb, var(--vscode-editor-background) 75%, ${color})`,
    color: isRowSelected ? 'var(--vscode-editor-background)' : color,
    padding: '0 5px',
    whiteSpace: 'nowrap',
    boxSizing: 'border-box',
    display: 'inline-flex',
    alignItems: 'center',
  }),
  message: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap' as const,
    flex: '1 1 0',
    minWidth: 0,
  },
  meta: {
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    flex: '0 4 auto',
    maxWidth: '300px',
    // Never shrink below the avatar's own size (20px) — otherwise this box
    // compresses faster than the date next to it and clips/squishes the avatar.
    minWidth: '20px',
    fontSize: '11px',
    opacity: 0.65,
    overflow: 'hidden',
    marginLeft: '8px',
  },
  // Used instead of `meta` whenever the author name span is rendered alongside the avatar:
  // avatar (20px) + gap (6px) + ~5 characters (~34px) — below that the name would shrink
  // to an unreadable ellipsis-clipped sliver instead of just not being there.
  metaWithAuthor: {
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    flex: '0 4 auto',
    maxWidth: '300px',
    minWidth: '60px',
    fontSize: '11px',
    opacity: 0.65,
    overflow: 'hidden',
    marginLeft: '8px',
  },
  incomingIcon: {
    fontSize: '12px',
    opacity: 0.75,
    color: 'var(--vscode-gitDecoration-modifiedResourceForeground)',
    flexShrink: 0,
  } as React.CSSProperties,
  unpushedIcon: {
    fontSize: '12px',
    opacity: 0.75,
    color: 'var(--vscode-gitDecoration-addedResourceForeground)',
    flexShrink: 0,
  } as React.CSSProperties,
  author: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap' as const,
    flexShrink: 1,
    minWidth: 0,
  },
  date: {
    whiteSpace: 'nowrap' as const,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    // Never shrinks/truncates — instead the row picks a progressively shorter date
    // format as containerWidth drops (full datetime → date only → dd/mm/yy), so the
    // text is always short enough to fit without an ellipsis.
    flexShrink: 0,
    fontSize: '11px',
    opacity: 0.65,
    marginLeft: '8px',
    // Equal-width digits and a measured minimum width (see dateWidth): every row's date
    // takes the same room, right-aligned. A minimum, never a fixed width, so a measurement
    // that comes out short can't clip the date
    fontVariantNumeric: 'tabular-nums',
    textAlign: 'right' as const,
  },
  dateMeasure: {
    position: 'absolute' as const,
    top: 0,
    left: 0,
    visibility: 'hidden' as const,
    pointerEvents: 'none' as const,
    whiteSpace: 'nowrap' as const,
    height: 0,
    overflow: 'visible',
  },
  shortHash: {
    fontFamily: 'var(--vscode-editor-font-family, monospace)',
    fontSize: '11px',
    opacity: 0.55,
    flexShrink: 0,
    marginLeft: '8px',
    // A fixed 8-character column, so the date and author line up across rows whatever
    // the row shows there (a hash git had to lengthen, the working-tree row's "*")
    width: '8ch',
    overflow: 'hidden',
    whiteSpace: 'nowrap',
  } as React.CSSProperties,
  limitFooter: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    minHeight: ROW_HEIGHT,
    padding: '4px 12px',
    boxSizing: 'border-box' as const,
    fontSize: '11px',
    color: 'var(--vscode-descriptionForeground)',
    borderTop: '1px solid var(--vscode-panel-border)',
  } as React.CSSProperties,
  limitFooterText: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap' as const,
  } as React.CSSProperties,
  limitFooterBtn: {
    flexShrink: 0,
    background: 'transparent',
    border: 'none',
    borderRadius: '3px',
    padding: '1px 6px',
    cursor: 'pointer',
    fontSize: '11px',
    fontFamily: 'inherit',
    color: 'var(--vscode-textLink-foreground)',
  } as React.CSSProperties,
  inlineActions: {
    display: 'flex',
    alignItems: 'center',
    gap: '2px',
    flexShrink: 0,
    marginLeft: '4px',
  } as React.CSSProperties,
  inlineActionBtn: {
    background: 'transparent',
    border: 'none',
    cursor: 'pointer',
    color: 'var(--vscode-foreground)',
    opacity: 0.7,
    padding: '2px 3px',
    borderRadius: '3px',
    display: 'flex',
    alignItems: 'center',
  } as React.CSSProperties,
  bgLoadingBar: {
    flexShrink: 0,
    height: 3,
    background: 'var(--vscode-editor-background)',
    overflow: 'hidden' as const,
  },
  bgLoadingBarFill: {
    height: '100%',
    width: '40%',
    background: 'var(--vscode-progressBar-background)',
    animation: 'gitcharm-bg-load 1.4s ease-in-out infinite',
  } as React.CSSProperties,
};
