import { gitmojis } from 'gitmojis';

/** Shared by the host and the webviews: no vscode import here. */

/** gitcharm.gitmoji: whether commit messages show gitmoji codes as their emoji. */
export type GitmojiMode = 'off' | 'emoji' | 'code';

export function toGitmojiMode(value: unknown): GitmojiMode {
  return value === 'emoji' || value === 'code' ? value : 'off';
}

const EMOJI_BY_CODE = new Map<string, string>(gitmojis.map(g => [g.code, g.emoji]));

/**
 * A commit message as shown, not as stored: with the setting on `emoji`, the gitmoji codes in it
 * (`:bug:`) appear as their emoji (🐛). Other `:words:` stay, and so does everything in other modes,
 * which show the message as written. Never apply it to a message about to be edited or written back.
 */
export function displayGitmojis(message: string, mode: GitmojiMode): string {
  if (mode !== 'emoji' || !message.includes(':')) return message;
  return message.replace(/:[a-z0-9_+-]+:/g, code => EMOJI_BY_CODE.get(code) ?? code);
}
