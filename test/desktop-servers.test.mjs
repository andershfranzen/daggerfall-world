// Desktop client: server selection, URL validation and the navigation guard (desktop/src/servers.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  OFFICIAL_ORIGIN, LOCAL_ORIGIN, normalizeServerUrl, resolveServer, isSameOrigin, isSafeExternalUrl,
  classifyNavigation, isLoopbackHost, isHttpsUpgrade,
} from '../desktop/src/servers.js';

test('defaults point at the official play page', () => {
  const s = resolveServer(undefined);
  assert.equal(s.mode, 'official');
  assert.equal(s.origin, 'https://daggerfall.world');
  assert.equal(s.playUrl, 'https://daggerfall.world/play.html');
  assert.equal(OFFICIAL_ORIGIN, 'https://daggerfall.world');
  assert.equal(LOCAL_ORIGIN, 'http://127.0.0.1:8080');
});

test('local and custom servers resolve to their play page', () => {
  assert.equal(resolveServer({ mode: 'local' }).playUrl, 'http://127.0.0.1:8080/play.html');
  const c = resolveServer({ mode: 'custom', customUrl: 'https://play.example.org:8443/some/path?x=1' });
  assert.deepEqual([c.mode, c.origin, c.playUrl, c.insecure], ['custom', 'https://play.example.org:8443', 'https://play.example.org:8443/play.html', false]);
});

test('an unusable custom address falls back to the official server', () => {
  for (const customUrl of ['', 'javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.org', undefined, 42]) {
    assert.equal(resolveServer({ mode: 'custom', customUrl }).mode, 'official', String(customUrl));
  }
  assert.equal(resolveServer({ mode: 'nonsense' }).mode, 'official');
});

test('normalizeServerUrl accepts http and https and reduces to an origin', () => {
  assert.deepEqual(normalizeServerUrl('https://Example.ORG/play.html#x'), { ok: true, origin: 'https://example.org', insecure: false });
  assert.deepEqual(normalizeServerUrl('  http://127.0.0.1:8080/  '), { ok: true, origin: 'http://127.0.0.1:8080', insecure: false });
  assert.deepEqual(normalizeServerUrl('http://game.example.org'), { ok: true, origin: 'http://game.example.org', insecure: true });
  assert.deepEqual(normalizeServerUrl('http://[::1]:9000'), { ok: true, origin: 'http://[::1]:9000', insecure: false });
});

test('a missing scheme defaults to https, or http for loopback and LAN hosts', () => {
  assert.equal(normalizeServerUrl('daggerfall.world').origin, 'https://daggerfall.world');
  assert.equal(normalizeServerUrl('example.org:8443/play.html').origin, 'https://example.org:8443');
  assert.equal(normalizeServerUrl('localhost:8080').origin, 'http://localhost:8080');
  assert.equal(normalizeServerUrl('127.0.0.1:8080').origin, 'http://127.0.0.1:8080');
  assert.equal(normalizeServerUrl('192.168.1.20:8080').origin, 'http://192.168.1.20:8080');
  assert.equal(normalizeServerUrl('gamebox:8080').origin, 'http://gamebox:8080');
});

test('normalizeServerUrl rejects everything that is not a plain http(s) server', () => {
  const bad = [
    '', '   ', null, undefined, 42, {},
    'javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,<script>1</script>', 'file:///etc/passwd', 'file:/etc/passwd',
    'ftp://example.org', 'ws://example.org', 'chrome://settings', 'about:blank', 'vbscript:x', 'blob:https://example.org/1',
    'https://user:pass@example.org', 'https://user@example.org',
    'https://exa mple.org', 'https://example.org/<script>', 'https://example.org\\@evil.test', 'https://', 'http://:8080',
    'https://example.org\n.evil.test', `https://${'a'.repeat(3000)}.org`,
  ];
  for (const input of bad) {
    const res = normalizeServerUrl(input);
    assert.equal(res.ok, false, `should reject ${JSON.stringify(input)}`);
    assert.equal(typeof res.error, 'string');
  }
});

test('same-origin check is exact about scheme, host and port', () => {
  const o = 'https://daggerfall.world';
  assert.ok(isSameOrigin('https://daggerfall.world/play.html?x=1#y', o));
  assert.ok(isSameOrigin('https://daggerfall.world/patch-notes/', o));
  for (const url of [
    'http://daggerfall.world/play.html', 'https://daggerfall.world:8443/', 'https://www.daggerfall.world/',
    'https://daggerfall.world.evil.test/', 'https://evil.test/daggerfall.world', 'https://daggerfall.world@evil.test/',
    'file:///play.html', 'javascript:1', 'about:blank', '', null,
  ]) assert.equal(isSameOrigin(url, o), false, String(url));
  assert.equal(isSameOrigin('https://daggerfall.world/', undefined), false);
});

test('only credential-free https links may leave for the system browser', () => {
  assert.ok(isSafeExternalUrl('https://github.com/example/repo/issues/new'));
  for (const url of [
    'http://example.org', 'file:///etc/passwd', 'javascript:alert(1)', 'mailto:a@b.c', 'smb://host/share', 'ms-msdt:/id',
    'https://user:pw@example.org', 'data:text/html,x', '', null, undefined, 7, `https://example.org/${'a'.repeat(3000)}`,
  ]) assert.equal(isSafeExternalUrl(url), false, String(url));
});

test('navigation guard: stay on the server, send https elsewhere, deny the rest', () => {
  const o = 'http://127.0.0.1:8080';
  assert.equal(classifyNavigation('http://127.0.0.1:8080/play.html', o), 'allow');
  assert.equal(classifyNavigation('http://127.0.0.1:8080/guide/', o), 'allow');
  assert.equal(classifyNavigation('https://github.com/x/y', o), 'external');
  assert.equal(classifyNavigation('http://127.0.0.1:9999/play.html', o), 'deny');
  assert.equal(classifyNavigation('http://localhost:8080/play.html', o), 'deny');
  assert.equal(classifyNavigation('http://evil.test/', o), 'deny');
  assert.equal(classifyNavigation('file:///etc/passwd', o), 'deny');
  assert.equal(classifyNavigation('javascript:alert(1)', o), 'deny');
  assert.equal(classifyNavigation('data:text/html,hi', o), 'deny');
  assert.equal(classifyNavigation('not a url', o), 'deny');
});

test('loopback hosts and https upgrades', () => {
  for (const h of ['localhost', '127.0.0.1', '127.8.9.1', '[::1]', 'dev.localhost', 'LOCALHOST']) assert.ok(isLoopbackHost(h), h);
  for (const h of ['example.org', '128.0.0.1', 'localhost.evil.test', '', undefined]) assert.equal(isLoopbackHost(h), false, String(h));
  assert.ok(isHttpsUpgrade('http://example.org', 'https://example.org'));
  assert.equal(isHttpsUpgrade('http://example.org', 'https://evil.test'), false);
  assert.equal(isHttpsUpgrade('http://example.org:8080', 'https://example.org'), false);
  assert.equal(isHttpsUpgrade('https://example.org', 'http://example.org'), false);
});
