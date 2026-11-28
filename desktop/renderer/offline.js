// Connection-error page: shown when the selected server cannot be loaded.
'use strict';

const api = window.dfwLauncher;
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const RETRY_SECONDS = 20;

$('server').textContent = params.get('server') || '';
const reason = params.get('reason') || '';
$('reason').textContent = reason ? `Details: ${reason}` : '';
if (/^HTTP \d+/.test(reason)) {
  $('explain').textContent = 'The server answered, but the game page is not available there. Check the address, or choose a different server.';
}

let left = RETRY_SECONDS;
let timer = null;

function retry() {
  clearInterval(timer);
  $('retry').disabled = true;
  $('auto').textContent = 'Connecting…';
  api.play();
}

function tick() {
  if (!navigator.onLine) {
    $('auto').textContent = 'This computer is offline. Retrying when the connection returns.';
    return;
  }
  $('auto').textContent = `Retrying in ${left} s.`;
  if (left-- <= 0) retry();
}

$('retry').addEventListener('click', retry);
$('switch').addEventListener('click', () => {
  clearInterval(timer);
  window.dfwDesktop.openLauncher();
});
$('quit').addEventListener('click', () => api.quit());
window.addEventListener('online', retry);

timer = setInterval(tick, 1000);
tick();
