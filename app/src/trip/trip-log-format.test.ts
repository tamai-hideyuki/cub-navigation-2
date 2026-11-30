import assert from 'node:assert/strict';
import { test } from 'node:test';

import { initialState, step } from '../navigation/navigator.ts';
import { offsetFromOrigin, readingAt, TEST_ROUTE } from '../navigation/test-route.ts';
import {
  navigationRecord,
  routeRecord,
  routeStartOffsetMeters,
  tripLogFileName,
} from './trip-log-format.ts';

test('記録のファイル名は、日本の時刻の出発の日時', () => {
  const departedAt = new Date('2026-11-27T04:03:01.500Z');

  const fileName = tripLogFileName(departedAt);

  assert.equal(fileName, '2026-11-27-130301.jsonl');
});

test('記録のファイル名は、日本の時刻で日付が変わる', () => {
  // UTC の 11/27 15:30 は、日本の 11/28 0:30
  const departedAt = new Date('2026-11-27T15:30:00Z');

  const fileName = tripLogFileName(departedAt);

  assert.equal(fileName, '2026-11-28-003000.jsonl');
});

test('ルートの始まりが、頼んだ出発点から何 m 離れているか', () => {
  const [longitude, latitude] = offsetFromOrigin(0, 40);

  const offset = routeStartOffsetMeters({ longitude, latitude }, TEST_ROUTE)!;

  assert.ok(Math.abs(offset - 40) < 0.5, String(offset));
});

test('ルートに点が無ければ、離れた距離は null', () => {
  const [longitude, latitude] = offsetFromOrigin(0, 40);
  const emptyRoute = { ...TEST_ROUTE, geometry: [] };

  const offset = routeStartOffsetMeters({ longitude, latitude }, emptyRoute);

  assert.equal(offset, null);
});

test('ルートの記録には、曲がる所がすべて入る', () => {
  const record = routeRecord(TEST_ROUTE);

  assert.equal(record.maneuvers.length, TEST_ROUTE.maneuvers.length);
  assert.equal(record.points, TEST_ROUTE.geometry.length);
  assert.deepEqual(Object.keys(record.maneuvers[0]), [
    'id',
    'distanceAlongMeters',
    'direction',
    'roadName',
  ]);
});

test('位置ごとの記録に、ナビの判断と、位置を使ったかが入る', () => {
  const before = initialState(TEST_ROUTE);
  const output = step(TEST_ROUTE, before, readingAt(0, 0, 1));

  const record = navigationRecord(before, output);

  assert.equal(record.used, true);
  assert.equal(record.progress.acquired, true);
  assert.equal(record.offRoute.status, 'on');
  assert.equal(typeof record.distanceToRouteMeters, 'number');
});

test('精度の悪い位置は使わなかったと記録する', () => {
  const before = step(TEST_ROUTE, initialState(TEST_ROUTE), readingAt(0, 0, 1)).state;
  const blurred = { ...readingAt(10, 0, 2), accuracyMeters: 200 };
  const output = step(TEST_ROUTE, before, blurred);

  const record = navigationRecord(before, output);

  assert.equal(record.used, false);
});
