import {
  getStatus,
  recordAutoSyncError,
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

const AUTO_SYNC_KEY='unified:edgeAutoSync';
const AUTO_SYNC_INTERVALS=[1,2,5,10,15,30,60];
function normalizeAutoSync(value){return {enabled:value?.enabled!==false,minutes:AUTO_SYNC_INTERVALS.includes(Number(value?.minutes))?Number(value.minutes):5};}
const POLL_ALARM = 'luqi-bookmark-sync-poll';
const DEBOUNCE_ALARM = 'luqi-bookmark-sync-debounce';
let activeSync = null;
let syncRequestedWhileBusy = false;

async function getAutoSync(){return normalizeAutoSync((await chrome.storage.local.get(AUTO_SYNC_KEY))[AUTO_SYNC_KEY]);}
async function scheduleSync() {
  if (await shouldSuppressBookmarkEvents()) return;
  await markPending();
  if(!(await getAutoSync()).enabled)return;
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

async function runAutoCheck(force=false){if(!(await getAutoSync()).enabled||activeSync)return;try{if(force||await remoteSyncNeeded())await runSyncOnce();}catch(e){await recordAutoSyncError(e).catch(()=>{});}}
chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name===POLL_ALARM||alarm.name===DEBOUNCE_ALARM)void runAutoCheck(alarm.name===DEBOUNCE_ALARM);});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const handlers = {
    GET_STATUS: () => getStatus(),
    SET_AUTO_SYNC: async()=>{const p=normalizeAutoSync(message.policy);await chrome.storage.local.set({[AUTO_SYNC_KEY]:p});await ensurePoll();return p;},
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

async function ensurePoll(){const p=await getAutoSync();const existing=await chrome.alarms.get(POLL_ALARM);if(!p.enabled){await chrome.alarms.clear(POLL_ALARM);await chrome.alarms.clear(DEBOUNCE_ALARM);return;}if(!existing||existing.periodInMinutes!==p.minutes){await chrome.alarms.clear(POLL_ALARM);await chrome.alarms.create(POLL_ALARM,{delayInMinutes:p.minutes,periodInMinutes:p.minutes});}}
chrome.runtime.onInstalled.addListener(()=>{void ensurePoll().then(()=>runAutoCheck()).catch(()=>{});});
chrome.runtime.onStartup.addListener(()=>{void ensurePoll().then(()=>runAutoCheck()).catch(()=>{});});
void ensurePoll().catch(()=>{});
