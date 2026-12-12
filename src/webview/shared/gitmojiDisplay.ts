import { displayGitmojis, toGitmojiMode } from '../../host/utils/gitmojiText';

// Injected by getWebviewHtml(): gitcharm.gitmoji when the view was opened (a change asks to reload).
const mode = toGitmojiMode((window as unknown as { __GITCHARM_GITMOJI__?: string }).__GITCHARM_GITMOJI__);

/**
 * A commit message as shown: gitmoji codes as their emoji when gitcharm.gitmoji is `emoji`, as
 * written otherwise. Only for display — a message to edit or write back must stay as stored.
 */
export function showMessage(message: string): string {
  return displayGitmojis(message, mode);
}
