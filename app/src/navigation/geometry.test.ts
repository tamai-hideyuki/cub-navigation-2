import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  cumulativeDistances,
  distanceMeters,
  METERS_PER_DEGREE_LATITUDE,
  metersPerDegreeLongitude,
  nearestPointOnSegment,
  pointAlongRoute,
} from './geometry.ts';

const METERS_PER_DEGREE_LONGITUDE_AT_35 = metersPerDegreeLongitude(35);

function close(actual: number, expected: number, tolerance: number): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${actual} は ${expected} ±${tolerance} の外`,
  );
}

const SEGMENT_START: [number, number] = [139, 35];
const SEGMENT_END: [number, number] = [139 + 100 / METERS_PER_DEGREE_LONGITUDE_AT_35, 35];

/** 東へ 100m → 北へ 200m の折れ線 */
const BENT_LINE: [number, number][] = [
  [139, 35],
  [139 + 100 / METERS_PER_DEGREE_LONGITUDE_AT_35, 35],
  [139 + 100 / METERS_PER_DEGREE_LONGITUDE_AT_35, 35 + 200 / METERS_PER_DEGREE_LATITUDE],
];

test('distanceMeters: 東へ 1000m', () => {
  const east: [number, number] = [139 + 1000 / METERS_PER_DEGREE_LONGITUDE_AT_35, 35];

  const meters = distanceMeters([139, 35], east);

  close(meters, 1000, 0.01);
});

test('distanceMeters: 北へ 1000m', () => {
  const north: [number, number] = [139, 35 + 1000 / METERS_PER_DEGREE_LATITUDE];

  const meters = distanceMeters([139, 35], north);

  close(meters, 1000, 0.01);
});

test('distanceMeters: 同じ点は 0m', () => {
  const meters = distanceMeters([139, 35], [139, 35]);

  assert.equal(meters, 0);
});

test('nearestPointOnSegment: 線分の横の点は、線分までの垂線の足が一番近い', () => {
  const beside: [number, number] = [
    139 + 50 / METERS_PER_DEGREE_LONGITUDE_AT_35,
    35 + 20 / METERS_PER_DEGREE_LATITUDE,
  ];

  const nearest = nearestPointOnSegment(beside, SEGMENT_START, SEGMENT_END);

  close(nearest.distanceMeters, 20, 0.01);
  close(nearest.fraction, 0.5, 0.0001);
});

test('nearestPointOnSegment: 線分の端の外の点は、端が一番近い', () => {
  const beyondEnd: [number, number] = [139 + 130 / METERS_PER_DEGREE_LONGITUDE_AT_35, 35];

  const nearest = nearestPointOnSegment(beyondEnd, SEGMENT_START, SEGMENT_END);

  assert.equal(nearest.fraction, 1);
  close(nearest.distanceMeters, 30, 0.01);
});

test('nearestPointOnSegment: 長さ 0 の線分は、その点までの距離', () => {
  const north: [number, number] = [139, 35 + 10 / METERS_PER_DEGREE_LATITUDE];

  const nearest = nearestPointOnSegment(north, SEGMENT_START, SEGMENT_START);

  assert.equal(nearest.fraction, 0);
  close(nearest.distanceMeters, 10, 0.01);
});

test('cumulativeDistances: 点ごとに、始まりからの道なりの距離', () => {
  const cumulative = cumulativeDistances(BENT_LINE);

  close(cumulative[1], 100, 0.01);
  close(cumulative[2], 300, 0.01);
});

test('pointAlongRoute: 道なりの距離から点に戻す（cumulativeDistances の逆）', () => {
  const cumulative = cumulativeDistances(BENT_LINE);

  const middle = pointAlongRoute(BENT_LINE, cumulative, 200);

  close(distanceMeters(middle, BENT_LINE[1]), 100, 0.01);
});

test('pointAlongRoute: 0m は始まりの点', () => {
  const cumulative = cumulativeDistances(BENT_LINE);

  const start = pointAlongRoute(BENT_LINE, cumulative, 0);

  assert.deepEqual(start, BENT_LINE[0]);
});

test('pointAlongRoute: 全体の長さは終わりの点', () => {
  const cumulative = cumulativeDistances(BENT_LINE);

  const end = pointAlongRoute(BENT_LINE, cumulative, 300);

  close(distanceMeters(end, BENT_LINE[2]), 0, 0.01);
});
