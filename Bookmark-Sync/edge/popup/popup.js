const $ = (id) => document.getElementById(id);

function send(type, extra = {}) {
  return chrome.runtime.sendMessage({ type, ...extra });
}

function showNotice(message = '', isError = false) {
  $('notice').textContent = message;
  $('notice').style.color = isError ? '#d64545' : '#22a06b';
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
}

async function refresh() {
  const response = await send('GET_STATUS');
  if (!response?.ok) throw new Error(response?.error || '无法读取同步状态');
  const status = response.result;
  $('statusText').textContent = status.message || '暂无同步记录';
  $('stateDot').className = `dot ${status.state === 'success' ? 'success' : status.state === 'partial' || status.state === 'error' ? 'error' : status.state === 'syncing' ? 'busy' : ''}`;
  const count = status.counts ? `书签 ${status.counts.bookmarks} 个 · 文件夹 ${status.counts.folders} 个` : '';
  const when = formatDate(status.completedAt || status.failedAt);
  const version = status.revision ? `版本 r${status.revision}` : '';
  const health = status.conflictCount != null ? `冲突 ${status.conflictCount} · 回收站 ${status.deletedCount ?? 0}` : '';
  $('statusMeta').textContent = [status.repository, count, version, health, when, status.unlocked ? '已解锁' : '未解锁'].filter(Boolean).join(' · ');
  $('passphrase').placeholder = status.unlocked ? '已解锁；可重新输入密码' : '输入至少 12 位同步密码';
}

async function runAction(button, type, extra = {}) {
  button.disabled = true;
  showNotice('正在处理…');
  try {
    const response = await send(type, extra);
    if (!response?.ok) throw new Error(response?.error || '操作失败');
    showNotice(type === 'LOCK' ? '已锁定' : '操作完成');
    await refresh();
  } catch (error) {
    showNotice(error.message, true);
    await refresh().catch(() => undefined);
  } finally {
    button.disabled = false;
  }
}

$('unlockSync').addEventListener('click', () => {
  const passphrase = $('passphrase').value;
  void runAction($('unlockSync'), 'UNLOCK', { passphrase });
  $('passphrase').value = '';
});
$('lock').addEventListener('click', () => void runAction($('lock'), 'LOCK'));
$('syncNow').addEventListener('click', () => void runAction($('syncNow'), 'SYNC_NOW'));
$('openManager').addEventListener('click', () => chrome.tabs.create({url:chrome.runtime.getURL('manager/index.html')}));
$('openOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());

refresh().catch((error) => showNotice(error.message, true));
