// Desktop client: built-in zero-dependency auto-updater (desktop/src/updater.js).
// Uses local ephemeral loopback HTTP servers (port 0, never port 8080) and pure unit assertions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import {
  DEFAULT_RELEASES_API_URL,
  DEFAULT_TAG_API_URL,
  RELEASES_PAGE_URL,
  checkForUpdates,
  compareVersions,
  extractReleaseCommit,
  extractReleaseVersion,
  isTrustedApiUrl,
  isTrustedReleaseAssetUrl,
  parseSha256Sums,
  parseVersion,
  selectPlatformAsset,
  verifySha256,
} from '../desktop/src/updater.js';

async function withHttpServer(handler, fn) {
  const server = createHttpServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  try {
    return await fn(origin);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function closedPort() {
  const s = createNetServer();
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  const { port } = s.address();
  await new Promise((resolve) => s.close(resolve));
  return port;
}

const RELEASE_ASSETS = [
  { name: 'DaggerfallWorld-0.2.0-windows-x64-setup.exe', browser_download_url: 'https://github.com/andershfranzen/daggerfall-world/releases/download/desktop-v0.2.0/DaggerfallWorld-0.2.0-windows-x64-setup.exe', size: 95_000_000 },
  { name: 'DaggerfallWorld-0.2.0-windows-x64-portable.exe', browser_download_url: 'https://github.com/andershfranzen/daggerfall-world/releases/download/desktop-v0.2.0/DaggerfallWorld-0.2.0-windows-x64-portable.exe', size: 96_000_000 },
  { name: 'DaggerfallWorld-0.2.0-mac-arm64.dmg', browser_download_url: 'https://github.com/andershfranzen/daggerfall-world/releases/download/desktop-v0.2.0/DaggerfallWorld-0.2.0-mac-arm64.dmg', size: 110_000_000 },
  { name: 'DaggerfallWorld-0.2.0-mac-arm64.zip', browser_download_url: 'https://github.com/andershfranzen/daggerfall-world/releases/download/desktop-v0.2.0/DaggerfallWorld-0.2.0-mac-arm64.zip', size: 108_000_000 },
  { name: 'DaggerfallWorld-0.2.0-mac-x64.dmg', browser_download_url: 'https://github.com/andershfranzen/daggerfall-world/releases/download/desktop-v0.2.0/DaggerfallWorld-0.2.0-mac-x64.dmg', size: 112_000_000 },
  { name: 'DaggerfallWorld-0.2.0-mac-x64.zip', browser_download_url: 'https://github.com/andershfranzen/daggerfall-world/releases/download/desktop-v0.2.0/DaggerfallWorld-0.2.0-mac-x64.zip', size: 110_000_000 },
  { name: 'DaggerfallWorld-0.2.0-linux-x86_64.AppImage', browser_download_url: 'https://github.com/andershfranzen/daggerfall-world/releases/download/desktop-v0.2.0/DaggerfallWorld-0.2.0-linux-x86_64.AppImage', size: 115_000_000 },
  { name: 'DaggerfallWorld-0.2.0-linux-amd64.deb', browser_download_url: 'https://github.com/andershfranzen/daggerfall-world/releases/download/desktop-v0.2.0/DaggerfallWorld-0.2.0-linux-amd64.deb', size: 88_000_000 },
  { name: 'DaggerfallWorld-0.2.0-linux-x64.tar.gz', browser_download_url: 'https://github.com/andershfranzen/daggerfall-world/releases/download/desktop-v0.2.0/DaggerfallWorld-0.2.0-linux-x64.tar.gz', size: 114_000_000 },
  { name: 'SHA256SUMS.txt', browser_download_url: 'https://github.com/andershfranzen/daggerfall-world/releases/download/desktop-v0.2.0/SHA256SUMS.txt', size: 1024 },
];

// --------------------------------------------------------------------------- version comparison

test('parseVersion and compareVersions handle semver, tag prefixes, prereleases and invalid input', () => {
  assert.equal(parseVersion('desktop-v0.2.1')?.normalized, '0.2.1');
  assert.equal(parseVersion('v1.2.3-beta.4+sha.abc')?.normalized, '1.2.3-beta.4');
  assert.equal(parseVersion('desktop-latest'), null);
  assert.equal(parseVersion('1.2'), null);
  assert.equal(parseVersion(''), null);
  assert.equal(parseVersion(null), null);

  assert.equal(compareVersions('0.2.0', '0.1.0'), 1);
  assert.equal(compareVersions('0.1.0', '0.2.0'), -1);
  assert.equal(compareVersions('0.1.10', '0.1.2'), 1);
  assert.equal(compareVersions('1.0.0', '0.99.99'), 1);
  assert.equal(compareVersions('desktop-v0.2.0', 'v0.2.0'), 0);
  assert.equal(compareVersions('0.2.0+build.1', '0.2.0+build.2'), 0);

  // SemVer 2.0.0 prerelease ordering
  assert.equal(compareVersions('0.2.0', '0.2.0-rc.1'), 1);
  assert.equal(compareVersions('0.2.0-rc.1', '0.2.0-beta.2'), 1);
  assert.equal(compareVersions('0.2.0-beta.10', '0.2.0-beta.2'), 1);
  assert.equal(compareVersions('0.2.0-beta.1', '0.2.0-1'), 1);
  assert.equal(compareVersions('0.2.0-alpha.1', '0.2.0-alpha'), 1);

  assert.equal(compareVersions('desktop-latest', '0.1.0'), null);
  assert.equal(compareVersions('0.1.0', 'bad'), null);
});

test('extractReleaseVersion and extractReleaseCommit parse versioned and rolling releases', () => {
  assert.equal(extractReleaseVersion({ tag_name: 'desktop-v0.3.4' }), '0.3.4');
  assert.equal(extractReleaseVersion({ tag_name: 'desktop-latest', assets: RELEASE_ASSETS }), '0.2.0');
  assert.equal(extractReleaseVersion({ tag_name: 'desktop-latest', name: 'Desktop Client v0.4.0' }), '0.4.0');
  assert.equal(extractReleaseVersion({ tag_name: 'desktop-latest', assets: [] }), null);

  assert.equal(extractReleaseCommit({ target_commitish: 'a1b2c3d4e5f60708090a' }), 'a1b2c3d4e5f60708090a');
  assert.equal(extractReleaseCommit({ target_commitish: 'main', body: 'Automated builds built from commit `9f8e7d6`.' }), '9f8e7d6');
  assert.equal(extractReleaseCommit({ target_commitish: 'main', body: 'No commit here' }), null);
});

// --------------------------------------------------------------------------- platform asset selection

test('selectPlatformAsset picks the right installer for Windows, macOS (arm64 & x64) and Linux', () => {
  assert.equal(selectPlatformAsset(RELEASE_ASSETS, 'win32', 'x64')?.name, 'DaggerfallWorld-0.2.0-windows-x64-setup.exe');
  assert.equal(
    selectPlatformAsset(RELEASE_ASSETS.filter((a) => !a.name.includes('setup')), 'win32', 'x64')?.name,
    'DaggerfallWorld-0.2.0-windows-x64-portable.exe',
  );

  assert.equal(selectPlatformAsset(RELEASE_ASSETS, 'darwin', 'arm64')?.name, 'DaggerfallWorld-0.2.0-mac-arm64.dmg');
  assert.equal(selectPlatformAsset(RELEASE_ASSETS, 'darwin', 'x64')?.name, 'DaggerfallWorld-0.2.0-mac-x64.dmg');
  assert.equal(
    selectPlatformAsset(RELEASE_ASSETS.filter((a) => !a.name.endsWith('.dmg')), 'darwin', 'arm64')?.name,
    'DaggerfallWorld-0.2.0-mac-arm64.zip',
  );
  // Never cross-match Apple Silicon and Intel macOS binaries
  assert.equal(
    selectPlatformAsset(RELEASE_ASSETS.filter((a) => a.name.includes('mac-x64')), 'darwin', 'arm64'),
    null,
  );
  assert.equal(
    selectPlatformAsset([{ name: 'DaggerfallWorld-0.2.0-mac-universal.dmg' }], 'darwin', 'arm64')?.name,
    'DaggerfallWorld-0.2.0-mac-universal.dmg',
  );

  assert.equal(selectPlatformAsset(RELEASE_ASSETS, 'linux', 'x64')?.name, 'DaggerfallWorld-0.2.0-linux-x86_64.AppImage');
  assert.equal(
    selectPlatformAsset(RELEASE_ASSETS.filter((a) => !a.name.endsWith('.AppImage')), 'linux', 'x64')?.name,
    'DaggerfallWorld-0.2.0-linux-amd64.deb',
  );
  assert.equal(
    selectPlatformAsset(RELEASE_ASSETS.filter((a) => a.name.endsWith('.tar.gz') || a.name === 'SHA256SUMS.txt'), 'linux', 'x64')?.name,
    'DaggerfallWorld-0.2.0-linux-x64.tar.gz',
  );
  assert.equal(selectPlatformAsset(RELEASE_ASSETS, 'linux', 'arm64'), null);
  assert.equal(selectPlatformAsset(RELEASE_ASSETS, 'freebsd', 'x64'), null);
  assert.equal(selectPlatformAsset([], 'linux', 'x64'), null);
});

// --------------------------------------------------------------------------- SHA256SUMS parsing & verification

test('parseSha256Sums parses GNU sha256sum output and rejects malformed or unsafe paths', () => {
  const hashA = 'A'.repeat(64);
  const hashB = '0123456789abcdef'.repeat(4);
  const sums = parseSha256Sums([
    '# Release checksums',
    `${hashA}  DaggerfallWorld-0.2.0-linux-x64.AppImage`,
    `${hashB} *./DaggerfallWorld-0.2.0-windows-x64-setup.exe`,
    'not-a-hash  broken.exe',
    `${hashB}  ../escape.exe`,
    `${hashB}  sub/dir.exe`,
    `${hashB}  __proto__`,
    `${hashB}  constructor`,
    '',
  ].join('\r\n'));

  assert.deepEqual(sums, {
    'DaggerfallWorld-0.2.0-linux-x64.AppImage': hashA.toLowerCase(),
    'DaggerfallWorld-0.2.0-windows-x64-setup.exe': hashB,
  });
  assert.equal(Object.hasOwn(sums, '__proto__'), false);
  assert.equal(Object.hasOwn(sums, 'constructor'), false);
  assert.deepEqual(parseSha256Sums(''), {});
  assert.deepEqual(parseSha256Sums(null), {});
});

test('verifySha256 validates raw payload bytes in constant time', () => {
  const payload = Buffer.from('daggerfall-world-desktop-binary-fixture');
  const digest = createHash('sha256').update(payload).digest('hex');
  assert.equal(verifySha256(payload, digest), true);
  assert.equal(verifySha256(payload, digest.toUpperCase()), true);
  assert.equal(verifySha256(Buffer.from('tampered'), digest), false);
  assert.equal(verifySha256(payload, 'not-hex'), false);
  assert.equal(verifySha256('not-bytes', digest), false);
});

// --------------------------------------------------------------------------- URL trust policy

test('isTrustedReleaseAssetUrl allows only this repo on github.com and objects.githubusercontent.com', () => {
  for (const good of [
    RELEASES_PAGE_URL,
    'https://github.com/andershfranzen/daggerfall-world/releases/tag/desktop-latest',
    'https://github.com/andershfranzen/daggerfall-world/releases/download/desktop-v0.2.0/DaggerfallWorld-0.2.0-linux-x64.AppImage',
    'https://objects.githubusercontent.com/github-production-release-asset-2e65be/12345/asset.dmg?X-Amz-Signature=abc',
  ]) {
    assert.equal(isTrustedReleaseAssetUrl(good), true, good);
  }

  for (const bad of [
    'http://github.com/andershfranzen/daggerfall-world/releases/tag/desktop-latest',
    'https://github.com/otheruser/daggerfall-world/releases/tag/desktop-latest',
    'https://github.com/andershfranzen/other-repo/releases/tag/v1.0.0',
    'https://github.com/andershfranzen/daggerfall-world/../other-repo/releases/download/x/y.exe',
    'https://github.com.evil.test/andershfranzen/daggerfall-world/releases',
    'https://evil.githubusercontent.com/asset.exe',
    'https://objects.githubusercontent.com/',
    'https://github.com:8443/andershfranzen/daggerfall-world/releases',
    'https://user:pass@github.com/andershfranzen/daggerfall-world/releases',
    'http://127.0.0.1:9999/DaggerfallWorld.AppImage',
    'http://localhost:9999/DaggerfallWorld.AppImage',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,hi',
    '',
    null,
  ]) {
    assert.equal(isTrustedReleaseAssetUrl(bad), false, String(bad));
  }

  // Loopback is accepted strictly when allowLoopback: true (dev/test only)
  assert.equal(isTrustedReleaseAssetUrl('http://127.0.0.1:43210/asset.AppImage', { allowLoopback: true }), true);
  assert.equal(isTrustedReleaseAssetUrl('http://localhost:43210/asset.AppImage', { allowLoopback: true }), true);
  assert.equal(isTrustedReleaseAssetUrl('https://evil.test/asset.AppImage', { allowLoopback: true }), false);
});

test('isTrustedApiUrl restricts update feed to this repo on api.github.com unless loopback allowed', () => {
  assert.equal(isTrustedApiUrl(DEFAULT_RELEASES_API_URL), true);
  assert.equal(isTrustedApiUrl(DEFAULT_TAG_API_URL), true);
  assert.equal(isTrustedApiUrl('https://api.github.com/repos/other/daggerfall-world/releases'), false);
  assert.equal(isTrustedApiUrl('http://api.github.com/repos/andershfranzen/daggerfall-world/releases'), false);
  assert.equal(isTrustedApiUrl('http://127.0.0.1:9999/releases'), false);
  assert.equal(isTrustedApiUrl('http://127.0.0.1:9999/releases', { allowLoopback: true }), true);
});

// --------------------------------------------------------------------------- mocked HTTP GitHub API

test('checkForUpdates detects a newer versioned release and attaches SHA-256 from SHA256SUMS.txt', async () => {
  const linuxHash = 'b'.repeat(64);
  const macHash = 'c'.repeat(64);
  let seenUserAgent = '';

  await withHttpServer((req, res) => {
    seenUserAgent = req.headers['user-agent'] || '';
    if (req.url === '/releases') {
      const origin = `http://${req.headers.host}`;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([
        {
          tag_name: 'desktop-v9.9.9',
          draft: true,
          name: 'Draft should be ignored',
          published_at: '2026-12-01T00:00:00Z',
          html_url: `${origin}/releases/tag/desktop-v9.9.9`,
          assets: [],
        },
        {
          tag_name: 'desktop-v0.2.0',
          draft: false,
          name: 'Daggerfall World Desktop Client (desktop-v0.2.0)',
          target_commitish: 'deadbeef1234567890',
          published_at: '2026-11-28T12:00:00Z',
          html_url: `${origin}/releases/tag/desktop-v0.2.0`,
          assets: [
            { name: 'DaggerfallWorld-0.2.0-linux-x64.AppImage', browser_download_url: `${origin}/downloads/DaggerfallWorld-0.2.0-linux-x64.AppImage`, size: 118_400_000 },
            { name: 'DaggerfallWorld-0.2.0-mac-arm64.dmg', browser_download_url: `${origin}/downloads/DaggerfallWorld-0.2.0-mac-arm64.dmg`, size: 112_000_000 },
            { name: 'SHA256SUMS.txt', browser_download_url: `${origin}/downloads/SHA256SUMS.txt`, size: 256 },
          ],
        },
      ]));
      return;
    }
    if (req.url === '/downloads/SHA256SUMS.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(`${linuxHash}  DaggerfallWorld-0.2.0-linux-x64.AppImage\n${macHash}  DaggerfallWorld-0.2.0-mac-arm64.dmg\n`);
      return;
    }
    res.writeHead(404).end();
  }, async (origin) => {
    const result = await checkForUpdates({
      currentVersion: '0.1.0',
      platform: 'linux',
      arch: 'x64',
      apiUrl: `${origin}/releases`,
      allowLoopback: true,
    });
    assert.equal(result.ok, true);
    assert.equal(result.status, 'update-available');
    assert.equal(result.updateAvailable, true);
    assert.equal(result.reason, 'newer-version');
    assert.equal(result.latestVersion, '0.2.0');
    assert.equal(result.tag, 'desktop-v0.2.0');
    assert.equal(result.commit, 'deadbeef1234567890');
    assert.equal(result.asset?.name, 'DaggerfallWorld-0.2.0-linux-x64.AppImage');
    assert.equal(result.asset?.size, 118_400_000);
    assert.equal(result.asset?.sha256, linuxHash);
    assert.equal(result.checksumsUrl, `${origin}/downloads/SHA256SUMS.txt`);
    assert.match(seenUserAgent, /^DaggerfallWorldDesktop\/0\.1\.0/);

    // Same server, already on 0.2.0 -> up-to-date
    const current = await checkForUpdates({
      currentVersion: '0.2.0',
      platform: 'darwin',
      arch: 'arm64',
      apiUrl: `${origin}/releases`,
      allowLoopback: true,
    });
    assert.equal(current.ok, true);
    assert.equal(current.status, 'up-to-date');
    assert.equal(current.updateAvailable, false);
    assert.equal(current.asset?.name, 'DaggerfallWorld-0.2.0-mac-arm64.dmg');
    assert.equal(current.asset?.sha256, macHash);
  });
});

test('checkForUpdates detects rolling desktop-latest build updates via commit/publishedAt metadata', async () => {
  await withHttpServer((req, res) => {
    const origin = `http://${req.headers.host}`;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      tag_name: 'desktop-latest',
      name: 'Daggerfall World Desktop Client (Latest build)',
      body: 'Automated builds built from commit `f00ba12`.',
      published_at: '2026-11-28T16:00:00Z',
      html_url: `${origin}/releases/tag/desktop-latest`,
      assets: [
        { name: 'DaggerfallWorld-0.1.0-windows-x64-setup.exe', browser_download_url: `${origin}/downloads/setup.exe`, size: 94_000_000 },
      ],
    }));
  }, async (origin) => {
    const newer = await checkForUpdates({
      currentVersion: '0.1.0',
      currentCommit: '1111111',
      currentPublishedAt: '2026-11-27T12:00:00Z',
      platform: 'win32',
      arch: 'x64',
      apiUrl: `${origin}/releases/tags/desktop-latest`,
      allowLoopback: true,
    });
    assert.equal(newer.ok, true);
    assert.equal(newer.status, 'update-available');
    assert.equal(newer.reason, 'newer-build');
    assert.equal(newer.commit, 'f00ba12');
    assert.equal(newer.asset?.name, 'DaggerfallWorld-0.1.0-windows-x64-setup.exe');

    const sameBuild = await checkForUpdates({
      currentVersion: '0.1.0',
      currentCommit: 'f00ba1234567',
      currentPublishedAt: '2026-11-28T16:00:00Z',
      platform: 'win32',
      arch: 'x64',
      apiUrl: `${origin}/releases/tags/desktop-latest`,
      allowLoopback: true,
    });
    assert.equal(sameBuild.ok, true);
    assert.equal(sameBuild.status, 'up-to-date');
    assert.equal(sameBuild.updateAvailable, false);
  });
});

test('checkForUpdates strips untrusted asset/release URLs and blocks untrusted API endpoints', async () => {
  const blocked = await checkForUpdates({
    currentVersion: '0.1.0',
    apiUrl: 'https://evil.example/releases',
    allowLoopback: false,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 'error');

  const blockedLoopback = await checkForUpdates({
    currentVersion: '0.1.0',
    apiUrl: 'http://127.0.0.1:9999/releases',
    allowLoopback: false,
  });
  assert.equal(blockedLoopback.ok, false);
  assert.equal(blockedLoopback.status, 'error');

  await withHttpServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      tag_name: 'desktop-v0.2.0',
      html_url: 'https://evil.example/phish',
      assets: [
        { name: 'DaggerfallWorld-0.2.0-linux-x64.AppImage', browser_download_url: 'https://evil.example/malware.AppImage', size: 10 },
        { name: 'SHA256SUMS.txt', browser_download_url: 'https://evil.example/SHA256SUMS.txt', size: 10 },
      ],
    }));
  }, async (origin) => {
    const res = await checkForUpdates({
      currentVersion: '0.1.0',
      platform: 'linux',
      arch: 'x64',
      apiUrl: `${origin}/releases`,
      allowLoopback: true,
    });
    assert.equal(res.ok, true);
    assert.equal(res.updateAvailable, true);
    assert.equal(res.releaseUrl, RELEASES_PAGE_URL, 'untrusted html_url falls back to canonical releases page');
    assert.equal(res.asset, null, 'untrusted asset download URL is rejected');
    assert.equal(res.checksumsUrl, null, 'untrusted checksums URL is rejected');
  });
});

test('checkForUpdates handles HTTP errors and offline hosts gracefully without throwing', async () => {
  await withHttpServer((_req, res) => {
    res.writeHead(403, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ message: 'API rate limit exceeded' }));
  }, async (origin) => {
    const limited = await checkForUpdates({
      currentVersion: '0.1.0',
      apiUrl: `${origin}/releases`,
      allowLoopback: true,
    });
    assert.equal(limited.ok, false);
    assert.equal(limited.status, 'error');
    assert.equal(limited.httpStatus, 403);
    assert.match(limited.error, /rate limit/i);
  });

  const dead = await closedPort();
  const offline = await checkForUpdates({
    currentVersion: '0.1.0',
    apiUrl: `http://127.0.0.1:${dead}/releases`,
    allowLoopback: true,
    timeoutMs: 2000,
  });
  assert.equal(offline.ok, false);
  assert.equal(offline.status, 'offline');
  assert.equal(offline.updateAvailable, false);
  assert.match(offline.error, /offline|reach/i);
});
