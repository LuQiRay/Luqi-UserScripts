import test from 'node:test';
import assert from 'node:assert/strict';
import { documentFromSnapshot, addBookmark } from '../edge/shared/collaborative-bookmarks.js';
import { RecoveryManager } from '../edge/shared/recovery.js';

const passphrase = 'LuQi-recovery-passphrase-2026';
const snapshot = [{ id: '0', title: '', children: [{ id: '1', title: 'Example', url: 'https://example.com' }] }];

function memoryStorage() {
  const data = {};
  return {
    data,
    async get(key) { return { [key]: data[key] }; },
    async set(value) { Object.assign(data, value); },
  };
}

test('recovery points are encrypted and can restore an earlier document', async () => {
  const storage = memoryStorage();
  const manager = new RecoveryManager({ storage, passphrase, limit: 3, cryptoOptions: { iterations: 100_000 } });
  const original = documentFromSnapshot({ schemaVersion: 1, source: 'microsoft-edge', createdAt: new Date().toISOString(), root: { id: '0', title: '', type: 'folder', children: [{ id: '1', title: 'Example', type: 'bookmark', url: 'https://example.com' }] } }, { actorId: 'edge-A' });
  const backup = await manager.create(original, { reason: 'before-edit' });
  const changed = addBookmark(original, { id: 'safari-new', title: 'New', url: 'https://new.example', actorId: 'safari-B' });
  assert.equal(JSON.stringify(storage.data).includes('https://example.com'), false);
  const restored = await manager.restore(backup.id);
  assert.equal(restored.nodes['safari-new'], undefined);
  assert.equal(restored.nodes['edge:1'].url, 'https://example.com');
  assert.ok(changed.nodes['safari-new']);
});

test('recovery retention is bounded', async () => {
  const storage = memoryStorage();
  const manager = new RecoveryManager({ storage, passphrase, limit: 2, cryptoOptions: { iterations: 100_000 } });
  const doc = documentFromSnapshot({ schemaVersion: 1, source: 'microsoft-edge', createdAt: new Date().toISOString(), root: { id: '0', title: '', type: 'folder', children: [] } }, { actorId: 'edge-A' });
  await manager.create(doc);
  await manager.create(doc);
  await manager.create(doc);
  assert.equal((await manager.list()).length, 2);
});
