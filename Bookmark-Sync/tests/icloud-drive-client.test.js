import test from 'node:test';
import assert from 'node:assert/strict';
import { ICloudDriveClient, ICLOUD_NATIVE_HOST } from '../edge/providers/icloud-drive-client.js';

function installChromeMock(handler) {
  globalThis.chrome = {
    runtime: {
      lastError: null,
      sendNativeMessage(host, message, callback) {
        assert.equal(host, ICLOUD_NATIVE_HOST);
        Promise.resolve().then(() => handler(message)).then(callback, (error) => {
          globalThis.chrome.runtime.lastError = { message: error.message };
          callback(undefined);
          globalThis.chrome.runtime.lastError = null;
        });
      },
    },
  };
}

test('iCloud bridge verifies the configured directory', async () => {
  installChromeMock(async (message) => {
    assert.deepEqual(message, { action: 'verify' });
    return { ok: true, directory: 'C:/Users/test/iCloudDrive/LuQi' };
  });
  const client = new ICloudDriveClient();
  const result = await client.verifyPrivateRepository();
  assert.equal(result.directory, 'C:/Users/test/iCloudDrive/LuQi');
});

test('iCloud bridge writes and reads UTF-8 encrypted envelope text', async () => {
  let stored = null;
  installChromeMock(async (message) => {
    if (message.action === 'write') {
      stored = message.contentBase64;
      return { ok: true, size: message.contentBase64.length, sha256: 'abc123' };
    }
    if (message.action === 'read') {
      return stored ? { ok: true, exists: true, contentBase64: stored, size: stored.length, sha256: 'abc123' } : { ok: true, exists: false };
    }
    throw new Error('unexpected action');
  });
  const client = new ICloudDriveClient();
  const payload = '{"title":"中文书签 🚀"}';
  const written = await client.writeFile(payload);
  assert.equal(written.contentSha, 'abc123');
  const read = await client.readFile();
  assert.equal(read.text, payload);
  assert.equal(read.sha, 'abc123');
});

test('iCloud bridge rejects unsafe vault filenames', () => {
  assert.throws(() => new ICloudDriveClient({ filename: '../secret.json' }), /固定 Vault 文件名/);
});
