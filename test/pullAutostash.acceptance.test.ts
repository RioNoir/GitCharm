// Acceptance tests for pulling with local changes (#161), against real git.
//
//   npm test
//
// Two clones of a bare remote: `other` pushes a commit to main, `mine` has local changes and pulls it, with the
// commands GitService runs: `pull [--rebase|--no-rebase|--ff-only] --autostash`, or, after VS Code's fetch,
// `merge --no-edit --autostash @{u}` and `rebase --autostash <upstream>`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { GitRunner } from '../src/host/git/historyRewrite.ts';
import { hasTrackedChanges, runWithAutostash } from '../src/host/git/autostash.ts';
import { runner } from './helpers/gitRunner.ts';

type T = { after: (fn: () => void) => void };

interface Setup {
  dir: string;
  git: GitRunner;
  other: { dir: string; git: GitRunner };
}

const LINES = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`);

/** A file of ten lines on main, cloned twice; `other` then changes `incomingLine` (1-based) and pushes it. */
async function setup(t: T, { incomingLine = 1, localCommit = false } = {}): Promise<Setup> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gitcharm-autostash-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const remoteDir = path.join(root, 'remote.git');
  const top = runner(root);
  await top(['init', '-q', '--bare', '-b', 'main', remoteDir]);
  const dir = path.join(root, 'mine');
  const otherDir = path.join(root, 'other');
  await top(['clone', '-q', remoteDir, dir]);
  const git = runner(dir);
  write(dir, 'file.txt', LINES);
  await git(['add', '-A']);
  await git(['commit', '-q', '-m', 'base']);
  await git(['push', '-q', '-u', 'origin', 'HEAD:main']);
  await git(['branch', '-q', '--set-upstream-to=origin/main']);
  await top(['clone', '-q', remoteDir, otherDir]);
  const other = runner(otherDir);
  write(otherDir, 'file.txt', LINES.map((l, i) => i === incomingLine - 1 ? `${l} (incoming)` : l));
  await other(['commit', '-q', '-am', 'incoming']);
  await other(['push', '-q', 'origin', 'main']);
  if (localCommit) {
    write(dir, 'local.txt', ['committed locally']);
    await git(['add', '-A']);
    await git(['commit', '-q', '-m', 'local']);
  }
  return { dir, git, other: { dir: otherDir, git: other } };
}

function write(dir: string, file: string, lines: string[]): void {
  fs.writeFileSync(path.join(dir, file), lines.join('\n') + '\n');
}

function read(dir: string, file: string): string {
  return fs.readFileSync(path.join(dir, file), 'utf8');
}

/** An uncommitted change to `line` (1-based) of file.txt, on top of what's there. */
function changeLine(dir: string, line: number, suffix = '(local)'): void {
  const lines = read(dir, 'file.txt').trimEnd().split('\n');
  lines[line - 1] = `${lines[line - 1]} ${suffix}`;
  write(dir, 'file.txt', lines);
}

const stashCount = async (git: GitRunner) => (await git(['stash', 'list'])).split('\n').filter(Boolean).length;
const headSubject = async (git: GitRunner) => (await git(['log', '-1', '--format=%s'])).trim();

test('tracked changes count, untracked files alone do not', async t => {
  const s = await setup(t);
  assert.equal(await hasTrackedChanges(s.git), false);
  write(s.dir, 'new.txt', ['untracked']);
  assert.equal(await hasTrackedChanges(s.git), false);
  changeLine(s.dir, 5);
  assert.equal(await hasTrackedChanges(s.git), true);
  await s.git(['add', 'file.txt']);
  assert.equal(await hasTrackedChanges(s.git), true, 'staged changes count too');
});

test('without --autostash, a rebase pull refuses local changes: the problem of #161', async t => {
  const s = await setup(t, { incomingLine: 1, localCommit: true });
  changeLine(s.dir, 8);
  await assert.rejects(s.git(['pull', '--rebase']), /unstaged changes|uncommitted changes|commit or stash/i);
});

test('pull --rebase --autostash rebases and puts the local changes back', async t => {
  const s = await setup(t, { incomingLine: 1, localCommit: true });
  changeLine(s.dir, 8);
  assert.equal(await runWithAutostash(s.git, ['pull', '--rebase', '--autostash']), 'restored');
  const text = read(s.dir, 'file.txt');
  assert.match(text, /line 1 \(incoming\)/);
  assert.match(text, /line 8 \(local\)/);
  assert.equal(await headSubject(s.git), 'local', 'the local commit is replayed on top');
  assert.equal(await stashCount(s.git), 0);
});

test('after a fetch, rebase --autostash onto the upstream does the same', async t => {
  const s = await setup(t, { incomingLine: 1, localCommit: true });
  changeLine(s.dir, 8);
  await s.git(['fetch', '-q']);
  assert.equal(await runWithAutostash(s.git, ['rebase', '--autostash', 'origin/main']), 'restored');
  assert.match(read(s.dir, 'file.txt'), /line 1 \(incoming\)[\s\S]*line 8 \(local\)/);
  assert.equal(await stashCount(s.git), 0);
});

test('a merge pull, and a merge of the upstream after a fetch, keep the local changes too', async t => {
  const a = await setup(t, { incomingLine: 1, localCommit: true });
  changeLine(a.dir, 8);
  assert.equal(await runWithAutostash(a.git, ['pull', '--no-rebase', '--no-edit', '--autostash']), 'restored');
  assert.match(read(a.dir, 'file.txt'), /line 1 \(incoming\)[\s\S]*line 8 \(local\)/);
  assert.equal((await a.git(['log', '-1', '--format=%p'])).trim().split(' ').length, 2, 'a merge commit');

  const b = await setup(t, { incomingLine: 1 });
  changeLine(b.dir, 8);
  await b.git(['fetch', '-q']);
  assert.equal(await runWithAutostash(b.git, ['merge', '--no-edit', '--autostash', '@{u}']), 'restored');
  assert.match(read(b.dir, 'file.txt'), /line 1 \(incoming\)[\s\S]*line 8 \(local\)/);
  assert.equal(await headSubject(b.git), 'incoming', 'fast-forwarded');
});

test('a fast-forward-only pull keeps the local changes', async t => {
  const s = await setup(t, { incomingLine: 1 });
  changeLine(s.dir, 8);
  assert.equal(await runWithAutostash(s.git, ['pull', '--ff-only', '--autostash']), 'restored');
  assert.match(read(s.dir, 'file.txt'), /line 1 \(incoming\)[\s\S]*line 8 \(local\)/);
});

test('local changes that conflict with the incoming ones are kept in the stash, the conflict marked', async t => {
  const s = await setup(t, { incomingLine: 3, localCommit: true });
  changeLine(s.dir, 3);
  assert.equal(await runWithAutostash(s.git, ['pull', '--rebase', '--autostash']), 'kept');
  assert.equal(await stashCount(s.git), 1, 'the changes stay in the stash');
  assert.match(read(s.dir, 'file.txt'), /<<<<<<<[\s\S]*line 3 \(incoming\)[\s\S]*line 3 \(local\)|<<<<<<<[\s\S]*line 3 \(local\)[\s\S]*line 3 \(incoming\)/);
  assert.equal(await headSubject(s.git), 'local', 'the pull itself went through');
});

test('an existing stash entry is not mistaken for a kept one', async t => {
  const s = await setup(t, { incomingLine: 1 });
  changeLine(s.dir, 5, '(stashed earlier)');
  await s.git(['stash', 'push', '-q', '-m', 'earlier']);
  changeLine(s.dir, 8);
  assert.equal(await runWithAutostash(s.git, ['pull', '--rebase', '--autostash']), 'restored');
  assert.equal(await stashCount(s.git), 1);
});
