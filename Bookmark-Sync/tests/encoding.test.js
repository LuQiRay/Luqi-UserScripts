import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeUtf8Base64, encodeUtf8Base64 } from '../edge/shared/encoding.js';

test('UTF-8 Base64 preserves Chinese and emoji', () => {
  const source = '陆柒 · Safari 书签同步 🚀';
  assert.equal(decodeUtf8Base64(encodeUtf8Base64(source)), source);
});
