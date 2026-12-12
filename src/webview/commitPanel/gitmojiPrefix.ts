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
