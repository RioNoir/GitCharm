/** A `:` typed at the start of the message or of a word, and the code typed after it, up to the cursor. */
const TYPED_CODE = /(?:^|\s):([a-z0-9_+-]*)$/i;

/**
 * The gitmoji code being typed just before `caret`, as in `:bu`: where its `:` is and the text after
 * it, lowercased. Null when the cursor isn't right after one: a colon inside a word (`fix:`) doesn't count.
 */
export function gitmojiQueryAt(text: string, caret: number): { start: number; query: string } | null {
  const m = TYPED_CODE.exec(text.slice(0, caret));
  if (!m) return null;
  return { start: caret - m[1].length - 1, query: m[1].toLowerCase() };
}

interface GitmojiLike { code: string; description: string }

/**
 * The gitmojis matching `query`: first those whose code starts with it, then those whose code
 * contains it, then those whose description does. All of them for an empty query.
 */
export function filterGitmojis<T extends GitmojiLike>(list: readonly T[], query: string): T[] {
  const q = query.toLowerCase();
  if (!q) return [...list];
  const starts: T[] = [];
  const contains: T[] = [];
  const described: T[] = [];
  for (const g of list) {
    const name = g.code.replace(/^:|:$/g, '');
    if (name.startsWith(q)) starts.push(g);
    else if (name.includes(q)) contains.push(g);
    else if (g.description.toLowerCase().includes(q)) described.push(g);
  }
  return [...starts, ...contains, ...described];
}

/**
 * Puts `gitmoji` in place of the text from `start` to `end` (the code typed after `:`, the selection,
 * or nothing at the cursor), with a space after it unless one follows already, and one before it when
 * it would otherwise stick to a word. Returns the new message and the cursor, after the space.
 */
export function insertGitmojiAt(text: string, start: number, end: number, gitmoji: string): { message: string; caret: number } {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const trail = after.startsWith(' ') ? '' : ' ';
  const inserted = before + lead + gitmoji;
  return { message: inserted + trail + after, caret: inserted.length + 1 };
}
