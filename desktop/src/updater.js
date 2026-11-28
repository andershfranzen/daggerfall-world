// Built-in zero-dependency auto-updater for the Daggerfall World desktop client.
// Pure Node (no Electron imports, no third-party packages, no console logging) so every rule
// is unit-tested directly under plain Node (test/desktop-updater.test.mjs).
import { createHash, timingSafeEqual } from 'node:crypto';
import { isLoopbackHost } from './servers.js';

export const GITHUB_OWNER = 'andershfranzen';
export const GITHUB_REPO = 'daggerfall-world';
export const LATEST_RELEASE_TAG = 'desktop-latest';
export const RELEASES_PAGE_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
export const DEFAULT_RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases?per_page=10`;
export const DEFAULT_TAG_API_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/tags/${LATEST_RELEASE_TAG}`;

const MAX_URL_LENGTH = 2048;
const MAX_CHECKSUMS_BYTES = 64 * 1024;
const MAX_API_BYTES = 512 * 1024;
const DEFAULT_TIMEOUT_MS = 8000;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SHA256_RE = /^[0-9a-f]{64}$/i;
const COMMIT_RE = /^[0-9a-f]{7,40}$/i;
const SEMVER_RE = /^(?:desktop-)?v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;
const ASSET_VER_RE = /daggerfallworld[-_ ]v?(\d+\.\d+\.\d+(?:-(?!(?:win|windows|mac|macos|darwin|linux|x64|x86_64|arm64|amd64|ia32|universal)\b)[0-9A-Za-z.]+)*)(?=[-_.]|$)/i;
const BODY_COMMIT_RE = /commit\s+`?([0-9a-f]{7,40})`?/i;

function parseUrl(input) {
  if (typeof input !== 'string' || !input || input.length > MAX_URL_LENGTH) return null;
  try {
    return new URL(input);
  } catch {
    return null;
  }
}

/**
 * Parse a semantic version string (tolerating optional `v` or `desktop-v` prefixes).
 * Returns null if the string is not a valid semver.
 */
export function parseVersion(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  const m = SEMVER_RE.exec(trimmed);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return null;
  const prerelease = m[4] ? m[4].split('.').filter((part) => part.length > 0) : [];
  if (m[4] && prerelease.length !== m[4].split('.').length) return null;
  return {
    major,
    minor,
    patch,
    prerelease,
    build: m[5] || '',
    normalized: `${major}.${minor}.${patch}${prerelease.length ? `-${prerelease.join('.')}` : ''}`,
  };
}

/**
 * Compare two SemVer 2.0.0 strings (tolerating `v` / `desktop-v` prefixes).
 * Returns 1 if a > b, -1 if a < b, 0 if equal, or null if either input is invalid.
 */
export function compareVersions(a, b) {
  const va = typeof a === 'object' && a && 'major' in a ? a : parseVersion(a);
  const vb = typeof b === 'object' && b && 'major' in b ? b : parseVersion(b);
  if (!va || !vb) return null;

  for (const field of ['major', 'minor', 'patch']) {
    if (va[field] !== vb[field]) return va[field] > vb[field] ? 1 : -1;
  }

  const pa = va.prerelease;
  const pb = vb.prerelease;
  if (pa.length === 0 && pb.length === 0) return 0;
  if (pa.length === 0) return 1; // stable beats prerelease
  if (pb.length === 0) return -1;

  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= pa.length) return -1;
    if (i >= pb.length) return 1;
    const ia = pa[i];
    const ib = pb[i];
    if (ia === ib) continue;
    const numA = /^\d+$/.test(ia);
    const numB = /^\d+$/.test(ib);
    if (numA && numB) {
      const diff = Number(ia) - Number(ib);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (numA !== numB) {
      return numA ? -1 : 1; // numeric identifiers have lower precedence than non-numeric
    } else {
      return ia > ib ? 1 : -1;
    }
  }
  return 0;
}

/**
 * Verify that a release page or downloadable asset URL belongs strictly to this repository's
 * GitHub Releases or GitHub's release asset CDN (objects.githubusercontent.com).
 * Loopback URLs are accepted ONLY when `allowLoopback: true` (unpackaged dev/test runs).
 */
export function isTrustedReleaseAssetUrl(url, { allowLoopback = false } = {}) {
  const u = parseUrl(url);
  if (!u || u.username || u.password) return false;
  if (allowLoopback && (u.protocol === 'http:' || u.protocol === 'https:') && isLoopbackHost(u.hostname)) {
    return true;
  }
  if (u.protocol !== 'https:' || u.port) return false;
  const host = u.hostname.toLowerCase();
  if (host === 'github.com') {
    const prefix = `/${GITHUB_OWNER}/${GITHUB_REPO}/`.toLowerCase();
    const pathLower = u.pathname.toLowerCase();
    return pathLower === prefix.slice(0, -1) || pathLower.startsWith(prefix);
  }
  if (host === 'objects.githubusercontent.com') {
    return u.pathname.length > 1;
  }
  return false;
}

/**
 * Verify that an update check API endpoint points strictly at this repository's GitHub API,
 * or loopback when `allowLoopback: true` in dev/test runs.
 */
export function isTrustedApiUrl(url, { allowLoopback = false } = {}) {
  const u = parseUrl(url);
  if (!u || u.username || u.password) return false;
  if (allowLoopback && (u.protocol === 'http:' || u.protocol === 'https:') && isLoopbackHost(u.hostname)) {
    return true;
  }
  if (u.protocol !== 'https:' || u.port) return false;
  if (u.hostname.toLowerCase() !== 'api.github.com') return false;
  const prefix = `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/`.toLowerCase();
  return u.pathname.toLowerCase().startsWith(prefix);
}

/**
 * Parse a `SHA256SUMS.txt` file (standard `sha256sum` output: `<64-hex>  <filename>` or
 * `<64-hex> *<filename>`) into a plain `{ [filename]: sha256Hex }` lookup object.
 */
export function parseSha256Sums(text) {
  const result = {};
  if (typeof text !== 'string' || !text) return result;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line);
    if (!match) continue;
    const digest = match[1].toLowerCase();
    let filename = match[2].trim();
    if (filename.startsWith('./')) filename = filename.slice(2);
    if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('\0') || filename === '..' || filename === '.') {
      continue;
    }
    if (UNSAFE_KEYS.has(filename)) continue;
    result[filename] = digest;
  }
  return result;
}

/** Constant-time SHA-256 verification of raw bytes against an expected 64-char hex digest. */
export function verifySha256(bytes, expectedHex) {
  if (typeof expectedHex !== 'string' || !SHA256_RE.test(expectedHex.trim())) return false;
  if (!(bytes instanceof Uint8Array) && !Buffer.isBuffer(bytes)) return false;
  const actual = createHash('sha256').update(bytes).digest();
  const expected = Buffer.from(expectedHex.trim().toLowerCase(), 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function normalizeArch(arch) {
  const a = String(arch || '').toLowerCase();
  if (a === 'x64' || a === 'amd64' || a === 'x86_64') return 'x64';
  if (a === 'arm64' || a === 'aarch64') return 'arm64';
  if (a === 'ia32' || a === 'x86' || a === 'i386') return 'ia32';
  return a;
}

function detectAssetArch(lowerName) {
  if (/(?:^|[-_.])(arm64|aarch64)(?:[-_.]|$)/.test(lowerName)) return 'arm64';
  if (/(?:^|[-_.])(x64|amd64|x86_64)(?:[-_.]|$)/.test(lowerName)) return 'x64';
  if (/(?:^|[-_.])(ia32|x86|i386)(?:[-_.]|$)/.test(lowerName)) return 'ia32';
  if (/(?:^|[-_.])universal(?:[-_.]|$)/.test(lowerName)) return 'universal';
  return null;
}

function isMetadataAsset(lowerName) {
  return lowerName === 'sha256sums.txt'
    || lowerName.endsWith('.sha256')
    || lowerName.endsWith('.sha256sum')
    || lowerName.endsWith('.blockmap')
    || lowerName.endsWith('.sig')
    || lowerName.endsWith('.asc')
    || lowerName.endsWith('.yml')
    || lowerName.endsWith('.yaml')
    || lowerName.endsWith('.json')
    || lowerName.endsWith('.txt');
}

function scoreAssetForPlatform(asset, platform, arch) {
  if (!asset || typeof asset.name !== 'string' || !asset.name) return -1;
  const lower = asset.name.toLowerCase();
  if (isMetadataAsset(lower)) return -1;

  const targetArch = normalizeArch(arch);
  const assetArch = detectAssetArch(lower);
  if (assetArch && assetArch !== targetArch && assetArch !== 'universal') return -1;
  const archBonus = assetArch === targetArch ? 20 : assetArch === 'universal' ? 10 : 0;

  if (platform === 'win32') {
    const looksWin = lower.endsWith('.exe') || lower.endsWith('.msi')
      || (lower.endsWith('.zip') && /(?:^|[-_.])(win|windows)(?:[-_.]|$)/.test(lower));
    if (!looksWin) return -1;
    if (lower.endsWith('.exe') && lower.includes('setup')) return 100 + archBonus;
    if (lower.endsWith('.msi')) return 90 + archBonus;
    if (lower.endsWith('.exe') && lower.includes('portable')) return 80 + archBonus;
    if (lower.endsWith('.exe')) return 70 + archBonus;
    return 50 + archBonus;
  }

  if (platform === 'darwin') {
    const looksMac = lower.endsWith('.dmg')
      || (lower.endsWith('.zip') && /(?:^|[-_.])(mac|macos|darwin|osx)(?:[-_.]|$)/.test(lower));
    if (!looksMac) return -1;
    if (lower.endsWith('.dmg')) return 100 + archBonus;
    return 80 + archBonus;
  }

  if (platform === 'linux') {
    const looksLinux = lower.endsWith('.appimage')
      || lower.endsWith('.deb')
      || lower.endsWith('.rpm')
      || (lower.endsWith('.tar.gz') && /(?:^|[-_.])linux(?:[-_.]|$)/.test(lower));
    if (!looksLinux) return -1;
    if (lower.endsWith('.appimage')) return 100 + archBonus;
    if (lower.endsWith('.deb')) return 85 + archBonus;
    if (lower.endsWith('.tar.gz')) return 70 + archBonus;
    if (lower.endsWith('.rpm')) return 60 + archBonus;
    return 50 + archBonus;
  }

  return -1;
}

/**
 * Select the best downloadable installer/package asset for a given Node platform + architecture.
 * Returns the winning asset object, or null when no compatible asset exists.
 */
export function selectPlatformAsset(assets, platform = process.platform, arch = process.arch) {
  if (!Array.isArray(assets) || assets.length === 0) return null;
  let best = null;
  let bestScore = -1;
  for (const asset of assets) {
    const score = scoreAssetForPlatform(asset, platform, arch);
    if (score > bestScore) {
      bestScore = score;
      best = asset;
    }
  }
  return best;
}

/** Extract a semver version from a GitHub Release object (tag, name, or asset filenames). */
export function extractReleaseVersion(release) {
  if (!release || typeof release !== 'object') return null;
  const fromTag = parseVersion(release.tag_name);
  if (fromTag) return fromTag.normalized;
  if (Array.isArray(release.assets)) {
    for (const asset of release.assets) {
      if (typeof asset?.name !== 'string') continue;
      const m = ASSET_VER_RE.exec(asset.name);
      if (m) {
        const parsed = parseVersion(m[1]);
        if (parsed) return parsed.normalized;
      }
    }
  }
  if (typeof release.name === 'string') {
    const m = /v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(release.name);
    if (m) {
      const parsed = parseVersion(m[1]);
      if (parsed) return parsed.normalized;
    }
  }
  return null;
}

/** Extract a commit hash (7-40 hex chars) from release metadata or release notes. */
export function extractReleaseCommit(release) {
  if (!release || typeof release !== 'object') return null;
  if (typeof release.target_commitish === 'string' && COMMIT_RE.test(release.target_commitish.trim())) {
    return release.target_commitish.trim().toLowerCase();
  }
  if (typeof release.body === 'string') {
    const m = BODY_COMMIT_RE.exec(release.body);
    if (m) return m[1].toLowerCase();
  }
  return null;
}

function isSameCommit(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ca = a.trim().toLowerCase();
  const cb = b.trim().toLowerCase();
  if (!COMMIT_RE.test(ca) || !COMMIT_RE.test(cb)) return false;
  return ca.startsWith(cb) || cb.startsWith(ca);
}

function parseTimestamp(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function isDesktopRelease(release) {
  if (!release || typeof release !== 'object' || release.draft) return false;
  const tag = String(release.tag_name || '');
  return tag === LATEST_RELEASE_TAG || tag.startsWith('desktop-v');
}

function pickBestRelease(payload) {
  if (Array.isArray(payload)) {
    const desktop = payload.filter(isDesktopRelease);
    if (desktop.length === 0) return null;
    return desktop.sort((a, b) => {
      const va = extractReleaseVersion(a);
      const vb = extractReleaseVersion(b);
      if (va && vb) {
        const cmp = compareVersions(vb, va);
        if (cmp) return cmp;
      }
      const ta = parseTimestamp(a.published_at) ?? 0;
      const tb = parseTimestamp(b.published_at) ?? 0;
      if (tb !== ta) return tb - ta;
      // Prefer versioned desktop-v* release over rolling tag when version and timestamp tie.
      const aTag = String(a.tag_name || '') === LATEST_RELEASE_TAG ? 1 : 0;
      const bTag = String(b.tag_name || '') === LATEST_RELEASE_TAG ? 1 : 0;
      return aTag - bTag;
    })[0];
  }
  if (payload && typeof payload === 'object' && typeof payload.tag_name === 'string' && !payload.draft) {
    return payload;
  }
  return null;
}

async function readTextBounded(response, maxBytes) {
  const len = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(len) && len > maxBytes) throw new Error('Response too large.');
  const buf = Buffer.from(await response.arrayBuffer());
  if (buf.byteLength > maxBytes) throw new Error('Response too large.');
  return buf.toString('utf8');
}

function isOfflineError(err) {
  if (!err) return false;
  const name = String(err.name || '');
  const code = String(err.code || err.cause?.code || '');
  if (name === 'AbortError' || name === 'TimeoutError' || name === 'TypeError') return true;
  return /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|UND_ERR_)/i.test(code);
}

/**
 * Query GitHub Releases and compare against the running desktop app's version and build metadata.
 * Never throws: returns a structured status object suitable for the launcher UI.
 */
export async function checkForUpdates({
  currentVersion,
  currentCommit = null,
  currentPublishedAt = null,
  platform = process.platform,
  arch = process.arch,
  apiUrl = DEFAULT_RELEASES_API_URL,
  allowLoopback = false,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const checkedAt = new Date().toISOString();
  const parsedCurrent = parseVersion(currentVersion);
  const normalizedCurrent = parsedCurrent ? parsedCurrent.normalized : String(currentVersion || '0.0.0');

  if (!isTrustedApiUrl(apiUrl, { allowLoopback })) {
    return {
      ok: false,
      status: 'error',
      updateAvailable: false,
      currentVersion: normalizedCurrent,
      error: 'Update check blocked: untrusted release endpoint.',
      checkedAt,
    };
  }
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      status: 'error',
      updateAvailable: false,
      currentVersion: normalizedCurrent,
      error: 'Update check unavailable in this runtime.',
      checkedAt,
    };
  }

  let payload;
  try {
    const res = await fetchImpl(apiUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `DaggerfallWorldDesktop/${normalizedCurrent}`,
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.url && !isTrustedApiUrl(res.url, { allowLoopback })) {
      return {
        ok: false,
        status: 'error',
        updateAvailable: false,
        currentVersion: normalizedCurrent,
        error: 'Update check redirected to an untrusted host.',
        checkedAt,
      };
    }
    if (!res.ok) {
      const error = res.status === 403 || res.status === 429
        ? 'GitHub rate limit reached. Try again later.'
        : `Release server returned HTTP ${res.status}.`;
      return {
        ok: false,
        status: 'error',
        updateAvailable: false,
        currentVersion: normalizedCurrent,
        httpStatus: res.status,
        error,
        checkedAt,
      };
    }
    const text = await readTextBounded(res, MAX_API_BYTES);
    payload = JSON.parse(text);
  } catch (err) {
    const offline = isOfflineError(err);
    return {
      ok: false,
      status: offline ? 'offline' : 'error',
      updateAvailable: false,
      currentVersion: normalizedCurrent,
      error: offline
        ? 'Could not reach GitHub Releases. You appear to be offline.'
        : 'Could not read release information.',
      checkedAt,
    };
  }

  const release = pickBestRelease(payload);
  if (!release) {
    return {
      ok: true,
      status: 'up-to-date',
      updateAvailable: false,
      reason: 'no-release',
      currentVersion: normalizedCurrent,
      latestVersion: normalizedCurrent,
      tag: null,
      releaseName: null,
      publishedAt: null,
      commit: null,
      releaseUrl: RELEASES_PAGE_URL,
      checksumsUrl: null,
      asset: null,
      checkedAt,
    };
  }

  const latestVersion = extractReleaseVersion(release);
  const releaseCommit = extractReleaseCommit(release);
  const publishedAt = typeof release.published_at === 'string' ? release.published_at : null;
  const releaseUrl = isTrustedReleaseAssetUrl(release.html_url, { allowLoopback })
    ? release.html_url
    : RELEASES_PAGE_URL;

  const assets = Array.isArray(release.assets) ? release.assets : [];
  const rawAsset = selectPlatformAsset(assets, platform, arch);
  const trustedAsset = rawAsset && isTrustedReleaseAssetUrl(rawAsset.browser_download_url, { allowLoopback })
    ? rawAsset
    : null;

  const checksumsAsset = assets.find((a) => typeof a?.name === 'string' && a.name.toLowerCase() === 'sha256sums.txt');
  const checksumsUrl = checksumsAsset && isTrustedReleaseAssetUrl(checksumsAsset.browser_download_url, { allowLoopback })
    ? checksumsAsset.browser_download_url
    : null;

  let sha256 = null;
  if (trustedAsset && checksumsUrl) {
    try {
      const sumRes = await fetchImpl(checksumsUrl, {
        method: 'GET',
        headers: { 'User-Agent': `DaggerfallWorldDesktop/${normalizedCurrent}` },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (sumRes.ok && (!sumRes.url || isTrustedReleaseAssetUrl(sumRes.url, { allowLoopback }))) {
        const sumText = await readTextBounded(sumRes, MAX_CHECKSUMS_BYTES);
        const sums = parseSha256Sums(sumText);
        sha256 = sums[trustedAsset.name] ?? null;
      }
    } catch {
      // Checksums fetch is best-effort; release check still succeeds without it.
    }
  }

  let updateAvailable = false;
  let reason = 'up-to-date';
  const verCmp = latestVersion && parsedCurrent ? compareVersions(latestVersion, parsedCurrent) : null;
  if (verCmp !== null && verCmp > 0) {
    updateAvailable = true;
    reason = 'newer-version';
  } else if (verCmp === null || verCmp === 0) {
    const curMs = parseTimestamp(currentPublishedAt);
    const relMs = parseTimestamp(publishedAt);
    const commitDiffers = Boolean(currentCommit && releaseCommit && !isSameCommit(currentCommit, releaseCommit));
    if (commitDiffers && (curMs === null || relMs === null || relMs >= curMs)) {
      updateAvailable = true;
      reason = 'newer-build';
    } else if (curMs !== null && relMs !== null && relMs > curMs) {
      updateAvailable = true;
      reason = 'newer-build';
    }
  }

  return {
    ok: true,
    status: updateAvailable ? 'update-available' : 'up-to-date',
    updateAvailable,
    reason,
    currentVersion: normalizedCurrent,
    latestVersion: latestVersion || normalizedCurrent,
    tag: String(release.tag_name || ''),
    releaseName: typeof release.name === 'string' && release.name.trim() ? release.name.trim() : String(release.tag_name || ''),
    publishedAt,
    commit: releaseCommit,
    releaseUrl,
    checksumsUrl,
    asset: trustedAsset
      ? {
          name: trustedAsset.name,
          url: trustedAsset.browser_download_url,
          size: Number.isSafeInteger(trustedAsset.size) && trustedAsset.size >= 0 ? trustedAsset.size : null,
          sha256,
        }
      : null,
    checkedAt,
  };
}
