// Acceptance tests for the history of a file and of selected lines, against real git (#175).
//
//   npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  fileHistoryArgs, lineHistoryArgs, parseFileHistory, parseLineHistory, selectedLines, toCommittedLines, uncommittedDiffArgs, type LineRange,
} from '../src/host/git/fileHistory.ts';
import { runner } from './helpers/gitRunner.ts';

type T = { after: (fn: () => void) => void };

/** A repo whose 'new name.txt' was 'old.txt': line 2 changed before the rename, line 5 with it, line 8 after. */
async function repo(t: T) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gitcharm-file-history-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = runner(root);
  const lines = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`);
  const write = (name: string, content = lines) => fs.writeFileSync(path.join(root, name), content.join('\n') + '\n');
  const commit = async (message: string) => { await git(['add', '-A']); await git(['commit', '-q', '-m', message]); };
  await git(['init', '-q', '-b', 'main']);
  write('old.txt'); await commit('add');
  lines[1] = 'changed 2'; write('old.txt'); await commit('change 2');
  fs.rmSync(path.join(root, 'old.txt'));
  lines[4] = 'changed 5'; write('new name.txt'); await commit('rename, change 5');
  lines[7] = 'changed 8'; write('new name.txt'); await commit('change 8');
  const history = async (range: LineRange) => {
    const committed = toCommittedLines(await git(uncommittedDiffArgs('new name.txt')), range);
    return committed && parseLineHistory(await git(lineHistoryArgs('new name.txt', committed, 100)), 'new name.txt');
  };
  return { git, lines, write, history };
}

test('the history of a file has its path in each commit', async t => {
  const { git } = await repo(t);
  const entries = parseFileHistory(await git(fileHistoryArgs('new name.txt', 100)));
  assert.deepEqual(entries.map(e => [e.message, e.status, e.path, e.oldPath]), [
    ['change 8', 'M', 'new name.txt', undefined],
    ['rename, change 5', 'R', 'new name.txt', 'old.txt'],
    ['change 2', 'M', 'old.txt', undefined],
    ['add', 'A', 'old.txt', undefined],
  ]);
});

test('the history of lines has only the commits changing them, across a rename', async t => {
  const { history } = await repo(t);
  const summary = async (range: LineRange) => (await history(range))?.map(e => [e.message, e.status, e.path, e.oldPath]);
  assert.deepEqual(await summary({ start: 2, end: 2 }), [
    ['change 2', 'M', 'old.txt', undefined],
    ['add', 'A', 'old.txt', undefined],
  ]);
  assert.deepEqual(await summary({ start: 5, end: 8 }), [
    ['change 8', 'M', 'new name.txt', undefined],
    ['rename, change 5', 'R', 'new name.txt', 'old.txt'],
    ['add', 'A', 'old.txt', undefined],
  ]);
  const [latest] = (await history({ start: 5, end: 8 }))!;
  assert.match(latest.hash, /^[0-9a-f]{40}$/);
  assert.equal(latest.authorName, 'Test');
  assert.ok(latest.lines && latest.lines.start <= 8 && latest.lines.end >= 8);
});

test('selected lines are followed through the uncommitted changes around them', async t => {
  const { lines, write, history } = await repo(t);
  write('new name.txt', ['new a', 'new b', ...lines.slice(0, 3), ...lines.slice(4)]);
  // Line 8 of HEAD: two lines added above it, one deleted
  assert.deepEqual((await history({ start: 9, end: 9 }))?.map(e => e.message), ['change 8', 'add']);
  assert.equal(await history({ start: 1, end: 2 }), null);
  assert.deepEqual((await history({ start: 1, end: 4 }))?.map(e => e.message), ['change 2', 'add']);
});

test('maps lines through added, deleted and replaced hunks', () => {
  const diff = '@@ -2,2 +2 @@\n@@ -5,0 +5,2 @@\n@@ -8,2 +8,0 @@\n';
  const map = (start: number, end: number) => toCommittedLines(diff, { start, end });
  assert.deepEqual(map(1, 1), { start: 1, end: 1 });
  assert.deepEqual(map(2, 2), { start: 2, end: 3 });
  assert.deepEqual(map(3, 4), { start: 4, end: 5 });
  assert.equal(map(5, 6), null);
  assert.deepEqual(map(4, 7), { start: 5, end: 6 });
  assert.deepEqual(map(8, 9), { start: 7, end: 10 });
  assert.deepEqual(map(9, 9), { start: 10, end: 10 });
  assert.deepEqual(toCommittedLines('', { start: 3, end: 4 }), { start: 3, end: 4 });
});

test('a selection covers the lines git counts', () => {
  const doc = { lineCount: 11, lastLineEmpty: true };
  const sel = (startLine: number, endLine: number, endCharacter: number) => selectedLines({ startLine, endLine, endCharacter }, doc);
  assert.deepEqual(sel(1, 3, 4), { start: 2, end: 4 });
  // Up to the start of a line: not that line
  assert.deepEqual(sel(1, 3, 0), { start: 2, end: 3 });
  assert.deepEqual(sel(2, 2, 0), { start: 3, end: 3 });
  // The empty line after the last newline
  assert.deepEqual(sel(0, 10, 0), { start: 1, end: 10 });
  assert.deepEqual(sel(10, 10, 0), { start: 10, end: 10 });
  assert.equal(selectedLines({ startLine: 0, endLine: 0, endCharacter: 0 }, { lineCount: 1, lastLineEmpty: true }), null);
});
