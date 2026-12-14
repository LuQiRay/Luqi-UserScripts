const $ = (id) => document.getElementById(id);

function send(type, extra = {}) {
  return chrome.runtime.sendMessage({ type, ...extra });
}

function configFromForm() {
  return {
    owner: $('owner').value,
    repo: $('repo').value,
    token: $('token').value,
    branch: $('branch').value || 'main',
    path: $('path').value || 'bookmarks/shared-v2.enc.json',
    githubEnabled: $('githubEnabled').checked,
    icloudEnabled: $('icloudEnabled').checked,
  };
}

function notice(message, error = false) {
  $('notice').textContent = message;
  $('notice').style.color = error ? '#d64545' : '#22a06b';
}

async function load() {
  const response = await send('GET_STATUS');
  if (!response?.ok) throw new Error(response?.error || '读取设置失败');
  const repo = response.result.repository;
  if (repo) {
    const [owner, name] = repo.split('/');
    $('owner').value = owner || '';
    $('repo').value = name || '';
  }
  const stored = await chrome.storage.local.get('luqiBookmarkSyncConfig');
  const config = stored.luqiBookmarkSyncConfig;
  if (config) {
    $('branch').value = config.branch || 'main';
    $('path').value = config.path || 'bookmarks/shared-v2.enc.json';
    $('githubEnabled').checked = config.githubEnabled !== false;
    $('icloudEnabled').checked = Boolean(config.icloudEnabled);
    // Do not refill the PAT into the DOM. User can replace it explicitly.
  }
}

$('save').addEventListener('click', async () => {
  $('save').disabled = true;
  try {
    const response = await send('SAVE_CONFIG', { config: configFromForm() });
    if (!response?.ok) throw new Error(response?.error || '保存失败');
    notice('设置已保存。下一步请验证仓库权限。');
    $('token').value = '';
  } catch (error) {
    notice(error.message, true);
  } finally {
    $('save').disabled = false;
  }
});

$('verify').addEventListener('click', async () => {
  $('verify').disabled = true;
  try {
    // Save first so the background verifier always uses the latest form values.
    const saved = await send('SAVE_CONFIG', { config: configFromForm() });
    if (!saved?.ok) throw new Error(saved?.error || '保存配置失败');
    if (!$('githubEnabled').checked) throw new Error('请先勾选启用 GitHub 同步');
    const response = await send('VERIFY_CONFIG');
    if (!response?.ok) throw new Error(response?.error || '验证失败');
    notice(`连接成功：${response.result.repository} · Private · 写入权限正常`);
    $('token').value = '';
  } catch (error) {
    notice(error.message, true);
  } finally {
    $('verify').disabled = false;
  }
});

load().catch((error) => notice(error.message, true));

$('verifyIcloud').addEventListener('click', async () => {
  $('verifyIcloud').disabled = true;
  try {
    const response = await send('VERIFY_ICLOUD');
    if (!response?.ok) throw new Error(response?.error || 'iCloud Bridge 验证失败');
    $('icloudNotice').textContent = `连接成功：${response.result.directory}`;
    $('icloudNotice').style.color = '#22a06b';
  } catch (error) {
    $('icloudNotice').textContent = error.message;
    $('icloudNotice').style.color = '#d64545';
  } finally {
    $('verifyIcloud').disabled = false;
  }
});


function renderSimpleList(container, items, emptyText, renderItem) {
  container.replaceChildren();
  if (!items.length) { container.textContent = emptyText; return; }
  for (const item of items) {
    const row = document.createElement('div');
    row.style.padding = '8px 0';
    row.style.borderTop = '1px solid color-mix(in srgb, CanvasText 12%, transparent)';
    renderItem(row, item);
    container.append(row);
  }
}

$('loadConflicts')?.addEventListener('click', async () => {
  try {
    const response = await send('LIST_CONFLICTS');
    if (!response.ok) throw new Error(response.error);
    renderSimpleList($('conflictList'), response.result, '没有待处理冲突。', (row, item) => {
      const title = document.createElement('div');
      title.textContent = `${item.field} · ${item.nodeId}`;
      const detail = document.createElement('div');
      detail.textContent = `当前：${JSON.stringify(item.winner)}；另一个版本：${JSON.stringify(item.loser)}`;
      const actions = document.createElement('div');
      for (const choice of ['winner', 'loser']) {
        const button = document.createElement('button'); button.className = 'secondary';
        button.textContent = choice === 'winner' ? '保留当前版本' : '采用另一个版本';
        button.addEventListener('click', async () => {
          const result = await send('RESOLVE_CONFLICT', { key: item.key, choice });
          if (!result.ok) notice(result.error, true); else { notice('冲突已解决'); $('loadConflicts').click(); }
        });
        actions.append(button);
      }
      row.append(title, detail, actions);
    });
  } catch (error) { notice(error.message, true); }
});

$('loadDeleted')?.addEventListener('click', async () => {
  try {
    const response = await send('LIST_DELETED');
    if (!response.ok) throw new Error(response.error);
    renderSimpleList($('deletedList'), response.result, '回收站为空。', (row, item) => {
      const label = document.createElement('span'); label.textContent = `${item.title} · ${item.type}`;
      const restore = document.createElement('button'); restore.className = 'secondary'; restore.textContent = '恢复';
      restore.addEventListener('click', async () => {
        const result = await send('RESTORE_DELETED', { id: item.id });
        if (!result.ok) notice(result.error, true); else { notice('书签已恢复'); $('loadDeleted').click(); }
      });
      row.append(label, restore);
    });
  } catch (error) { notice(error.message, true); }
});

$('loadRecovery')?.addEventListener('click', async () => {
  try {
    const response = await send('LIST_RECOVERY');
    if (!response.ok) throw new Error(response.error);
    renderSimpleList($('recoveryList'), response.result, '暂无历史恢复点。', (row, item) => {
      const label = document.createElement('span'); label.textContent = `${item.createdAt} · r${item.revision} · ${item.reason}`;
      const restore = document.createElement('button'); restore.className = 'secondary'; restore.textContent = '恢复此版本';
      restore.addEventListener('click', async () => {
        if (!confirm('恢复将覆盖云端当前书签版本，是否继续？')) return;
        const result = await send('RESTORE_RECOVERY', { id: item.id });
        if (!result.ok) notice(result.error, true); else notice(`恢复完成：revision ${result.result.revision}`);
      });
      row.append(label, restore);
    });
  } catch (error) { notice(error.message, true); }
});
