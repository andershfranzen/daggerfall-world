// Launcher and settings page. Talks to the main process only through window.dfwLauncher
// (src/preload.cjs); it has no Node access and loads nothing from the network.
'use strict';

const api = window.dfwLauncher;
const $ = (id) => document.getElementById(id);
const ui = {
  version: $('version'), official: $('official-origin'), local: $('local-origin'),
  radios: [...document.querySelectorAll('input[name="server"]')],
  customRow: $('custom-row'), customUrl: $('custom-url'), customSave: $('custom-save'), serverNote: $('server-note'),
  status: $('arena2-status'), path: $('arena2-path'), choose: $('arena2-choose'), detect: $('arena2-detect'),
  forget: $('arena2-forget'), found: $('arena2-found'),
  updatePill: $('update-pill'), updateCheck: $('update-check'),
  updateBanner: $('update-banner'), updateBadge: $('update-badge'), updateTitle: $('update-title'),
  updateDetail: $('update-detail'), updateSha: $('update-sha'), updateActions: $('update-actions'),
  updateDownload: $('update-download'), updateRelease: $('update-release'),
  updateChecksums: $('update-checksums'), updateDismiss: $('update-dismiss'),
  play: $('play'), playNote: $('play-note'), launcherKey: $('launcher-key'), fsKey: $('fs-key'),
};
const OPTIONS = ['startFullscreen', 'hardwareAcceleration', 'showLauncherOnStart', 'autoCheckUpdates'];
const host = (origin) => origin.replace(/^https?:\/\//, '');

let state = null;
let autoDetected = false;
let updateInfo = null;
let updateDismissed = false;
let updateChecking = false;

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

function renderUpdate(info, { manual = false } = {}) {
  updateInfo = info;
  if (updateChecking) {
    ui.updatePill.hidden = false;
    ui.updatePill.dataset.state = 'checking';
    ui.updatePill.textContent = 'Checking…';
    ui.updateCheck.disabled = true;
    return;
  }
  ui.updateCheck.disabled = false;

  if (!info) {
    ui.updatePill.hidden = true;
    ui.updateBanner.hidden = true;
    return;
  }

  if (info.ok && info.updateAvailable) {
    if (updateDismissed && !manual) {
      ui.updatePill.hidden = false;
      ui.updatePill.dataset.state = 'available';
      ui.updatePill.textContent = 'Update available';
      ui.updateBanner.hidden = true;
      return;
    }

    // Banner is visible with its own badge, so hide the duplicate header pill.
    ui.updatePill.hidden = true;
    ui.updateBanner.hidden = false;
    ui.updateBanner.dataset.state = 'available';
    ui.updateBadge.textContent = 'Update available';
    const tagPart = info.tag ? ` (${info.tag})` : '';
    const commitPart = !info.tag || info.tag === 'desktop-latest'
      ? (info.commit ? ` · commit ${info.commit.slice(0, 7)}` : '')
      : '';
    ui.updateTitle.textContent = `v${info.latestVersion}${tagPart}${commitPart}`;

    if (info.asset) {
      const sizeText = formatBytes(info.asset.size);
      ui.updateDetail.textContent = sizeText
        ? `Ready for this computer: ${info.asset.name} (${sizeText})`
        : `Ready for this computer: ${info.asset.name}`;
      ui.updateDownload.textContent = 'Download update';
      ui.updateDownload.hidden = false;
    } else {
      ui.updateDetail.textContent = 'Open the GitHub Release page to choose a package for your computer.';
      ui.updateDownload.hidden = true;
    }

    if (info.asset?.sha256) {
      ui.updateSha.hidden = false;
      ui.updateSha.textContent = `SHA-256: ${info.asset.sha256}`;
    } else {
      ui.updateSha.hidden = true;
      ui.updateSha.textContent = '';
    }

    ui.updateActions.hidden = false;
    ui.updateRelease.hidden = !info.releaseUrl;
    ui.updateChecksums.hidden = !info.checksumsUrl;
    return;
  }

  if (info.ok) {
    ui.updatePill.hidden = false;
    ui.updatePill.dataset.state = 'current';
    ui.updatePill.textContent = 'Up to date';
    ui.updateBanner.hidden = true;
    return;
  }

  ui.updatePill.hidden = false;
  ui.updatePill.dataset.state = info.status === 'offline' ? 'offline' : 'error';
  ui.updatePill.textContent = info.status === 'offline' ? 'Offline' : 'Check failed';

  if (manual) {
    ui.updateBanner.hidden = false;
    ui.updateBanner.dataset.state = info.status === 'offline' ? 'offline' : 'error';
    ui.updateBadge.textContent = info.status === 'offline' ? 'Offline' : 'Update check failed';
    ui.updateTitle.textContent = 'Could not check for updates';
    ui.updateDetail.textContent = info.error || 'Could not reach GitHub Releases.';
    ui.updateSha.hidden = true;
    ui.updateSha.textContent = '';
    ui.updateActions.hidden = true;
  } else {
    ui.updateBanner.hidden = true;
  }
}

async function checkUpdates({ manual = false } = {}) {
  if (updateChecking) return;
  updateChecking = true;
  if (manual) updateDismissed = false;
  renderUpdate(updateInfo, { manual });
  let res;
  try {
    res = await api.checkUpdate();
  } catch {
    res = { ok: false, status: 'offline', updateAvailable: false, error: 'Could not reach GitHub Releases.' };
  }
  updateChecking = false;
  renderUpdate(res, { manual });
}

function note(el, text, isError = false) {
  el.textContent = text || '';
  if (isError) el.dataset.state = 'error';
  else delete el.dataset.state;
}

function render(next) {
  state = next;
  ui.version.textContent = `v${state.version}`;
  ui.official.textContent = host(state.officialOrigin);
  ui.local.textContent = host(state.localOrigin);
  const mac = state.platform === 'darwin';
  ui.launcherKey.textContent = mac ? '⌘,' : 'Ctrl+,';
  ui.fsKey.textContent = mac ? '⌃⌘F' : 'F11';

  // While the player is typing a custom address the Custom card stays selected.
  const editingCustom = !ui.customRow.hidden && state.server.mode !== 'custom';
  if (!editingCustom) {
    for (const r of ui.radios) r.checked = r.value === state.server.mode;
    ui.customRow.hidden = state.server.mode !== 'custom';
  }
  if (document.activeElement !== ui.customUrl && state.server.customUrl) ui.customUrl.value = state.server.customUrl;
  if (!editingCustom) {
    note(ui.serverNote, state.server.insecure
      ? 'This server does not use https. Your sign-in would travel unencrypted; only use it on a network you trust.'
      : '');
  }

  const a = state.arena2;
  ui.path.hidden = !a.dir;
  ui.path.textContent = a.dir || '';
  ui.forget.hidden = !a.dir;
  if (a.ok) {
    ui.status.dataset.state = 'ready';
    ui.status.textContent = `Ready — ${a.fileCount.toLocaleString()} game files found. This folder is remembered.`;
    ui.choose.textContent = 'Change folder…';
    ui.found.hidden = true;
  } else if (a.dir) {
    ui.status.dataset.state = 'error';
    ui.status.textContent = a.problem || 'The saved ARENA2 folder cannot be used.';
    ui.choose.textContent = 'Choose ARENA2 folder…';
  } else {
    ui.status.dataset.state = 'empty';
    ui.status.textContent = 'No ARENA2 folder chosen yet.';
    ui.choose.textContent = 'Choose ARENA2 folder…';
  }

  for (const key of OPTIONS) $(`opt-${key}`).checked = !!state.options[key];
  ui.play.disabled = !a.ok;
  ui.play.textContent = a.ok ? 'Play' : 'Choose ARENA2 folder to play';
  note(ui.playNote, a.ok
    ? `Connects to ${state.server.label}.`
    : 'A valid Daggerfall ARENA2 folder is required before you can play.');
}

function showFound(list) {
  ui.found.replaceChildren();
  for (const item of list) {
    const li = document.createElement('li');
    const where = document.createElement('div');
    where.className = 'where';
    const title = document.createElement('strong');
    title.textContent = `${item.source} — ${item.fileCount.toLocaleString()} files`;
    const path = document.createElement('span');
    path.className = 'mono';
    path.textContent = item.dir;
    where.append(title, path);
    const use = document.createElement('button');
    use.type = 'button';
    use.className = 'btn';
    use.textContent = 'Use this folder';
    use.addEventListener('click', async () => {
      const res = await api.useArena2(item.dir);
      render(res.state);
      if (!res.ok) note(ui.status, res.problem, true);
    });
    li.append(where, use);
    ui.found.append(li);
  }
  ui.found.hidden = !list.length;
}

async function detect({ quiet = false } = {}) {
  ui.detect.disabled = true;
  if (!quiet) {
    ui.status.dataset.state = 'empty';
    ui.status.textContent = 'Looking for Daggerfall on this computer…';
  }
  let list = [];
  try {
    list = await api.detectArena2();
  } catch { /* treated as nothing found */ }
  ui.detect.disabled = false;
  showFound(list);
  if (list.length) {
    ui.status.dataset.state = 'empty';
    ui.status.textContent = list.length === 1 ? 'Found a Daggerfall install on this computer:' : 'Found Daggerfall installs on this computer:';
  } else if (!quiet) {
    ui.status.dataset.state = 'empty';
    ui.status.textContent = 'No Daggerfall install was found in the usual places. Choose the ARENA2 folder yourself.';
  }
}

async function chooseServer(mode) {
  if (mode === 'custom') {
    ui.customRow.hidden = false;
    ui.customUrl.focus();
    // Nothing is saved until the address is confirmed with "Use this server".
    if (state.server.customUrl && state.server.mode !== 'custom') return saveCustom();
    return;
  }
  ui.customRow.hidden = true;
  const res = await api.setServer(mode, '');
  if (res.ok) render(res.state);
}

async function saveCustom() {
  const res = await api.setServer('custom', ui.customUrl.value);
  if (!res.ok) return note(ui.serverNote, res.error, true);
  ui.customUrl.blur();
  render(res.state);
  ui.customUrl.value = res.state.server.customUrl;
}

for (const r of ui.radios) r.addEventListener('change', () => { if (r.checked) chooseServer(r.value); });
ui.customSave.addEventListener('click', saveCustom);
ui.customUrl.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveCustom(); });
ui.customUrl.addEventListener('input', () => note(ui.serverNote, ''));

ui.choose.addEventListener('click', async () => {
  ui.choose.disabled = true;
  try {
    const res = await api.chooseArena2();
    render(res.state);
    if (!res.ok && !res.canceled) note(ui.status, res.problem, true), (ui.status.dataset.state = 'error');
  } finally {
    ui.choose.disabled = false;
  }
});
ui.detect.addEventListener('click', () => detect());
ui.forget.addEventListener('click', async () => render(await api.forgetArena2()));

for (const key of OPTIONS) {
  $(`opt-${key}`).addEventListener('change', async (e) => render(await api.setOption(key, e.target.checked)));
}

ui.updateCheck.addEventListener('click', () => checkUpdates({ manual: true }));
ui.updateDismiss.addEventListener('click', () => {
  updateDismissed = true;
  renderUpdate(updateInfo, { manual: false });
});
ui.updateDownload.addEventListener('click', () => {
  const url = updateInfo?.asset?.url || updateInfo?.releaseUrl || '';
  if (url) api.openUpdate(url);
});
ui.updateRelease.addEventListener('click', () => {
  if (updateInfo?.releaseUrl) api.openUpdate(updateInfo.releaseUrl);
});
ui.updateChecksums.addEventListener('click', () => {
  if (updateInfo?.checksumsUrl) api.openUpdate(updateInfo.checksumsUrl);
});

ui.play.addEventListener('click', async () => {
  if (!state?.arena2?.ok) {
    note(ui.playNote, 'Choose your Daggerfall ARENA2 folder before playing.', true);
    return;
  }
  // An address still sitting in the box is confirmed first, so Play never ignores it.
  if (!ui.customRow.hidden && ui.customUrl.value.trim() !== state.server.customUrl) {
    const res = await api.setServer('custom', ui.customUrl.value);
    if (!res.ok) return note(ui.serverNote, res.error, true);
  } else if (!ui.customRow.hidden && state.server.mode !== 'custom') {
    return note(ui.serverNote, 'Enter the address of your server, or choose Official or Local.', true);
  }
  ui.play.disabled = true;
  note(ui.playNote, 'Connecting…');
  const res = await api.play();
  if (res && res.ok === false) {
    if (res.state) render(res.state);
    note(ui.playNote, res.error || 'Choose your Daggerfall ARENA2 folder before playing.', true);
  }
});

(async () => {
  render(await api.state());
  if (state.update) {
    renderUpdate(state.update, { manual: false });
  } else if (state.options.autoCheckUpdates) {
    checkUpdates({ manual: false });
  }
  // First run: offer installs found on this computer. The player still confirms the folder.
  if (!state.arena2.ok && !autoDetected) {
    autoDetected = true;
    detect({ quiet: true });
  }
})();
