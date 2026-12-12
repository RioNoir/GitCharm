import type { GitRunner } from './historyRewrite';

// Pulling with local changes, as JetBrains IDEs do (#161): git's own --autostash stashes the changes to tracked
// files, runs the pull (or the merge or rebase after a fetch), and applies the stash again.
//
// Kept free of vscode and simple-git so it runs, with real git, under the acceptance tests in test/.

/** Whether some tracked file has uncommitted changes, staged or not: what --autostash would stash. */
export async function hasTrackedChanges(git: GitRunner): Promise<boolean> {
  return (await git(['status', '--porcelain', '--untracked-files=no'])).trim() !== '';
}

async function stashTop(git: GitRunner): Promise<string> {
  try {
    return (await git(['rev-parse', '-q', '--verify', 'refs/stash'])).trim();
  } catch {
    return '';
  }
}

/**
 * Runs `args`, a git command given --autostash. Resolves 'restored' when the changes were put back (or there
 * were none), 'kept' when putting them back conflicted: git then still exits 0, leaving the conflicts marked
 * in the files and the changes in a stash entry of their own. Rejects, as git does, when the command itself
 * fails; a rebase stopped on a conflict puts the changes back once it is continued or aborted.
 */
export async function runWithAutostash(git: GitRunner, args: string[]): Promise<'restored' | 'kept'> {
  const before = await stashTop(git);
  await git(args);
  const after = await stashTop(git);
  return after && after !== before ? 'kept' : 'restored';
}
