import * as vscode from 'vscode';
import { displayGitmojis, toGitmojiMode, type GitmojiMode } from './gitmojiText';

/** gitcharm.gitmoji, as set now. */
export function gitmojiMode(): GitmojiMode {
  return toGitmojiMode(vscode.workspace.getConfiguration('gitcharm').get<string>('gitmoji', 'off'));
}

/** A commit message as the host shows it (blame, file history), per gitcharm.gitmoji. */
export function displayCommitMessage(message: string): string {
  return displayGitmojis(message, gitmojiMode());
}
