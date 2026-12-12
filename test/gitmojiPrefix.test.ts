// Unit tests for starting the commit message with a gitmoji (#158).
//
//   npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gitmojis } from 'gitmojis';
import { applyGitmojiPrefix } from '../src/webview/commitPanel/gitmojiPrefix.ts';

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
