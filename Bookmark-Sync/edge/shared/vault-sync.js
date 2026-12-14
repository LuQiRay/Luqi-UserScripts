import { decryptSnapshot, encryptSnapshot, parseEnvelope, serializeEnvelope } from './crypto.js';
import { validateSnapshot } from './bookmark-model.js';

/**
 * Edge-side upload. If a vault already exists, decrypt it first with the supplied
 * passphrase before replacing it. This prevents a mistyped password from silently
 * re-keying and locking out the Safari reader.
 */
export async function uploadSnapshot(client, snapshot, passphrase, options = {}) {
  validateSnapshot(snapshot);
  await client.verifyPrivateRepository({ requireWrite: true });
  const current = await client.readFile();

  if (current) {
    const existingEnvelope = parseEnvelope(current.text);
    const existingSnapshot = await decryptSnapshot(existingEnvelope, passphrase, options.cryptoOptions);
    validateSnapshot(existingSnapshot);
  }

  const envelope = await encryptSnapshot(snapshot, passphrase, options.cryptoOptions);
  const content = serializeEnvelope(envelope);
  const result = await client.writeFile(content, {
    sha: current?.sha ?? null,
    message: options.message ?? `Sync Edge bookmarks (${snapshot.createdAt})`,
  });
  return { ...result, encryptedBytes: new TextEncoder().encode(content).byteLength };
}

/** Safari-side: fetch encrypted data, decrypt locally, then validate the schema. */
export async function downloadSnapshot(client, passphrase, options = {}) {
  await client.verifyPrivateRepository({ requireWrite: false });
  const file = await client.readFile();
  if (!file) return null;
  const envelope = parseEnvelope(file.text);
  const snapshot = await decryptSnapshot(envelope, passphrase, options.cryptoOptions);
  validateSnapshot(snapshot);
  return { snapshot, sha: file.sha, updatedAt: snapshot.createdAt };
}
