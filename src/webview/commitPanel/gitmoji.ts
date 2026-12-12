/**
 * A gitmoji at the start of a commit message: an emoji (with its variation selectors, skin tones
 * and zero-width joiners, as in 🧑‍💻) or a `:code:`, and the spaces after it.
 */
const LEADING_GITMOJI = /^\s*(?::[a-z0-9_+-]+:|\p{Extended_Pictographic}(?:️|\p{Emoji_Modifier}|‍\p{Extended_Pictographic})*)[ \t]*/u;

/**
 * Starts `message` with `gitmoji`, replacing the gitmoji it already starts with, if any, so picking
 * another one swaps it rather than piling them up. Returns the new message and where the cursor
 * goes: just after the gitmoji and its space.
 */
export function applyGitmojiPrefix(message: string, gitmoji: string): { message: string; caret: number } {
  const rest = message.replace(LEADING_GITMOJI, '');
  const prefix = `${gitmoji} `;
  return { message: prefix + rest, caret: prefix.length };
}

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
 * Replaces the code typed from `start` to `caret` with `gitmoji` and a space (unless one follows
 * already). Returns the new message and the cursor, after that space.
 */
export function insertGitmojiAt(text: string, start: number, caret: number, gitmoji: string): { message: string; caret: number } {
  const after = text.slice(caret);
  const space = after.startsWith(' ') ? '' : ' ';
  return { message: text.slice(0, start) + gitmoji + space + after, caret: start + gitmoji.length + 1 };
}
