import test from 'node:test';
import assert from 'node:assert/strict';
import { countNodes, createSnapshot, flattenBookmarks, isSafeToOpenBookmarkUrl, validateSnapshot } from '../edge/shared/bookmark-model.js';

const edgeTree = [{
  id: '0', title: '', children: [
    { id: '1', title: '书签栏', children: [
      { id: '11', title: 'OpenAI 中文', url: 'https://openai.com/zh-Hans/', dateAdded: 1700000000000 },
      { id: '12', title: '子文件夹', children: [
        { id: '121', title: '测试 & 特殊字符 🚀', url: 'https://example.com/?q=%E4%B8%AD%E6%96%87' },
      ] },
    ] },
    { id: '2', title: '其他书签', children: [] },
  ],
}];

test('createSnapshot preserves IDs, folder order, titles and timestamps', () => {
  const snapshot = createSnapshot(edgeTree, { now: new Date('2026-12-14T00:00:00.000Z') });
  assert.equal(snapshot.root.id, '0');
  assert.equal(snapshot.root.children[0].title, '书签栏');
  assert.equal(snapshot.root.children[0].children[0].id, '11');
  assert.equal(snapshot.root.children[0].children[0].dateAdded, 1700000000000);
  assert.equal(snapshot.root.children[0].children[1].children[0].title, '测试 & 特殊字符 🚀');
  assert.equal(snapshot.createdAt, '2026-12-14T00:00:00.000Z');
});

test('flattenBookmarks returns folder paths and preserves order', () => {
  const snapshot = createSnapshot(edgeTree);
  const records = flattenBookmarks(snapshot);
  assert.deepEqual(records.map((item) => item.id), ['11', '121']);
  assert.deepEqual(records[1].folderPath, ['书签栏', '子文件夹']);
});

test('countNodes counts folders and bookmarks', () => {
  const snapshot = createSnapshot(edgeTree);
  assert.deepEqual(countNodes(snapshot), { folders: 4, bookmarks: 2, total: 6 });
});

test('invalid bookmark URLs and missing IDs are rejected', () => {
  assert.throws(() => createSnapshot([{ id: '0', children: [{ id: 'x', title: 'bad', url: 'not a url' }] }]), /URL is invalid/);
  assert.throws(() => createSnapshot([{ id: '0', children: [{ title: 'missing id', url: 'https://example.com' }] }]), /missing id/);
});

test('validateSnapshot rejects unknown schema versions', () => {
  const snapshot = createSnapshot(edgeTree);
  assert.throws(() => validateSnapshot({ ...snapshot, schemaVersion: 99 }), /Unsupported snapshot schema/);
});

test('normalizer preserves Edge-internal and bookmarklet URLs but marks them unsafe to open', () => {
  const snapshot = createSnapshot([{ id: '0', children: [
    { id: '1', title: 'Edge settings', url: 'edge://settings' },
    { id: '2', title: 'Bookmarklet', url: 'javascript:alert(1)' },
    { id: '3', title: 'Web', url: 'https://example.com' },
  ] }]);
  const records = flattenBookmarks(snapshot);
  assert.equal(records[0].url, 'edge://settings');
  assert.equal(records[1].url, 'javascript:alert(1)');
  assert.equal(isSafeToOpenBookmarkUrl(records[0].url), false);
  assert.equal(isSafeToOpenBookmarkUrl(records[1].url), false);
  assert.equal(isSafeToOpenBookmarkUrl(records[2].url), true);
});
