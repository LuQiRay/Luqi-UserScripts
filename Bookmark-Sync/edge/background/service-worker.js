import {
  getStatus,
  remoteSyncNeeded,
  lock,
  markPending,
  saveConfig,
  syncNow,
  unlock,
  verifyGitHubConfig,
  verifyICloudConfig,
  shouldSuppressBookmarkEvents,
  listRecoveryPoints,
  restoreRecoveryPoint,
  listConflicts,
  resolveConflictNow,
  listDeletedBookmarks,
  restoreDeletedBookmark,
} from './sync-engine.js';

const POLL_ALARM = 'luqi-bookmark-sync-poll';
const DEBOUNCE_ALARM = 'luqi-bookmark-sync-debounce';
let activeSync = null;
let syncRequestedWhileBusy = false;

async function scheduleSync() {
  if (await shouldSuppressBookmarkEvents()) return;
  await markPending();
  // Chrome/Edge may clamp short alarms to the platform minimum. A 30-second
  // debounce batches rapid bookmark edits and import operations.
  await chrome.alarms.create(DEBOUNCE_ALARM, { delayInMinutes: 0.5 });
}

function runSyncOnce() {
  if (activeSync) {
    // If another bookmark event arrives during an upload, run one more snapshot
    // after the current operation so the last edit cannot be lost.
    syncRequestedWhileBusy = true;
    return activeSync;
  }
  activeSync = (async () => {
    let result;
    do {
      syncRequestedWhileBusy = false;
      result = await syncNow();
    } while (syncRequestedWhileBusy);
    return result;
  })().finally(() => { activeSync = null; });
  return activeSync;
}

chrome.bookmarks.onCreated.addListener(() => { void scheduleSync(); });
chrome.bookmarks.onRemoved.addListener(() => { void scheduleSync(); });
chrome.bookmarks.onChanged.addListener(() => { void scheduleSync(); });
chrome.bookmarks.onMoved.addListener(() => { void scheduleSync(); });
chrome.bookmarks.onChildrenReordered.addListener(() => { void scheduleSync(); });
if (chrome.bookmarks.onImportEnded) {
  chrome.bookmarks.onImportEnded.addListener(() => { void scheduleSync(); });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === POLL_ALARM) {
    if (!activeSync) void remoteSyncNeeded().then(needed => { if(needed) return runSyncOnce(); }).catch(()=>undefined);
    return;
  }
  if (alarm.name !== DEBOUNCE_ALARM) return;
  void runSyncOnce().catch(() => undefined);
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const handlers = {
    GET_STATUS: () => getStatus(),
    SAVE_CONFIG: () => saveConfig(message.config),
    VERIFY_CONFIG: () => verifyGitHubConfig(),
    VERIFY_ICLOUD: () => verifyICloudConfig(),
    UNLOCK: async () => {
      await unlock(message.passphrase);
      return runSyncOnce();
    },
    SYNC_NOW: () => runSyncOnce(),
    LOCK: () => lock(),
    LIST_RECOVERY: () => listRecoveryPoints(),
    RESTORE_RECOVERY: () => restoreRecoveryPoint(message.id),
    LIST_CONFLICTS: () => listConflicts(),
    RESOLVE_CONFLICT: () => resolveConflictNow(message.key, message.choice),
    LIST_DELETED: () => listDeletedBookmarks(),
    RESTORE_DELETED: () => restoreDeletedBookmark(message.id),
  };
  const handler = handlers[message?.type];
  if (!handler) return false;
  Promise.resolve()
    .then(handler)
    .then((result) => sendResponse({ ok: true, result }))
    .catch((error) => sendResponse({ ok: false, error: error?.message || '操作失败' }));
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  void chrome.storage.local.get('luqiBookmarkSyncConfig').then(({ luqiBookmarkSyncConfig }) => {
    if (!luqiBookmarkSyncConfig) {
      void chrome.storage.local.set({
        luqiBookmarkSyncStatus: { state: 'not-configured', message: '请先配置一个云端同步源' },
      });
    }
  });
});

async function ensurePoll() {
  if (!(await chrome.alarms.get(POLL_ALARM))) await chrome.alarms.create(POLL_ALARM,{periodInMinutes:5});
}
void ensurePoll().catch(()=>undefined);
chrome.runtime.onStartup.addListener(()=>{void ensurePoll().then(()=>remoteSyncNeeded()).then(n=>{if(n)return runSyncOnce();}).catch(()=>undefined);});
