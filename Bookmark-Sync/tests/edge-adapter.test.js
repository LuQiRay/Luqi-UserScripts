import test from 'node:test';
import assert from 'node:assert/strict';
import { createSnapshot } from '../edge/shared/bookmark-model.js';
import { addBookmark, deleteNode, documentFromSnapshot } from '../edge/shared/collaborative-bookmarks.js';
import { applyDocumentToEdge } from '../edge/background/edge-adapter.js';

function mockChrome() {
  const root = { id: '0', title: '', children: [
    { id: '1', parentId: '0', index: 0, title: 'Folder', children: [
      { id: '2', parentId: '1', index: 0, title: 'Example', url: 'https://example.com' },
    ] },
  ] };
  const calls = [];
  let nextId = 3;
  const find = (id, node = root) => {
    if (String(node.id) === String(id)) return node;
    for (const child of node.children ?? []) { const result = find(id, child); if (result) return result; }
    return null;
  };
  const remove = (id, parent = root) => {
    const index = (parent.children ?? []).findIndex((node) => String(node.id) === String(id));
    if (index >= 0) return parent.children.splice(index, 1)[0];
    for (const child of parent.children ?? []) { const result = remove(id, child); if (result) return result; }
    return null;
  };
  const api = { bookmarks: {
    async getTree() { return [structuredClone(root)]; },
    async create(details) {
      const parent = find(details.parentId);
      const node = { id: String(nextId++), parentId: String(details.parentId), index: parent.children.length, title: details.title, ...(details.url ? { url: details.url } : { children: [] }) };
      parent.children.push(node); calls.push(['create', node.id]); return node;
    },
    async update(id, patch) { const node = find(id); Object.assign(node, patch); calls.push(['update', id, patch]); return node; },
    async move(id, details) { const node = remove(id); const parent = find(details.parentId); node.parentId = String(details.parentId); parent.children.splice(Math.min(details.index, parent.children.length), 0, node); calls.push(['move', id]); return node; },
    async remove(id) { remove(id); calls.push(['remove', id]); },
    async removeTree(id) { remove(id); calls.push(['removeTree', id]); },
  } };
  return { api, calls, find: (id) => find(id) };
}

const snapshot = createSnapshot([{ id: '0', title: '', children: [
  { id: '1', title: 'Folder', children: [{ id: '2', title: 'Example', url: 'https://example.com' }] },
] }]);

test('applies Safari additions and edits back into Edge and stores Edge IDs', async () => {
  const mock = mockChrome();
  let doc = documentFromSnapshot(snapshot, { actorId: 'edge-A' });
  doc = addBookmark(doc, { id: 'safari-new', title: 'New from Safari', url: 'https://new.example', parentId: 'edge:1', actorId: 'safari-B' });
  doc.nodes['edge:2'].title = 'Edited remotely';
  const result = await applyDocumentToEdge(doc, mock.api);
  assert.ok(mock.calls.some(([kind]) => kind === 'create'));
  assert.ok(mock.calls.some(([kind]) => kind === 'update'));
  assert.ok(result.nodes['safari-new'].sourceIds.edge);
});

test('applies tombstones by removing the matching Edge bookmark', async () => {
  const mock = mockChrome();
  const doc = documentFromSnapshot(snapshot, { actorId: 'edge-A' });
  const deleted = deleteNode(doc, 'edge:2', { actorId: 'safari-B' });
  await applyDocumentToEdge(deleted, mock.api);
  assert.ok(mock.calls.some(([kind, id]) => kind === 'remove' && id === '2'));
});
