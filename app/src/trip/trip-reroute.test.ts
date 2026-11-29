import assert from 'node:assert/strict';
import { test } from 'node:test';

import { initialState } from '../navigation/navigator.ts';
import { EMPTY_REROUTE_HISTORY } from '../navigation/reroute-policy.ts';
import { straightTestRoute, TEST_ROUTE } from '../navigation/test-route.ts';
import { COMMON_CLIPS } from '../navigation/types.ts';
import {
  rerouteDiscardReason,
  rerouteResultApplies,
  tripAfterReroute,
  tripAfterRerouteFailure,
} from './trip-reroute.ts';
import type { Trip } from './trip-runner.ts';

function testTrip(): Trip {
  return {
    destination: { longitude: 135.9, latitude: 35.0 },
    destinationName: '目的地',
    route: TEST_ROUTE,
    totalSeconds: 600,
    state: initialState(TEST_ROUTE),
    reroute: EMPTY_REROUTE_HISTORY,
    rerouteCount: 2,
    arrived: false,
    arrivedAtMilliseconds: null,
    lastRerouteFailed: true,
    logFileName: '2026-11-28-090000.jsonl',
    voiceMuted: false,
  };
}

const NEW_ROUTE = straightTestRoute(800, 200);
const PLANNED = { route: NEW_ROUTE, totalSeconds: 120 };

test('計算し直せたら、新しいルートに替え、回数を数え、「案内を始めます」は鳴らさない', () => {
  const trip = testTrip();
  const rerouted = tripAfterReroute(trip, PLANNED, 1_000);
  assert.equal(rerouted.route, NEW_ROUTE);
  assert.equal(rerouted.totalSeconds, 120);
  assert.deepEqual(rerouted.destination, trip.destination);
  assert.equal(rerouted.destinationName, trip.destinationName);
  assert.equal(rerouted.logFileName, trip.logFileName);
  assert.equal(rerouted.rerouteCount, 3);
  assert.equal(rerouted.lastRerouteFailed, false);
  assert.deepEqual(rerouted.reroute, { lastAttemptMilliseconds: 1_000, lastAttemptFailed: false });
  assert.equal(rerouted.state.routeComputedAt, NEW_ROUTE.source.computedAt);
  assert.deepEqual(rerouted.state.playedClipIds, [COMMON_CLIPS.start]);
});

test('計算し直せなかったら、失敗を覚える（ルートと回数はそのまま）', () => {
  const trip = { ...testTrip(), lastRerouteFailed: false };
  const failed = tripAfterRerouteFailure(trip, 2_000);
  assert.equal(failed.route, TEST_ROUTE);
  assert.equal(failed.rerouteCount, 2);
  assert.equal(failed.lastRerouteFailed, true);
  assert.deepEqual(failed.reroute, { lastAttemptMilliseconds: 2_000, lastAttemptFailed: true });
});

test('計算し直す間に「停止」が押されたら、答えを当てはめない（Issue #18）', () => {
  assert.equal(rerouteResultApplies(5, 6, null), false);
  assert.equal(rerouteDiscardReason(null), 'stopped');
});

test('計算し直す間に別の走行が始まっていたら、前の走行の答えで上書きしない', () => {
  assert.equal(rerouteResultApplies(5, 7, testTrip()), false);
  assert.equal(rerouteDiscardReason(testTrip()), 'replaced');
});

test('計算し直す間に「声」のボタンを押しただけ（走行のオブジェクトが作り直された）なら、答えを当てはめる', () => {
  const trip = testTrip();
  const muted = { ...trip, voiceMuted: true };
  assert.notEqual(muted, trip);
  assert.equal(rerouteResultApplies(5, 5, muted), true);
  assert.equal(tripAfterReroute(muted, PLANNED, 1_000).voiceMuted, true);
});
