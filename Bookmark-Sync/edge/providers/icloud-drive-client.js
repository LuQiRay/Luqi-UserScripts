/**
 * iCloud Drive adapter for Edge. The browser extension cannot access arbitrary
 * Windows files directly, so it talks to a narrowly-scoped Native Messaging host.
 * The host writes one fixed encrypted vault file into a user-selected iCloud
 * Drive folder. No plaintext bookmark data is sent to the host.
 */
import { decodeUtf8Base64, encodeUtf8Base64 } from '../shared/encoding.js';

export const ICLOUD_NATIVE_HOST = 'com.luqi.bookmarksync.icloud';
export const ICLOUD_VAULT_FILENAME = 'luqi-bookmarks.v1.enc.json';

function getRuntime() {
  if (!globalThis.chrome?.runtime?.sendNativeMessage) {
    throw new Error('Edge Native Messaging API 不可用；请确认扩展已启用 nativeMessaging 权限');
  }
  return globalThis.chrome.runtime;
}

function sendNativeMessage(message) {
  const runtime = getRuntime();
  return new Promise((resolve, reject) => {
    runtime.sendNativeMessage(ICLOUD_NATIVE_HOST, message, (response) => {
      const lastError = runtime.lastError;
      if (lastError) {
        reject(new Error(`iCloud Bridge 不可用：${lastError.message}`));
        return;
      }
      if (!response || response.ok !== true) {
        reject(new Error(response?.error || 'iCloud Bridge 返回了无效响应'));
        return;
      }
      resolve(response);
    });
  });
}

export class ICloudDriveClient {
  constructor({ filename = ICLOUD_VAULT_FILENAME } = {}) {
    if (filename !== ICLOUD_VAULT_FILENAME) throw new TypeError('iCloud 仅允许使用固定 Vault 文件名');
    this.filename = filename;
  }

  async verifyPrivateRepository() {
    const result = await sendNativeMessage({ action: 'verify' });
    return { private: true, writable: true, directory: result.directory, filename: this.filename };
  }

  async readFile() {
    const result = await sendNativeMessage({ action: 'read', filename: this.filename });
    if (!result.exists) return null;
    if (typeof result.contentBase64 !== 'string') throw new Error('iCloud Bridge 未返回文件内容');
    return {
      text: decodeUtf8Base64(result.contentBase64),
      sha: result.sha256 ?? null,
      size: result.size ?? null,
      source: 'icloud-drive',
    };
  }

  async writeFile(text) {
    if (typeof text !== 'string' || text.length === 0) throw new TypeError('Vault 内容不能为空');
    const result = await sendNativeMessage({
      action: 'write',
      filename: this.filename,
      contentBase64: encodeUtf8Base64(text),
    });
    return { contentSha: result.sha256 ?? null, size: result.size ?? null, path: result.path ?? null };
  }
}
