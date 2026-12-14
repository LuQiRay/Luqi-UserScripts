import { encryptSnapshot, decryptSnapshot, serializeEnvelope, parseEnvelope } from './crypto.js';
import { validateDocument } from './collaborative-bookmarks.js';

const STORAGE_KEY = 'luqiBookmarkSyncRecovery';
const DEFAULT_LIMIT = 30;

/** Encrypted local recovery history. The adapter can be chrome.storage.local or a test double. */
export class RecoveryManager {
  constructor({ storage, passphrase, limit = DEFAULT_LIMIT, cryptoOptions = {} }) {
    if (!storage?.get || !storage?.set) throw new TypeError('A get/set storage adapter is required');
    if (typeof passphrase !== 'string' || passphrase.length < 12) throw new TypeError('A valid vault passphrase is required');
    this.storage = storage;
    this.passphrase = passphrase;
    this.limit = Math.max(1, Math.min(200, limit));
    this.cryptoOptions = cryptoOptions;
  }

  async list() {
    const stored = await this.storage.get(STORAGE_KEY);
    return (stored?.[STORAGE_KEY] ?? []).map(({ id, createdAt, revision, reason, bytes }) => ({ id, createdAt, revision, reason, bytes }));
  }

  async create(document, { reason = 'before-sync', now = new Date() } = {}) {
    validateDocument(document);
    const envelope = await encryptSnapshot(document, this.passphrase, this.cryptoOptions);
    const content = serializeEnvelope(envelope);
    const entry = {
      id: `${now.getTime()}-${crypto.randomUUID()}`,
      createdAt: now.toISOString(),
      revision: document.revision,
      reason,
      bytes: new TextEncoder().encode(content).byteLength,
      envelope: content,
    };
    const stored = await this.storage.get(STORAGE_KEY);
    const history = [...(stored?.[STORAGE_KEY] ?? []), entry].slice(-this.limit);
    await this.storage.set({ [STORAGE_KEY]: history });
    return { id: entry.id, createdAt: entry.createdAt, revision: entry.revision, reason: entry.reason, bytes: entry.bytes };
  }

  async restore(id) {
    const stored = await this.storage.get(STORAGE_KEY);
    const entry = (stored?.[STORAGE_KEY] ?? []).find((item) => item.id === id);
    if (!entry) throw new Error('Recovery point not found');
    const document = await decryptSnapshot(parseEnvelope(entry.envelope), this.passphrase, this.cryptoOptions);
    return validateDocument(document);
  }

  async remove(id) {
    const stored = await this.storage.get(STORAGE_KEY);
    const history = (stored?.[STORAGE_KEY] ?? []).filter((item) => item.id !== id);
    await this.storage.set({ [STORAGE_KEY]: history });
    return { removed: history.length !== (stored?.[STORAGE_KEY] ?? []).length };
  }
}
