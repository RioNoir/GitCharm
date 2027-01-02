import * as vscode from 'vscode';
import { displayGitmojis, toGitmojiMode, type GitmojiMode } from './gitmojiText';

/** gitcharm.gitmoji, as set now. */
export function gitmojiMode(): GitmojiMode {
  return toGitmojiMode(vscode.workspace.getConfiguration('gitcharm').get<string>('gitmoji', 'off'));
}

/** gitcharm.showGitmojiAsEmoji, as set now. */
export function showGitmojiAsEmoji(): boolean {
  return vscode.workspace.getConfiguration('gitcharm').get<boolean>('showGitmojiAsEmoji', true);
}

/** A commit message as the host shows it (blame, file history), per gitcharm.showGitmojiAsEmoji. */
export function displayCommitMessage(message: string): string {
  return displayGitmojis(message, showGitmojiAsEmoji());
}
