'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { compareVersions, newerRelease, safeReleaseUrl, checkDue, RELEASES_PAGE, DAY_MS } = require('../src/updates');
const { normalize } = require('../src/settings');

const rel = (tag, extra = {}) => ({ tag_name: tag, html_url: `${RELEASES_PAGE}/tag/${tag}`, name: tag, draft: false, prerelease: false, ...extra });

test('versions compare in semver order', () => {
  assert.equal(compareVersions('0.1.0', '0.2.0'), -1);
  assert.equal(compareVersions('v0.10.0', '0.9.9'), 1);
  assert.equal(compareVersions('1.0.0', 'v1.0.0'), 0);
  assert.equal(compareVersions('1.0.0-beta.2', '1.0.0'), -1);
  assert.equal(compareVersions('1.0.0-beta.10', '1.0.0-beta.2'), 1);
  assert.equal(compareVersions('1.0.0-alpha', '1.0.0-alpha.1'), -1);
  assert.throws(() => compareVersions('latest', '1.0.0'));
});

test('offers the newest newer release, skipping drafts and junk', () => {
  const list = [rel('v0.1.0', { prerelease: true }), rel('v0.3.0', { draft: true }), rel('v0.2.1', { prerelease: true }), rel('v0.2.0'), rel('nightly')];
  const up = newerRelease(list, '0.1.0');
  assert.equal(up.version, '0.2.1');
  assert.equal(up.url, `${RELEASES_PAGE}/tag/v0.2.1`);
  assert.equal(newerRelease(list, '0.2.1'), null);
  assert.equal(newerRelease([], '0.1.0'), null);
  assert.equal(newerRelease({ message: 'API rate limit exceeded' }, '0.1.0'), null);
});

test('from 1.0 on, pre-releases are not offered', () => {
  const list = [rel('v1.1.0-beta.1', { prerelease: true }), rel('v1.0.1')];
  assert.equal(newerRelease(list, '1.0.0').version, '1.0.1');
  assert.equal(newerRelease(list, '1.0.1'), null);
  assert.equal(newerRelease(list, '1.1.0-beta.0').version, '1.1.0-beta.1'); // already on a beta
});

test('only this project\'s release pages are opened', () => {
  assert.equal(safeReleaseUrl(`${RELEASES_PAGE}/tag/v0.2.0`), `${RELEASES_PAGE}/tag/v0.2.0`);
  assert.equal(safeReleaseUrl('https://evil.example/BreakBuddy.dmg'), RELEASES_PAGE);
  assert.equal(safeReleaseUrl(undefined), RELEASES_PAGE);
});

test('automatic checks run once a day, only when switched on', () => {
  assert.equal(checkDue(true, 0, DAY_MS), true);
  assert.equal(checkDue(true, 1000, DAY_MS), false);
  assert.equal(checkDue(false, 0, DAY_MS * 5), false);
  assert.equal(normalize({}).updates.autoCheck, true);
  assert.equal(normalize({ updates: { autoCheck: false } }).updates.autoCheck, false);
  assert.equal(normalize({ updates: { autoCheck: 'yes' } }).updates.autoCheck, true);
});
