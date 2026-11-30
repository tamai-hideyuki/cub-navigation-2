import assert from 'node:assert/strict';
import { test } from 'node:test';

import { initialState } from '../navigation/navigator.ts';
import { EMPTY_REROUTE_HISTORY } from '../navigation/reroute-policy.ts';
import { straightTestRoute, TEST_ROUTE } from '../navigation/test-route.ts';
import { COMMON_CLIPS } from '../navigation/types.ts';
import {
  REROUTED_CLIP_ID,
  rerouteClipIds,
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
  assert.equal(rerouted.state.progress.acquired, true, '走っている途中なので、乗るのを待たない');
});

/** 最初の曲がる所までの距離だけを変えたルート */
function routeWithFirstTurnAt(meters: number) {
  const [first, ...rest] = NEW_ROUTE.maneuvers;
  return { ...NEW_ROUTE, maneuvers: [{ ...first, distanceAlongMeters: meters }, ...rest] };
}

for (const [meters, expected] of [
  [200, [REROUTED_CLIP_ID]],
  [101, [REROUTED_CLIP_ID]],
  [100, []],
  [15, []],
] as const) {
  test(`計算し直したルートの最初の曲がる所が ${meters}m 先なら「ルートを計算し直しました」を${expected.length ? '鳴らす' : '鳴らさない（曲がる案内を遅らせない）'}`, () => {
    const route = routeWithFirstTurnAt(meters);

    const clipIds = rerouteClipIds(route);

    assert.deepEqual(clipIds, expected);
  });
}

test('計算し直せなかったら、失敗を覚える（ルートと回数はそのまま）', () => {
  const trip = { ...testTrip(), lastRerouteFailed: false };

  const failed = tripAfterRerouteFailure(trip, 2_000);

  assert.equal(failed.route, TEST_ROUTE);
  assert.equal(failed.rerouteCount, 2);
  assert.equal(failed.lastRerouteFailed, true);
  assert.deepEqual(failed.reroute, { lastAttemptMilliseconds: 2_000, lastAttemptFailed: true });
});

test('計算し直す間に「停止」が押されたら、答えを当てはめない（Issue #18）', () => {
  const currentTrip = null;

  const applies = rerouteResultApplies(5, 6, currentTrip);

  assert.equal(applies, false);
});

test('「停止」で当てはめなかったときの理由は stopped', () => {
  const reason = rerouteDiscardReason(null);

  assert.equal(reason, 'stopped');
});

test('計算し直す間に別の走行が始まっていたら、前の走行の答えで上書きしない', () => {
  const currentTrip = testTrip();

  const applies = rerouteResultApplies(5, 7, currentTrip);

  assert.equal(applies, false);
});

test('別の走行が始まって当てはめなかったときの理由は replaced', () => {
  const reason = rerouteDiscardReason(testTrip());

  assert.equal(reason, 'replaced');
});

test('計算し直す間に「声」のボタンを押しただけ（走行のオブジェクトが作り直された）なら、答えを当てはめる', () => {
  const muted = { ...testTrip(), voiceMuted: true };

  const applies = rerouteResultApplies(5, 5, muted);

  assert.equal(applies, true);
});

test('「声」を消していた走行に答えを当てはめても、声は消えたまま', () => {
  const muted = { ...testTrip(), voiceMuted: true };

  const rerouted = tripAfterReroute(muted, PLANNED, 1_000);

  assert.equal(rerouted.voiceMuted, true);
});
