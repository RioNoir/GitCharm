import React, { useEffect, useRef, useState } from 'react';
import { gitmojis } from 'gitmojis';
import { filterGitmojis, gitmojiQueryAt, insertGitmojiAt } from '../gitmoji';

type Gitmoji = (typeof gitmojis)[number];

interface OpenState {
  /** Where the typed `:` is, and the code typed after it */
  start: number;
  query: string;
  items: Gitmoji[];
  index: number;
  /** Fixed position of the list, by the cursor's line */
  position: React.CSSProperties;
}

const LIST_WIDTH = 340;
const LIST_MAX_HEIGHT = 220;

/**
 * Completion of gitmoji codes in the commit message (#158), like @mentions in pull requests:
 * typing `:` at the start of the message or of a word lists the gitmojis, narrowed as the code is
 * typed; ↑/↓ move, Enter or Tab insert the emoji or its code (per `mode`), Escape closes.
 *
 * Call `update` after every change and cursor move, give `onKeyDown` the textarea's key events first
 * (it returns true when it handled one), call `close` on blur, and render `popup`.
 */
export function useGitmojiSuggest(
  textareaRef: React.RefObject<HTMLTextAreaElement | null>,
  mode: 'emoji' | 'code' | undefined,
  onMessageChange: (message: string) => void,
) {
  const [open, setOpen] = useState<OpenState | null>(null);
  // The `:` Escape closed the list for, so it stays closed while that code is typed on
  const dismissedRef = useRef<number | null>(null);
  const openRef = useRef(open);
  openRef.current = open;

  const close = () => setOpen(null);

  const update = (text?: string) => {
    const el = textareaRef.current;
    if (!mode || !el || el.selectionStart !== el.selectionEnd) { setOpen(null); return; }
    const value = text ?? el.value;
    const found = gitmojiQueryAt(value, el.selectionStart);
    if (!found) { dismissedRef.current = null; setOpen(null); return; }
    if (dismissedRef.current === found.start) { setOpen(null); return; }
    const items = filterGitmojis(gitmojis, found.query);
    if (items.length === 0) { setOpen(null); return; }
    const prev = openRef.current;
    const same = prev && prev.start === found.start && prev.query === found.query;
    setOpen({ start: found.start, query: found.query, items, index: same ? prev.index : 0, position: listPosition(el, found.start) });
  };

  const pick = (g: Gitmoji) => {
    const el = textareaRef.current;
    const state = openRef.current;
    if (!el || !state || !mode) return;
    const { message, caret } = insertGitmojiAt(el.value, state.start, el.selectionStart, mode === 'code' ? g.code : g.emoji);
    onMessageChange(message);
    setOpen(null);
    requestAnimationFrame(() => {
      el.focus();
      el.selectionStart = el.selectionEnd = caret;
    });
  };

  const onKeyDown = (e: React.KeyboardEvent): boolean => {
    const state = openRef.current;
    if (!state || e.metaKey || e.ctrlKey || e.altKey) return false;
    const count = state.items.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const index = (state.index + (e.key === 'ArrowDown' ? 1 : count - 1)) % count;
      setOpen({ ...state, index });
      return true;
    }
    if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
      e.preventDefault();
      pick(state.items[state.index]);
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      dismissedRef.current = state.start;
      setOpen(null);
      return true;
    }
    return false;
  };

  // Keep the highlighted entry in view as the arrows move it
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${open.index}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open?.index, open?.items]);

  // The list is placed by the cursor once: resizing the view would leave it elsewhere
  useEffect(() => {
    if (!open) return;
    const onResize = () => setOpen(null);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [!!open]);

  const popup = open && (
    <div ref={listRef} style={{ ...styles.list, ...open.position }} role="listbox">
      {open.items.map((g, i) => (
        <div
          key={g.code}
          data-index={i}
          role="option"
          aria-selected={i === open.index}
          style={{ ...styles.item, ...(i === open.index ? styles.itemActive : null) }}
          // Keeps the focus, and the cursor, in the message box
          onMouseDown={e => { e.preventDefault(); pick(g); }}
          onMouseEnter={() => setOpen({ ...open, index: i })}
          title={g.description}
        >
          <span style={styles.emoji}>{g.emoji}</span>
          <span style={styles.code}>{g.code}</span>
          <span style={styles.description}>{g.description}</span>
        </div>
      ))}
    </div>
  );

  return { update, onKeyDown, close, popup };
}

/** Below the line of the textarea's character at `index`, or above it when there's no room below. */
function listPosition(el: HTMLTextAreaElement, index: number): React.CSSProperties {
  const caret = caretOffset(el, index);
  const box = el.getBoundingClientRect();
  const lineTop = box.top + caret.top - el.scrollTop;
  const lineBottom = lineTop + caret.height;
  const width = Math.min(LIST_WIDTH, window.innerWidth - 8);
  const left = Math.max(4, Math.min(box.left + caret.left, window.innerWidth - width - 4));
  const roomBelow = window.innerHeight - lineBottom - 8;
  const roomAbove = lineTop - 8;
  if (roomBelow >= Math.min(LIST_MAX_HEIGHT, roomAbove)) {
    return { top: lineBottom + 2, left, width, maxHeight: Math.min(LIST_MAX_HEIGHT, roomBelow) };
  }
  return { bottom: window.innerHeight - lineTop + 2, left, width, maxHeight: Math.min(LIST_MAX_HEIGHT, roomAbove) };
}

/**
 * Where the character at `index` sits inside the textarea, measured on a hidden copy of it with the
 * same font, padding and wrapping: a textarea doesn't tell where its cursor is drawn.
 */
function caretOffset(el: HTMLTextAreaElement, index: number): { top: number; left: number; height: number } {
  const style = getComputedStyle(el);
  const mirror = document.createElement('div');
  for (const prop of [
    'boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
    'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderStyle',
    'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'textTransform', 'tabSize',
  ] as const) {
    mirror.style[prop] = style[prop];
  }
  Object.assign(mirror.style, { position: 'absolute', visibility: 'hidden', top: '0', left: '-9999px', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', overflow: 'hidden' });
  mirror.textContent = el.value.slice(0, index);
  const marker = document.createElement('span');
  marker.textContent = el.value.slice(index, index + 1) || '.';
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const result = { top: marker.offsetTop, left: marker.offsetLeft, height: marker.offsetHeight || parseFloat(style.lineHeight) || 18 };
  mirror.remove();
  return result;
}

const styles = {
  list: {
    position: 'fixed' as const, zIndex: 1000, overflowY: 'auto' as const, padding: '4px', boxSizing: 'border-box' as const,
    background: 'var(--vscode-editorSuggestWidget-background, var(--vscode-dropdown-background))',
    border: '1px solid var(--vscode-editorSuggestWidget-border, var(--vscode-panel-border))', borderRadius: '4px',
    boxShadow: '0 4px 12px var(--vscode-widget-shadow, rgba(0,0,0,0.3))',
  } as React.CSSProperties,
  item: {
    display: 'flex', alignItems: 'center', gap: '8px', padding: '3px 8px', borderRadius: '3px', cursor: 'pointer',
    fontSize: '12px', color: 'var(--vscode-editorSuggestWidget-foreground, inherit)', whiteSpace: 'nowrap' as const,
  } as React.CSSProperties,
  itemActive: {
    background: 'var(--vscode-editorSuggestWidget-selectedBackground, var(--vscode-list-activeSelectionBackground))',
    color: 'var(--vscode-editorSuggestWidget-selectedForeground, var(--vscode-list-activeSelectionForeground))',
  } as React.CSSProperties,
  emoji: { width: '18px', textAlign: 'center' as const, flexShrink: 0 } as React.CSSProperties,
  code: { flexShrink: 0 } as React.CSSProperties,
  description: { marginLeft: 'auto', paddingLeft: '8px', opacity: 0.6, overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 } as React.CSSProperties,
};
