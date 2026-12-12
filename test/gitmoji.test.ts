// Unit tests for the gitmojis in the commit message (#158): inserting one, from the Gitmoji button or the `:` completion.
//
//   npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gitmojis } from 'gitmojis';
import { filterGitmojis, gitmojiQueryAt, insertGitmojiAt } from '../src/webview/commitPanel/gitmoji.ts';

test('a colon at the start of the message or of a word starts a code', () => {
  assert.deepEqual(gitmojiQueryAt(':', 1), { start: 0, query: '' });
  assert.deepEqual(gitmojiQueryAt(':Bu', 3), { start: 0, query: 'bu' });
  assert.deepEqual(gitmojiQueryAt('Fix it :spa', 11), { start: 7, query: 'spa' });
  assert.deepEqual(gitmojiQueryAt('First line\n:bug', 15), { start: 11, query: 'bug' });
});

test('a colon inside a word, a finished code or text after the code starts nothing', () => {
  assert.equal(gitmojiQueryAt('fix:', 4), null);
  assert.equal(gitmojiQueryAt('feat(ui): add', 13), null);
  assert.equal(gitmojiQueryAt(':bug:', 5), null);
  assert.equal(gitmojiQueryAt(':bug Fix', 8), null);
  // Only the text before the cursor counts
  assert.deepEqual(gitmojiQueryAt(':bug Fix', 4), { start: 0, query: 'bug' });
});

test('matches by code first, then inside the code, then by description', () => {
  const list = [
    { code: ':sparkles:', description: 'Introduce new features.' },
    { code: ':bug:', description: 'Fix a bug.' },
    { code: ':ambulance:', description: 'Critical hotfix.' },
    { code: ':debug:', description: 'Add logs.' },
  ];
  assert.deepEqual(filterGitmojis(list, 'bug').map(g => g.code), [':bug:', ':debug:']);
  assert.deepEqual(filterGitmojis(list, 'FIX').map(g => g.code), [':bug:', ':ambulance:']);
  assert.equal(filterGitmojis(list, '').length, 4);
  assert.deepEqual(filterGitmojis(list, 'zzz'), []);
});

test('every gitmoji is found by its own code', () => {
  for (const g of gitmojis) {
    assert.equal(filterGitmojis(gitmojis, g.code.slice(1, -1))[0].code, g.code);
  }
});

test('the typed code is replaced by the gitmoji and a space, with the cursor after them', () => {
  assert.deepEqual(insertGitmojiAt(':bu', 0, 3, '🐛'), { message: '🐛 ', caret: 3 });
  assert.deepEqual(insertGitmojiAt('Fix :bu', 4, 7, ':bug:'), { message: 'Fix :bug: ', caret: 10 });
  assert.deepEqual(insertGitmojiAt(':bu Fix', 0, 3, '🐛'), { message: '🐛 Fix', caret: 3 });
  assert.deepEqual(insertGitmojiAt(':buFix', 0, 3, '🐛'), { message: '🐛 Fix', caret: 3 });
});

test('the button inserts at the cursor, with spaces so it does not stick to the words around it', () => {
  // Empty message, or no cursor yet: at the start
  assert.deepEqual(insertGitmojiAt('', 0, 0, '🐛'), { message: '🐛 ', caret: 3 });
  assert.deepEqual(insertGitmojiAt('Fix login', 0, 0, ':bug:'), { message: ':bug: Fix login', caret: 6 });
  // In the middle of the text
  assert.deepEqual(insertGitmojiAt('Fix login', 4, 4, '🐛'), { message: 'Fix 🐛 login', caret: 7 });
  assert.deepEqual(insertGitmojiAt('Fix login', 3, 3, '🐛'), { message: 'Fix 🐛 login', caret: 7 });
  // At the end
  assert.deepEqual(insertGitmojiAt('Fix login', 9, 9, '🐛'), { message: 'Fix login 🐛 ', caret: 13 });
  // Over a selection
  assert.deepEqual(insertGitmojiAt('Fix the login', 4, 7, ':bug:'), { message: 'Fix :bug: login', caret: 10 });
  // On a new line
  assert.deepEqual(insertGitmojiAt('Title\n', 6, 6, '🐛'), { message: 'Title\n🐛 ', caret: 9 });
});
