import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fileProblems, mapDateLabel, parseManifest } from './manifest-check.ts';

const MANIFEST = JSON.stringify({
  schemaVersion: 1,
  osmDate: '2026-11-24T21:21:23Z',
  builtAt: '2026-11-26T15:00:00+09:00',
  files: {
    routingTiles: { path: 'valhalla_tiles.tar', bytes: 500, sha256: 'a' },
    mapTiles: { path: 'map/kansai.pmtiles', bytes: 200, sha256: 'b' },
  },
});

test('manifest.json を読む', () => {
  const manifest = parseManifest(MANIFEST);

  assert.equal(manifest?.osmDate, '2026-11-24T21:21:23Z');
});

for (const [label, text] of [
  ['JSON として壊れている', '{'],
  ['files が無い', '{"osmDate": "x"}'],
  ['ファイルの path が文字列でない', '{"osmDate": "x", "files": {"a": {"path": 1}}}'],
] as const) {
  test(`manifest.json の形が違えば null（${label}）`, () => {
    const manifest = parseManifest(text);

    assert.equal(manifest, null);
  });
}

test('ファイルがそろっていれば、問題は無い', () => {
  const manifest = parseManifest(MANIFEST)!;
  const fileBytes = (path: string) => (path === 'valhalla_tiles.tar' ? 500 : 200);

  const problems = fileProblems(manifest, fileBytes);

  assert.deepEqual(problems, []);
});

test('ファイルが無い・大きさが違うものを挙げる', () => {
  const manifest = parseManifest(MANIFEST)!;
  const fileBytes = (path: string) => (path === 'valhalla_tiles.tar' ? null : 199);

  const problems = fileProblems(manifest, fileBytes);

  assert.deepEqual(problems, [
    'valhalla_tiles.tar が無い',
    'map/kansai.pmtiles の大きさが違う（写す途中で止まった？）',
  ]);
});

test('地図の日付は日本の日付で、何日前かを付ける', () => {
  // UTC の 11/24 21:21 は、日本の 11/25 6:21
  const now = new Date('2026-11-26T12:00:00+09:00');

  const label = mapDateLabel('2026-11-24T21:21:23Z', now);

  assert.equal(label, '地図 2026/11/25（1日前）');
});

test('地図の日付が今日なら「今日」', () => {
  const now = new Date('2026-11-25T07:00:00+09:00');

  const label = mapDateLabel('2026-11-24T21:21:23Z', now);

  assert.equal(label, '地図 2026/11/25（今日）');
});

test('地図の日付が読めなければ、分からないと出す', () => {
  const label = mapDateLabel('?', new Date());

  assert.equal(label, '地図の日付が分からない');
});
