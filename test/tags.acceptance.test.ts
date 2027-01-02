// Acceptance tests for reading tags, against real git: clicking one in the Log's sidebar goes to the
// commit it points at, which for an annotated tag isn't the object the ref holds (#169).
//
//   npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseTagList, TAG_LIST_ARGS } from '../src/host/git/tags.ts';
import { runner } from './helpers/gitRunner.ts';

test('a tag gives the commit it points at, lightweight or annotated', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gitcharm-tags-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = runner(root);
  await git(['init', '-q', '-b', 'main']);
  await git(['commit', '-q', '--allow-empty', '-m', 'first']);
  const first = (await git(['rev-parse', 'HEAD'])).trim();
  await git(['tag', 'light']);
  await git(['tag', '-a', 'release/v1', '-m', 'Version\t1']);
  await git(['commit', '-q', '--allow-empty', '-m', 'second']);
  // A branch of the same name makes git's short ref name ambiguous
  await git(['branch', 'light']);
  await git(['tag', 'tree-tag', 'HEAD^{tree}']);

  const tags = new Map(parseTagList(await git(TAG_LIST_ARGS)).map(tag => [tag.name, tag]));
  assert.deepEqual([...tags.keys()].sort(), ['light', 'release/v1', 'tree-tag']);
  assert.equal(tags.get('light')!.commitHash, first);
  assert.equal(tags.get('release/v1')!.commitHash, first);
  assert.ok(!first.startsWith(tags.get('release/v1')!.hash), 'an annotated tag has an object of its own');
  assert.match(tags.get('release/v1')!.message!, /Version\t1/);
  assert.equal(tags.get('tree-tag')!.commitHash, undefined);
});

test('no tags, no entries', () => {
  assert.deepEqual(parseTagList(''), []);
});
