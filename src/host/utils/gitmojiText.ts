import { gitmojis } from 'gitmojis';

/** Shared by the host and the webviews: no vscode import here. */

/** gitcharm.gitmoji: what the Commit Panel's Gitmoji button and `:` completion insert. */
export type GitmojiMode = 'off' | 'emoji' | 'code';

export function toGitmojiMode(value: unknown): GitmojiMode {
  return value === 'emoji' || value === 'code' ? value : 'off';
}

const EMOJI_BY_CODE = new Map<string, string>(gitmojis.map(g => [g.code, g.emoji]));

/**
 * A commit message as shown, not as stored: with gitcharm.showGitmojiAsEmoji on, the gitmoji codes
 * in it (`:bug:`) appear as their emoji (🐛). Other `:words:` stay, and with the setting off the
 * message is shown as written. Never apply it to a message about to be edited or written back.
 */
export function displayGitmojis(message: string, asEmoji: boolean): string {
  if (!asEmoji || !message.includes(':')) return message;
  return message.replace(/:[a-z0-9_+-]+:/g, code => EMOJI_BY_CODE.get(code) ?? code);
}
