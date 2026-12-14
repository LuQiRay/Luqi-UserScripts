import { createSnapshot } from '../shared/bookmark-model.js';
import { GitHubContentsClient } from '../shared/github-client.js';
import { syncCollaborative, readCollaborativeProvider } from '../shared/collaborative-sync.js';
import { RecoveryManager } from '../shared/recovery.js';
import { listDeletedNodes, mergeDocuments, resolveConflict, restoreNode, restoreDocumentVersion } from '../shared/collaborative-bookmarks.js';
import { decryptSnapshot, encryptSnapshot, parseEnvelope, serializeEnvelope } from '../shared/crypto.js';
import { ICloudDriveClient } from '../providers/icloud-drive-client.js';
import { applyDocumentToEdge } from './edge-adapter.js';

const LOCAL_CONFIG_KEY = 'luqiBookmarkSyncConfig';
const SESSION_PASSPHRASE_KEY = 'luqiBookmarkSyncPassphrase';
const STATUS_KEY = 'luqiBookmarkSyncStatus';
const PENDING_KEY = 'luqiBookmarkSyncPending';
const ACTOR_ID_KEY = 'luqiBookmarkSyncActorId';
const SUPPRESS_UNTIL_KEY = 'luqiBookmarkSyncSuppressUntil';
const BASELINE_KEY = 'luqiBookmarkSyncBaseline';

function getChrome() {
  if (!globalThis.chrome?.storage || !globalThis.chrome?.bookmarks) throw new Error('Edge extension APIs are unavailable');
  return globalThis.chrome;
}

export async function getConfig() {
  const stored = await getChrome().storage.local.get(LOCAL_CONFIG_KEY);
  return stored[LOCAL_CONFIG_KEY] ?? null;
}

export async function saveConfig(config) {
  const chromeApi = getChrome();
  const existing = await getConfig();
  const normalized = {
    owner: String(config.owner ?? '').trim(),
    repo: String(config.repo ?? '').trim(),
    token: String(config.token ?? '').trim() || existing?.token || '',
    branch: String(config.branch ?? 'main').trim() || 'main',
    path: String(config.path ?? 'bookmarks/shared-v2.enc.json').trim() || 'bookmarks/shared-v2.enc.json',
    githubEnabled: Boolean(config.githubEnabled ?? existing?.githubEnabled ?? true),
    icloudEnabled: Boolean(config.icloudEnabled ?? existing?.icloudEnabled ?? false),
  };
  if (normalized.githubEnabled && (!normalized.owner || !normalized.repo || !normalized.token)) {
    throw new Error('启用 GitHub 时，请填写用户名、私有仓库名和 Fine-grained Token');
  }
  if (!normalized.githubEnabled && !normalized.icloudEnabled) throw new Error('至少启用一个同步源');
  await chromeApi.storage.local.set({ [LOCAL_CONFIG_KEY]: normalized });
  return { owner: normalized.owner, repo: normalized.repo, branch: normalized.branch, path: normalized.path };
}

async function getPassphrase() {
  const stored = await getChrome().storage.session.get(SESSION_PASSPHRASE_KEY);
  return stored[SESSION_PASSPHRASE_KEY] ?? null;
}

export async function unlock(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < 12) throw new Error('同步密码至少需要 12 个字符');
  await getChrome().storage.session.set({ [SESSION_PASSPHRASE_KEY]: passphrase });
  return { unlocked: true };
}

export async function lock() {
  await getChrome().storage.session.remove(SESSION_PASSPHRASE_KEY);
  return { unlocked: false };
}

function createClient(config) {
  return new GitHubContentsClient({ owner: config.owner, repo: config.repo, token: config.token, branch: config.branch, path: config.path });
}

async function getActorId() {
  const storage = getChrome().storage.local;
  const stored = await storage.get(ACTOR_ID_KEY);
  if (stored[ACTOR_ID_KEY]) return stored[ACTOR_ID_KEY];
  const actorId = `edge-${crypto.randomUUID()}`;
  await storage.set({ [ACTOR_ID_KEY]: actorId });
  return actorId;
}

function createRecoveryManager(passphrase) {
  const storage = getChrome().storage.local;
  return new RecoveryManager({
    storage: { get: (key) => storage.get(key), set: (value) => storage.set(value) },
    passphrase,
    limit: 30,
  });
}

async function saveBaseline(document, passphrase) {
  const envelope = serializeEnvelope(await encryptSnapshot(document, passphrase));
  await getChrome().storage.local.set({ [BASELINE_KEY]: envelope });
}

function createProviders(config) {
  return [
    ...(config.githubEnabled ? [{ id: 'github', label: 'GitHub', client: createClient(config) }] : []),
    ...(config.icloudEnabled ? [{ id: 'icloud', label: 'iCloud Drive', client: new ICloudDriveClient() }] : []),
  ];
}

export async function verifyICloudConfig() {
  const result = await new ICloudDriveClient().verifyPrivateRepository();
  return { ok: true, directory: result.directory, filename: result.filename };
}

export async function verifyGitHubConfig() {
  const config = await getConfig();
  if (!config || !config.githubEnabled) throw new Error('请先启用 GitHub 同步源');
  const result = await createClient(config).verifyPrivateRepository({ requireWrite: true });
  return { ok: true, repository: result.fullName, private: result.private, branch: config.branch };
}

export async function getStatus() {
  const chromeApi = getChrome();
  const stored = await chromeApi.storage.local.get([STATUS_KEY, PENDING_KEY]);
  const config = await getConfig();
  const passphrase = await getPassphrase();
  const status = stored[STATUS_KEY] ?? { state: 'not-configured', message: '尚未配置同步源' };
  return {
    ...status,
    configured: Boolean(config && (config.githubEnabled || config.icloudEnabled)),
    githubEnabled: Boolean(config?.githubEnabled),
    unlocked: Boolean(passphrase),
    pending: Boolean(stored[PENDING_KEY]),
    repository: config?.githubEnabled ? `${config.owner}/${config.repo}` : null,
    icloudEnabled: Boolean(config?.icloudEnabled),
    syncMode: 'collaborative-v2',
  };
}

async function setStatus(status, pending = false) {
  await getChrome().storage.local.set({ [STATUS_KEY]: status, [PENDING_KEY]: pending });
}

async function applyRemoteDocument(document) {
  const chromeApi = getChrome();
  await chromeApi.storage.session.set({ [SUPPRESS_UNTIL_KEY]: Date.now() + 5000 });
  try {
    return await applyDocumentToEdge(document, chromeApi);
  } finally {
    await chromeApi.storage.session.set({ [SUPPRESS_UNTIL_KEY]: Date.now() + 5000 });
  }
}

export async function shouldSuppressBookmarkEvents() {
  const stored = await getChrome().storage.session.get(SUPPRESS_UNTIL_KEY);
  return Number(stored[SUPPRESS_UNTIL_KEY] ?? 0) > Date.now();
}

export async function syncNow() {
  const chromeApi = getChrome();
  const config = await getConfig();
  const passphrase = await getPassphrase();
  if (!config || (!config.githubEnabled && !config.icloudEnabled)) throw new Error('请先配置至少一个同步源');
  if (!passphrase) {
    await setStatus({ state: 'locked', message: '同步密码未解锁；请在扩展窗口输入同步密码' }, true);
    throw new Error('请先输入同步密码并解锁');
  }
  await setStatus({ state: 'syncing', message: '正在合并多端书签、处理删除标记和版本冲突…', startedAt: new Date().toISOString() }, true);
  try {
    const edgeTree = await chromeApi.bookmarks.getTree();
    const snapshot = createSnapshot(edgeTree);
    const actorId = await getActorId();
    const baselineStored = await chromeApi.storage.local.get(BASELINE_KEY);
    let baselineDocument = null;
    if (baselineStored[BASELINE_KEY]) {
      try { baselineDocument = await decryptSnapshot(parseEnvelope(baselineStored[BASELINE_KEY]), passphrase); }
      catch { baselineDocument = null; }
    }
    const result = await syncCollaborative({
      providers: createProviders(config),
      edgeSnapshot: snapshot,
      actorId,
      passphrase,
      baselineDocument,
      recoveryManager: createRecoveryManager(passphrase),
      applyDocument: applyRemoteDocument,
    });
    await saveBaseline(result.document, passphrase);
    const activeNodes = Object.values(result.document.nodes).filter((node) => !node.deleted);
    const counts = {
      bookmarks: activeNodes.filter((node) => node.type === 'bookmark').length,
      folders: activeNodes.filter((node) => node.type === 'folder').length,
      total: activeNodes.length,
    };
    const completedAt = new Date().toISOString();
    await setStatus({
      state: result.partial ? 'partial' : 'success',
      message: result.partial ? '部分云端同步成功；请检查失败的存储源' : '多端书签已合并并同步完成',
      completedAt,
      counts,
      revision: result.revision,
      conflictCount: result.conflicts.length,
      deletedCount: result.deleted,
      providers: result.providers.map(({ id, label, ok, error }) => ({ id, label, ok, error: error ?? null })),
    }, result.partial);
    return { ok: true, partial: result.partial, revision: result.revision, counts, conflictCount: result.conflicts.length, deletedCount: result.deleted, providers: result.providers };
  } catch (error) {
    await setStatus({ state: 'error', message: error?.message || '同步失败', failedAt: new Date().toISOString() }, true);
    throw error;
  }
}

export async function listRecoveryPoints() {
  const passphrase = await getPassphrase();
  if (!passphrase) throw new Error('请先解锁同步密码');
  return createRecoveryManager(passphrase).list();
}

export async function restoreRecoveryPoint(id) {
  const chromeApi = getChrome();
  const config = await getConfig();
  const passphrase = await getPassphrase();
  if (!passphrase) throw new Error('请先解锁同步密码');
  if (!config) throw new Error('尚未配置同步源');
  const providers = createProviders(config);
  const actorId = await getActorId();
  const recovery = createRecoveryManager(passphrase);
  const remoteStates = await Promise.all(providers.map((provider) => readCollaborativeProvider(provider, passphrase, actorId)));
  for (const state of remoteStates) if (state.document) await recovery.create(state.document, { reason: 'before-restore' });
  const historical = await recovery.restore(id);
  const currentDocs = remoteStates.filter((state) => state.document).map((state) => state.document);
  const current = currentDocs.slice(1).reduce((acc, item) => mergeDocuments(acc, item), currentDocs[0] ?? historical);
  const restored = restoreDocumentVersion(current, historical, { actorId });
  const applied = await applyRemoteDocument(restored);
  await saveBaseline(applied, passphrase);
  const envelope = serializeEnvelope(await encryptSnapshot(applied, passphrase));
  const results = [];
  for (const state of remoteStates) {
    const result = await state.provider.client.writeFile(envelope, { sha: state.file?.sha ?? null, message: `Restore bookmark recovery point ${id}` });
    results.push({ provider: state.provider.id, result });
  }
  await setStatus({ state: 'success', message: '已恢复指定书签版本并同步到云端', completedAt: new Date().toISOString(), revision: applied.revision }, false);
  return { restored: true, revision: applied.revision, providers: results };
}

export async function listConflicts() {
  const config = await getConfig();
  const passphrase = await getPassphrase();
  if (!config || !passphrase) throw new Error('请先配置并解锁同步源');
  const actorId = await getActorId();
  const states = await Promise.all(createProviders(config).map((provider) => readCollaborativeProvider(provider, passphrase, actorId)));
  const docs = states.filter((state) => state.document).map((state) => state.document);
  if (!docs.length) return [];
  const merged = docs.slice(1).reduce((acc, item) => mergeDocuments(acc, item), docs[0]);
  return merged.conflicts.filter((item) => !item.resolved);
}

export async function resolveConflictNow(conflictKey, choice) {
  const config = await getConfig();
  const passphrase = await getPassphrase();
  if (!config || !passphrase) throw new Error('请先配置并解锁同步源');
  const actorId = await getActorId();
  const providers = createProviders(config);
  const states = await Promise.all(providers.map((provider) => readCollaborativeProvider(provider, passphrase, actorId)));
  const docs = states.filter((state) => state.document).map((state) => state.document);
  if (!docs.length) throw new Error('云端尚无书签文档');
  const merged = docs.slice(1).reduce((acc, item) => mergeDocuments(acc, item), docs[0]);
  await createRecoveryManager(passphrase).create(merged, { reason: 'before-conflict-resolution' });
  const resolved = resolveConflict(merged, conflictKey, choice, { actorId });
  const applied = await applyRemoteDocument(resolved);
  await saveBaseline(applied, passphrase);
  const envelope = serializeEnvelope(await encryptSnapshot(applied, passphrase));
  for (const state of states) await state.provider.client.writeFile(envelope, { sha: state.file?.sha ?? null, message: `Resolve bookmark conflict ${conflictKey}` });
  return { resolved: true, remaining: applied.conflicts.filter((item) => !item.resolved).length };
}

export async function listDeletedBookmarks() {
  const config = await getConfig();
  const passphrase = await getPassphrase();
  if (!config || !passphrase) throw new Error('请先配置并解锁同步源');
  const actorId = await getActorId();
  const states = await Promise.all(createProviders(config).map((provider) => readCollaborativeProvider(provider, passphrase, actorId)));
  const docs = states.filter((state) => state.document).map((state) => state.document);
  if (!docs.length) return [];
  const merged = docs.slice(1).reduce((acc, item) => mergeDocuments(acc, item), docs[0]);
  return listDeletedNodes(merged);
}

export async function restoreDeletedBookmark(nodeId) {
  const config = await getConfig();
  const passphrase = await getPassphrase();
  if (!config || !passphrase) throw new Error('请先配置并解锁同步源');
  const actorId = await getActorId();
  const providers = createProviders(config);
  const states = await Promise.all(providers.map((provider) => readCollaborativeProvider(provider, passphrase, actorId)));
  const docs = states.filter((state) => state.document).map((state) => state.document);
  if (!docs.length) throw new Error('云端尚无书签文档');
  const merged = docs.slice(1).reduce((acc, item) => mergeDocuments(acc, item), docs[0]);
  await createRecoveryManager(passphrase).create(merged, { reason: 'before-trash-restore' });
  const restored = restoreNode(merged, nodeId, { actorId });
  const applied = await applyRemoteDocument(restored);
  await saveBaseline(applied, passphrase);
  const envelope = serializeEnvelope(await encryptSnapshot(applied, passphrase));
  for (const state of states) await state.provider.client.writeFile(envelope, { sha: state.file?.sha ?? null, message: `Restore deleted bookmark ${nodeId}` });
  return { restored: true, revision: applied.revision };
}

export async function markPending() {
  await getChrome().storage.local.set({ [PENDING_KEY]: true });
}

export async function clearPending() {
  await getChrome().storage.local.set({ [PENDING_KEY]: false });
}

// Poll GitHub for phone edits without creating commits on unchanged data.
export async function remoteSyncNeeded() {
  const config=await getConfig(), passphrase=await getPassphrase();
  if(!config?.githubEnabled || !passphrase) return false;
  const status=await getStatus();
  if(status.pending) return true;
  const saved=await getChrome().storage.local.get(BASELINE_KEY);
  if(!saved[BASELINE_KEY]) return false;
  const baseline=await decryptSnapshot(parseEnvelope(saved[BASELINE_KEY]),passphrase);
  const client=createClient(config);
  await client.verifyPrivateRepository();
  const file=await client.readFile();
  if(!file) return false;
  const remote=await decryptSnapshot(parseEnvelope(file.text),passphrase);
  if(remote.vaultId!==baseline.vaultId) return false;
  const canonical=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
  return canonical([remote.vector,remote.nodes,remote.conflicts])!==canonical([baseline.vector,baseline.nodes,baseline.conflicts]);
}
