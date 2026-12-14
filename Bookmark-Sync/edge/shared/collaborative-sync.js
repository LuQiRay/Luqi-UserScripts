import { decryptSnapshot, encryptSnapshot, parseEnvelope, serializeEnvelope } from './crypto.js';
import { bootstrapEdgeReplica, documentFromSnapshot, mergeDocuments, migrateLegacySnapshot, validateDocument } from './collaborative-bookmarks.js';

function decodeStoredDocument(value, actorId) {
  if (value?.schemaVersion === 2 && value?.nodes && value?.vaultId) return validateDocument(value);
  if (value?.schemaVersion === 1 && value?.root) return migrateLegacySnapshot(value, { actorId });
  throw new Error('Unsupported vault document schema');
}

async function readProvider(provider, passphrase, cryptoOptions, actorId) {
  await provider.client.verifyPrivateRepository?.({ requireWrite: true });
  const file = await provider.client.readFile();
  if (!file) return { provider, file: null, document: null };
  const value = await decryptSnapshot(parseEnvelope(file.text), passphrase, cryptoOptions);
  return { provider, file, document: decodeStoredDocument(value, actorId) };
}

/**
 * All providers are read before any writes. Concurrent provider documents are merged
 * field-by-field. The local Edge tree is then diffed into the shared document.
 */
export async function syncCollaborative({ providers, edgeSnapshot, actorId, passphrase, baselineDocument = null, recoveryManager, applyDocument, cryptoOptions = {}, now = new Date() }) {
  if (!Array.isArray(providers) || providers.length === 0) throw new Error('At least one provider is required');
  const remoteStates = await Promise.all(providers.map((provider) => readProvider(provider, passphrase, cryptoOptions, actorId)));
  const remoteDocuments = remoteStates.filter((state) => state.document).map((state) => state.document);
  let mergedRemote = remoteDocuments.reduce(
    (acc, state) => acc ? mergeDocuments(acc, state, { now }) : state,
    null,
  );
  // Diff Edge against its last successful local baseline, not against the latest
  // remote document. Otherwise an offline Edge copy could overwrite newer Safari edits.
  const usableBaseline = baselineDocument && (!mergedRemote || baselineDocument.vaultId === mergedRemote.vaultId)
    ? validateDocument(structuredClone(baselineDocument))
    : null;
  const localChanges = mergedRemote && !usableBaseline
    ? bootstrapEdgeReplica(edgeSnapshot, mergedRemote, { actorId, now })
    : documentFromSnapshot(edgeSnapshot, { actorId, previousDocument: usableBaseline, now });
  let merged = mergedRemote ? mergeDocuments(mergedRemote, localChanges, { now }) : localChanges;
  if (recoveryManager && remoteStates.some((state) => state.document)) {
    await recoveryManager.create(merged, { reason: 'before-sync-write', now });
  }
  if (typeof applyDocument === 'function') {
    merged = await applyDocument(merged) ?? merged;
    validateDocument(merged);
  }

  const envelope = serializeEnvelope(await encryptSnapshot(merged, passphrase, cryptoOptions));
  const results = [];
  for (const state of remoteStates) {
    try {
      const result = await state.provider.client.writeFile(envelope, {
        sha: state.file?.sha ?? null,
        message: `Sync collaborative bookmarks r${merged.revision}`,
      });
      results.push({ id: state.provider.id, label: state.provider.label, ok: true, result });
    } catch (error) {
      results.push({ id: state.provider.id, label: state.provider.label, ok: false, error: error?.message ?? 'Provider write failed' });
    }
  }
  const successes = results.filter((item) => item.ok);
  if (!successes.length) throw new Error(`All provider writes failed: ${results.map((item) => `${item.label}: ${item.error}`).join('; ')}`);
  return {
    document: merged,
    revision: merged.revision,
    conflicts: merged.conflicts.filter((item) => !item.resolved),
    deleted: Object.values(merged.nodes).filter((node) => node.deleted).length,
    providers: results,
    partial: results.some((item) => !item.ok),
  };
}

export async function readCollaborativeProvider(provider, passphrase, actorId, cryptoOptions = {}) {
  return readProvider(provider, passphrase, cryptoOptions, actorId);
}
