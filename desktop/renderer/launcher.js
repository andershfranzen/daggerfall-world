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
  play: $('play'), playNote: $('play-note'), launcherKey: $('launcher-key'), fsKey: $('fs-key'),
};
const OPTIONS = ['startFullscreen', 'hardwareAcceleration', 'showLauncherOnStart'];
const host = (origin) => origin.replace(/^https?:\/\//, '');

let state = null;
let autoDetected = false;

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
  ui.play.textContent = a.ok ? 'Play' : 'Play without game data';
  note(ui.playNote, a.ok ? `Connects to ${state.server.label}.` : 'You can also choose the folder on the game\'s own start screen.');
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

ui.play.addEventListener('click', async () => {
  // An address still sitting in the box is confirmed first, so Play never ignores it.
  if (!ui.customRow.hidden && ui.customUrl.value.trim() !== state.server.customUrl) {
    const res = await api.setServer('custom', ui.customUrl.value);
    if (!res.ok) return note(ui.serverNote, res.error, true);
  } else if (!ui.customRow.hidden && state.server.mode !== 'custom') {
    return note(ui.serverNote, 'Enter the address of your server, or choose Official or Local.', true);
  }
  ui.play.disabled = true;
  note(ui.playNote, 'Connecting…');
  api.play();
});

(async () => {
  render(await api.state());
  // First run: offer installs found on this computer. The player still confirms the folder.
  if (!state.arena2.ok && !autoDetected) {
    autoDetected = true;
    detect({ quiet: true });
  }
})();
