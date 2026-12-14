import test from 'node:test';
import assert from 'node:assert/strict';
import { createSnapshot } from '../edge/shared/bookmark-model.js';
import { decryptSnapshot, encryptSnapshot, parseEnvelope, serializeEnvelope } from '../edge/shared/crypto.js';
import { downloadSnapshot, uploadSnapshot } from '../edge/shared/vault-sync.js';

const snapshot = createSnapshot([{ id: '0', title: '', children: [
  { id: '1', title: '收藏', children: [{ id: '2', title: 'Example', url: 'https://example.com' }] },
] }]);
const passphrase = 'LuQi-Vault-Passphrase-2026';

function createWritableClient({ current = null } = {}) {
  const state = { written: null, writeOptions: null, verifyOptions: null };
  return {
    state,
    async verifyPrivateRepository(options) { state.verifyOptions = options; return { private: true }; },
    async readFile() { return current; },
    async writeFile(content, options) {
      state.written = content;
      state.writeOptions = options;
      return { commitSha: 'commit-1' };
    },
  };
}

test('uploadSnapshot encrypts before handing content to GitHub and never stores plaintext', async () => {
  const client = createWritableClient();
  const result = await uploadSnapshot(client, snapshot, passphrase, { cryptoOptions: { iterations: 100_000 } });
  assert.equal(result.commitSha, 'commit-1');
  assert.equal(parseEnvelope(client.state.written).format, 'luqi-bookmark-sync');
  assert.equal(client.state.written.includes('https://example.com'), false);
  assert.deepEqual(client.state.verifyOptions, { requireWrite: true });
  assert.equal(client.state.writeOptions.sha, null);
});

test('uploadSnapshot verifies the old vault password before replacing it', async () => {
  const oldSnapshot = createSnapshot([{ id: '0', children: [{ id: '1', title: 'Old', url: 'https://old.example' }] }]);
  const oldEnvelope = await encryptSnapshot(oldSnapshot, passphrase, { iterations: 100_000 });
  const client = createWritableClient({ current: { text: serializeEnvelope(oldEnvelope), sha: 'old-blob-sha' } });
  const result = await uploadSnapshot(client, snapshot, passphrase, { cryptoOptions: { iterations: 100_000 } });
  assert.equal(result.commitSha, 'commit-1');
  assert.equal(client.state.writeOptions.sha, 'old-blob-sha');
  const newEnvelope = parseEnvelope(client.state.written);
  assert.deepEqual(await decryptSnapshot(newEnvelope, passphrase), snapshot);
});

test('wrong password cannot overwrite an existing vault', async () => {
  const oldEnvelope = await encryptSnapshot(snapshot, passphrase, { iterations: 100_000 });
  const client = createWritableClient({ current: { text: serializeEnvelope(oldEnvelope), sha: 'old-blob-sha' } });
  await assert.rejects(
    () => uploadSnapshot(client, snapshot, 'Wrong-Passphrase-2026', { cryptoOptions: { iterations: 100_000 } }),
    /wrong passphrase or corrupted data/,
  );
  assert.equal(client.state.written, null);
});

test('downloadSnapshot verifies repository, decrypts and validates snapshot', async () => {
  const envelope = await encryptSnapshot(snapshot, passphrase, { iterations: 100_000 });
  const client = {
    async verifyPrivateRepository() { return { private: true }; },
    async readFile() { return { text: serializeEnvelope(envelope), sha: 'blob-1' }; },
  };
  const result = await downloadSnapshot(client, passphrase);
  assert.deepEqual(result.snapshot, snapshot);
  assert.equal(result.sha, 'blob-1');
});
