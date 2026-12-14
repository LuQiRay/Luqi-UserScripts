import test from 'node:test';
import assert from 'node:assert/strict';
import { createSnapshot } from '../edge/shared/bookmark-model.js';
import { decryptSnapshot, encryptSnapshot, parseEnvelope, serializeEnvelope } from '../edge/shared/crypto.js';

const snapshot = createSnapshot([{
  id: '0', title: '', children: [
    { id: '1', title: '中文收藏夹', children: [
      { id: '2', title: '特殊字符 🚀 & <test>', url: 'https://example.com/?q=你好' },
    ] },
  ],
}], { now: new Date('2026-12-14T00:00:00.000Z') });

const password = 'LuQi-Test-Passphrase-2026';

test('AES-GCM encrypt/decrypt round trip preserves Unicode JSON', async () => {
  const envelope = await encryptSnapshot(snapshot, password, { iterations: 100_000 });
  const decrypted = await decryptSnapshot(envelope, password);
  assert.deepEqual(decrypted, snapshot);
  assert.equal(envelope.cipher, 'AES-256-GCM');
  assert.equal(envelope.salt.length > 0, true);
});

test('wrong password fails authentication', async () => {
  const envelope = await encryptSnapshot(snapshot, password, { iterations: 100_000 });
  await assert.rejects(() => decryptSnapshot(envelope, 'Another-Password-123'), /wrong passphrase or corrupted data/);
});

test('envelope serialization and parsing round trip', async () => {
  const envelope = await encryptSnapshot(snapshot, password, { iterations: 100_000 });
  assert.deepEqual(parseEnvelope(serializeEnvelope(envelope)), envelope);
});

test('weak passphrases and tampered envelope are rejected', async () => {
  await assert.rejects(() => encryptSnapshot(snapshot, 'short'), /at least 8 characters/);
  const envelope = await encryptSnapshot(snapshot, password, { iterations: 100_000 });
  const tampered = { ...envelope, ciphertext: `${envelope.ciphertext.slice(0, -4)}AAAA` };
  await assert.rejects(() => decryptSnapshot(tampered, password), /wrong passphrase or corrupted data/);
});

 test('eight-character passphrase is accepted', async () => {
 const data={test:true}; const envelope=await encryptSnapshot(data,'Abcd1234'); assert.deepEqual(await decryptSnapshot(envelope,'Abcd1234'),data);
 });
