'use strict';

/*
 * Update check: pure rules, no network. main.js fetches the release list and passes it in.
 * BreakBuddy only tells the user about a newer release and opens its page; it never downloads or
 * installs anything by itself (macOS can't self-update unsigned apps, and this keeps it simple).
 */

const REPO = 'gamedevkaushik/BreakBuddy';
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases?per_page=20`;
const RELEASES_PAGE = `https://github.com/${REPO}/releases`;
const DAY_MS = 24 * 60 * 60 * 1000;

/** "v1.2.3-beta.1" -> { nums: [1, 2, 3], pre: ['beta', 1] }; null if it isn't a version. */
function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v).trim());
  if (!m) return null;
  return {
    nums: [Number(m[1]), Number(m[2]), Number(m[3])],
    pre: m[4] ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)) : null,
  };
}

/** Semver order: -1, 0 or 1. A pre-release comes before its release (1.0.0-beta < 1.0.0). */
function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`not a version: ${!x ? a : b}`);
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] < y.nums[i] ? -1 : 1;
  if (!x.pre || !y.pre) return x.pre === y.pre ? 0 : x.pre ? -1 : 1;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    if (typeof p !== typeof q) return typeof p === 'number' ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/**
 * The newest published release that is newer than `current`, or null.
 * GitHub pre-releases count while the app itself is 0.x or a pre-release (every release is one then);
 * from 1.0 on, only full releases are offered. Drafts and odd tags are ignored.
 */
function newerRelease(releases, current) {
  if (!Array.isArray(releases)) return null;
  const cur = parseVersion(current);
  if (!cur) return null;
  const takePre = cur.nums[0] === 0 || Boolean(cur.pre);
  let best = null;
  for (const r of releases) {
    if (!r || r.draft || (r.prerelease && !takePre)) continue;
    if (!parseVersion(r.tag_name)) continue;
    const version = String(r.tag_name).replace(/^v/, '');
    if (compareVersions(version, current) <= 0) continue;
    if (!best || compareVersions(version, best.version) > 0) {
      best = { version, url: safeReleaseUrl(r.html_url), name: r.name || `v${version}` };
    }
  }
  return best;
}

/** Only ever open this project's own release pages. */
function safeReleaseUrl(url) {
  return typeof url === 'string' && url.startsWith(`${RELEASES_PAGE}/`) ? url : RELEASES_PAGE;
}

/** Whether a daily automatic check is due. */
function checkDue(autoCheck, lastAttempt, now) {
  return Boolean(autoCheck) && now - lastAttempt >= DAY_MS;
}

module.exports = { REPO, RELEASES_API, RELEASES_PAGE, DAY_MS, parseVersion, compareVersions, newerRelease, safeReleaseUrl, checkDue };
