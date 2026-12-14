import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addBookmark, addFolder, createEmptyDocument, deleteNode, documentFromSnapshot,
  listDeletedNodes, mergeDocuments, restoreNode, resolveConflict, updateNodeField,
} from '../edge/shared/collaborative-bookmarks.js';

const now = new Date('2026-12-14T00:00:00.000Z');
const snapshot = (title = 'Example') => ({
  schemaVersion: 1,
  source: 'microsoft-edge',
  createdAt: now.toISOString(),
  root: { id: '0', title: '', type: 'folder', children: [
    { id: '1', title: 'Favorites', type: 'folder', children: [
      { id: '2', title, type: 'bookmark', url: 'https://example.com/', dateAdded: 1 },
    ] },
  ] },
});

function initial() { return documentFromSnapshot(snapshot(), { actorId: 'edge-A', now }); }

test('creates stable IDs from Edge and keeps the tree structure', () => {
  const doc = initial();
  assert.equal(doc.nodes['edge:2'].parentId, 'edge:1');
  assert.equal(doc.nodes['edge:2'].url, 'https://example.com/');
  assert.equal(doc.nodes['edge:1'].sourceIds.edge, '1');
});

test('Safari can add a bookmark and a folder to the shared document', () => {
  let doc = initial();
  doc = addFolder(doc, { id: 'folder-safari', title: 'Safari', parentId: 'luqi-root', actorId: 'safari-B', now });
  doc = addBookmark(doc, { id: 'bookmark-safari', title: 'OpenAI', url: 'https://openai.com', parentId: 'folder-safari', actorId: 'safari-B', now });
  assert.equal(doc.nodes['bookmark-safari'].parentId, 'folder-safari');
});

test('deletion creates tombstones and can be restored', () => {
  let doc = initial();
  doc = deleteNode(doc, 'edge:1', { actorId: 'safari-B', now });
  assert.equal(doc.nodes['edge:1'].deleted, true);
  assert.equal(doc.nodes['edge:2'].deleted, true);
  assert.equal(listDeletedNodes(doc).length, 2);
  doc = restoreNode(doc, 'edge:1', { actorId: 'safari-B', now });
  assert.equal(doc.nodes['edge:1'].deleted, false);
  assert.equal(doc.nodes['edge:2'].deleted, false);
});

test('a stale Edge snapshot cannot resurrect a Safari tombstone', () => {
  const before = initial();
  const deleted = deleteNode(before, 'edge:2', { actorId: 'safari-B', now });
  const staleEdge = documentFromSnapshot(snapshot(), { actorId: 'edge-A', previousDocument: deleted, now });
  assert.equal(staleEdge.nodes['edge:2'].deleted, true);
});

test('concurrent edits merge deterministically and preserve a conflict copy', () => {
  const base = initial();
  const a = updateNodeField(base, 'edge:2', 'title', 'Edge title', { actorId: 'edge-A', now });
  const b = updateNodeField(base, 'edge:2', 'title', 'Safari title', { actorId: 'safari-B', now });
  const merged1 = mergeDocuments(a, b, { now });
  const merged2 = mergeDocuments(b, a, { now });
  assert.equal(merged1.nodes['edge:2'].title, merged2.nodes['edge:2'].title);
  assert.ok(merged1.conflicts.some((item) => item.nodeId === 'edge:2' && item.field === 'title'));
  const conflict = merged1.conflicts.find((item) => item.nodeId === 'edge:2' && item.field === 'title');
  const resolved = resolveConflict(merged1, conflict.key, 'loser', { actorId: 'edge-A', now });
  assert.equal(resolved.nodes['edge:2'].title, conflict.loser);
  assert.equal(resolved.conflicts.find((item) => item.key === conflict.key).resolved, true);
});

test('a concurrent edit cannot resurrect a deleted bookmark', () => {
  const base = initial();
  const deleted = deleteNode(base, 'edge:2', { actorId: 'edge-A', now });
  const edited = updateNodeField(base, 'edge:2', 'title', 'Edited while offline', { actorId: 'safari-B', now });
  const merged = mergeDocuments(deleted, edited, { now });
  assert.equal(merged.nodes['edge:2'].deleted, true);
  assert.equal(merged.nodes['edge:2'].title, 'Edited while offline');
});

test('different vault IDs cannot be merged', () => {
  const a = initial();
  const b = createEmptyDocument({ vaultId: 'another-vault', actorId: 'other', now });
  assert.throws(() => mergeDocuments(a, b), /different vaults/);
});

test('restoring a historical version is a new revision and tombstones later additions', async () => {
  const { restoreDocumentVersion } = await import('../edge/shared/collaborative-bookmarks.js');
  const historical = initial();
  const current = addBookmark(historical, { id: 'later-bookmark', title: 'Later', url: 'https://later.example', actorId: 'safari-B', now });
  const restored = restoreDocumentVersion(current, historical, { actorId: 'edge-A', now });
  assert.ok(restored.revision > current.revision);
  assert.equal(restored.nodes['edge:2'].deleted, false);
  assert.equal(restored.nodes['later-bookmark'].deleted, true);
  assert.ok(restored.vector['edge-A'] > (current.vector['edge-A'] ?? 0));
});
