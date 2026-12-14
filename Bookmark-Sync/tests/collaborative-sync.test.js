import test from 'node:test';
import assert from 'node:assert/strict';
import { addBookmark, updateNodeField } from '../edge/shared/collaborative-bookmarks.js';
import { createSnapshot } from '../edge/shared/bookmark-model.js';
import { encryptSnapshot, serializeEnvelope, parseEnvelope, decryptSnapshot } from '../edge/shared/crypto.js';
import { syncCollaborative } from '../edge/shared/collaborative-sync.js';

const passphrase = 'LuQi-collaborative-sync-passphrase';
const cryptoOptions = { iterations: 100_000 };
const edgeSnapshot = (children = [{ id: '1', title: 'Example', url: 'https://example.com' }]) => createSnapshot([{ id: '0', title: '', children }]);

function provider(id) {
  const state = { file: null, writes: 0 };
  return {
    id, label: id,
    state,
    client: {
      async verifyPrivateRepository() { return { private: true }; },
      async readFile() { return state.file; },
      async writeFile(text, options) {
        state.writes += 1;
        if (state.file && options.sha !== state.file.sha) throw new Error('stale SHA');
        if (!state.file && options.sha) throw new Error('unexpected SHA');
        state.file = { text, sha: `sha-${state.writes}` };
        return { commitSha: `commit-${state.writes}` };
      },
    },
  };
}

async function decode(p) { return decryptSnapshot(parseEnvelope(p.state.file.text), passphrase, { cryptoImpl: globalThis.crypto }); }

test('initial sync writes one collaborative encrypted document to every provider', async () => {
  const github = provider('github');
  const icloud = provider('icloud');
  const result = await syncCollaborative({
    providers: [github, icloud], edgeSnapshot: edgeSnapshot(), actorId: 'edge-A', passphrase,
    cryptoOptions, now: new Date('2026-12-14T00:00:00.000Z'),
  });
  assert.equal(result.providers.every((item) => item.ok), true);
  assert.equal(github.state.writes, 1);
  assert.equal(icloud.state.writes, 1);
  assert.equal((await decode(github)).schemaVersion, 2);
  assert.equal((await decode(icloud)).nodes['edge:1'].url, 'https://example.com');
});

test('Safari-only additions survive the next Edge synchronization', async () => {
  const github = provider('github');
  const first = await syncCollaborative({ providers: [github], edgeSnapshot: edgeSnapshot(), actorId: 'edge-A', passphrase, cryptoOptions });
  const safariEdit = addBookmark(first.document, { id: 'safari-bookmark-1', title: 'Safari Link', url: 'https://safari.example', actorId: 'safari-B' });
  const envelope = serializeEnvelope(await encryptSnapshot(safariEdit, passphrase, cryptoOptions));
  github.state.file = { text: envelope, sha: 'safari-sha' };
  const second = await syncCollaborative({ providers: [github], edgeSnapshot: edgeSnapshot(), actorId: 'edge-A', passphrase, cryptoOptions });
  assert.equal(second.document.nodes['safari-bookmark-1'].url, 'https://safari.example');
});

test('Edge deletions become durable tombstones in the shared vault', async () => {
  const github = provider('github');
  await syncCollaborative({ providers: [github], edgeSnapshot: edgeSnapshot(), actorId: 'edge-A', passphrase, cryptoOptions });
  const result = await syncCollaborative({ providers: [github], edgeSnapshot: edgeSnapshot([]), actorId: 'edge-A', passphrase, cryptoOptions });
  assert.equal(result.document.nodes['edge:1'].deleted, true);
  assert.equal(result.deleted, 1);
});

test('provider read failure prevents any provider writes', async () => {
  const good = provider('good');
  const bad = provider('bad');
  bad.client.readFile = async () => { throw new Error('offline'); };
  await assert.rejects(syncCollaborative({ providers: [good, bad], edgeSnapshot: edgeSnapshot(), actorId: 'edge-A', passphrase, cryptoOptions }), /offline/);
  assert.equal(good.state.writes, 0);
});


test('stale Edge baseline does not overwrite a newer Safari field edit', async () => {
  const github = provider('github');
  const first = await syncCollaborative({ providers: [github], edgeSnapshot: edgeSnapshot(), actorId: 'edge-A', passphrase, cryptoOptions });
  const safariEdit = updateNodeField(first.document, 'edge:1', 'title', 'Safari newer title', { actorId: 'safari-B' });
  github.state.file = { text: serializeEnvelope(await encryptSnapshot(safariEdit, passphrase, cryptoOptions)), sha: 'safari-sha' };
  const second = await syncCollaborative({
    providers: [github], edgeSnapshot: edgeSnapshot(), baselineDocument: first.document,
    actorId: 'edge-A', passphrase, cryptoOptions,
  });
  assert.equal(second.document.nodes['edge:1'].title, 'Safari newer title');
});

test('offline concurrent Edge and Safari edits create a conflict instead of silent overwrite', async () => {
  const github = provider('github');
  const first = await syncCollaborative({ providers: [github], edgeSnapshot: edgeSnapshot(), actorId: 'edge-A', passphrase, cryptoOptions });
  const safariEdit = updateNodeField(first.document, 'edge:1', 'title', 'Safari title', { actorId: 'safari-B' });
  github.state.file = { text: serializeEnvelope(await encryptSnapshot(safariEdit, passphrase, cryptoOptions)), sha: 'safari-sha' };
  const edgeOfflineTree = createSnapshot([{ id: '0', title: '', children: [{ id: '1', title: 'Edge title', url: 'https://example.com' }] }]);
  const second = await syncCollaborative({ providers: [github], edgeSnapshot: edgeOfflineTree, baselineDocument: first.document, actorId: 'edge-A', passphrase, cryptoOptions });
  assert.ok(second.conflicts.some((item) => item.nodeId === 'edge:1' && item.field === 'title'));
});

test('offline Edge deletion is retained as a tombstone and flags a concurrent Safari edit', async () => {
  const github = provider('github');
  const first = await syncCollaborative({ providers: [github], edgeSnapshot: edgeSnapshot(), actorId: 'edge-A', passphrase, cryptoOptions });
  const safariEdit = updateNodeField(first.document, 'edge:1', 'title', 'Safari edit', { actorId: 'safari-B' });
  github.state.file = { text: serializeEnvelope(await encryptSnapshot(safariEdit, passphrase, cryptoOptions)), sha: 'safari-sha' };
  const second = await syncCollaborative({ providers: [github], edgeSnapshot: edgeSnapshot([]), baselineDocument: first.document, actorId: 'edge-A', passphrase, cryptoOptions });
  assert.equal(second.document.nodes['edge:1'].deleted, true);
  assert.ok(second.conflicts.some((item) => item.nodeId === 'edge:1' && item.field === '$deleted'));
});

test('first sync without an Edge baseline preserves offline differences as conflicts', async () => {
  const github = provider('github');
  const first = await syncCollaborative({ providers: [github], edgeSnapshot: edgeSnapshot(), actorId: 'edge-A', passphrase, cryptoOptions });
  const safariEdit = updateNodeField(first.document, 'edge:1', 'title', 'Safari title', { actorId: 'safari-B' });
  github.state.file = { text: serializeEnvelope(await encryptSnapshot(safariEdit, passphrase, cryptoOptions)), sha: 'safari-sha' };
  const staleEdge = createSnapshot([{ id: '0', title: '', children: [{ id: '1', title: 'Edge stale title', url: 'https://example.com' }] }]);
  const result = await syncCollaborative({ providers: [github], edgeSnapshot: staleEdge, actorId: 'edge-first-install', passphrase, cryptoOptions });
  assert.ok(result.conflicts.some((item) => item.nodeId === 'edge:1' && item.field === 'title'));
});
