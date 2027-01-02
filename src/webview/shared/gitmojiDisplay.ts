import { displayGitmojis } from '../../host/utils/gitmojiText';

// Injected by getWebviewHtml(): gitcharm.showGitmojiAsEmoji when the view was opened (a change asks to reload).
const asEmoji = (window as unknown as { __GITCHARM_GITMOJI_AS_EMOJI__?: boolean }).__GITCHARM_GITMOJI_AS_EMOJI__ ?? true;

/**
 * A commit message as shown: gitmoji codes as their emoji when gitcharm.showGitmojiAsEmoji is on, as
 * written otherwise. Only for display — a message to edit or write back must stay as stored.
 */
export function showMessage(message: string): string {
  return displayGitmojis(message, asEmoji);
}
