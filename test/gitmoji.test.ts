// Unit tests for the gitmojis in the commit message (#158): the Gitmoji button's prefix and the `:` completion.
//
//   npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gitmojis } from 'gitmojis';
import { applyGitmojiPrefix, filterGitmojis, gitmojiQueryAt, insertGitmojiAt } from '../src/webview/commitPanel/gitmoji.ts';

test('an empty message gets the gitmoji and a space, with the cursor after them', () => {
  assert.deepEqual(applyGitmojiPrefix('', '🐛'), { message: '🐛 ', caret: 3 });
  assert.deepEqual(applyGitmojiPrefix('', ':bug:'), { message: ':bug: ', caret: 6 });
});

test('a message without a gitmoji keeps its text after the new one', () => {
  assert.equal(applyGitmojiPrefix('Fix the login form', '🐛').message, '🐛 Fix the login form');
  assert.equal(applyGitmojiPrefix('Fix the login form\n\nDetails', ':bug:').message, ':bug: Fix the login form\n\nDetails');
});

test('the gitmoji a message starts with is replaced, as emoji or as code', () => {
  assert.equal(applyGitmojiPrefix('✨ Add search', '🐛').message, '🐛 Add search');
  assert.equal(applyGitmojiPrefix(':sparkles: Add search', '🐛').message, '🐛 Add search');
  assert.equal(applyGitmojiPrefix('🐛 Add search', ':sparkles:').message, ':sparkles: Add search');
});

test('every gitmoji, emoji or code, is recognised as one to replace', () => {
  for (const g of gitmojis) {
    assert.equal(applyGitmojiPrefix(`${g.emoji} Text`, '🎨').message, '🎨 Text', g.emoji);
    assert.equal(applyGitmojiPrefix(`${g.code} Text`, '🎨').message, '🎨 Text', g.code);
  }
});

test('only a gitmoji at the very start is replaced', () => {
  assert.equal(applyGitmojiPrefix('Add search ✨', '🐛').message, '🐛 Add search ✨');
  assert.equal(applyGitmojiPrefix('Use a:b:c syntax', '🐛').message, '🐛 Use a:b:c syntax');
});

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
