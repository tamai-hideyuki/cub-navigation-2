import assert from 'node:assert/strict';
import { test } from 'node:test';

import { initialState } from './navigator.ts';
import { formatDistance, formatDuration, progressView, splitRoute } from './progress-view.ts';
import {
  DEFAULT_REROUTE_CONFIGURATION,
  EMPTY_REROUTE_HISTORY,
  shouldReroute,
} from './reroute-policy.ts';
import { straightTestRoute } from './test-route.ts';
import type { NavigationState } from './types.ts';

const ROUTE = straightTestRoute(1000, 400); // まっすぐ 1000m、400m ごとに曲がる所

function stateAt(meters: number, offRouteStatus: 'on' | 'suspect' | 'off' = 'on'): NavigationState {
  const state = initialState(ROUTE);
  return {
    ...state,
    progress: { ...state.progress, acquired: true, distanceAlongMeters: meters },
    offRoute: { ...state.offRoute, status: offRouteStatus },
  };
}

test('ルートを進んだ所で2つに分ける。分けた点は両方に入る', () => {
  const { passed, ahead } = splitRoute(ROUTE, 250);

  assert.deepEqual(passed.at(-1), ahead[0]);
  assert.deepEqual(passed[0], ROUTE.geometry[0]);
  assert.deepEqual(ahead.at(-1), ROUTE.geometry.at(-1));
});

test('残りの距離・時間・次の曲がる所・進み具合を出す', () => {
  const state = stateAt(250);

  const view = progressView(ROUTE, state, 600);

  assert.ok(Math.abs(view.fraction - 0.25) < 1e-9);
  assert.ok(Math.abs(view.remainingMeters - 750) < 1);
  assert.ok(Math.abs(view.remainingSeconds - 450) < 1);
  assert.ok(view.nextManeuver !== null);
  assert.ok(Math.abs((view.nextManeuver?.distanceMeters ?? 0) - 150) < 1);
  assert.equal(view.maneuverFractions.length, ROUTE.maneuvers.length);
});

test('外れかけ（suspect）ではリルートしない', () => {
  const state = stateAt(250, 'suspect');

  const reroute = shouldReroute(state, EMPTY_REROUTE_HISTORY, 0, false);

  assert.equal(reroute, false);
});

test('外れが確かになったらリルートする', () => {
  const state = stateAt(250, 'off');

  const reroute = shouldReroute(state, EMPTY_REROUTE_HISTORY, 0, false);

  assert.equal(reroute, true);
});

test('着いた後はリルートしない', () => {
  const state = stateAt(250, 'off');

  const reroute = shouldReroute(state, EMPTY_REROUTE_HISTORY, 0, true);

  assert.equal(reroute, false);
});

test('前の計算から間が空くまではリルートしない', () => {
  const state = stateAt(250, 'off');
  const justTried = { lastAttemptMilliseconds: 100_000, lastAttemptFailed: false };

  const reroute = shouldReroute(state, justTried, 110_000, false);

  assert.equal(reroute, false);
});

test('前の計算から間が空いたらリルートする', () => {
  const state = stateAt(250, 'off');
  const justTried = { lastAttemptMilliseconds: 100_000, lastAttemptFailed: false };
  const later = 100_000 + DEFAULT_REROUTE_CONFIGURATION.minimumIntervalMilliseconds;

  const reroute = shouldReroute(state, justTried, later, false);

  assert.equal(reroute, true);
});

test('前の計算が失敗していたら、ふだんより長く待つ', () => {
  const state = stateAt(250, 'off');
  const failed = { lastAttemptMilliseconds: 100_000, lastAttemptFailed: true };

  const reroute = shouldReroute(state, failed, 140_000, false);

  assert.equal(reroute, false);
});

for (const [meters, expected] of [
  [347, '350m'],
  [12_345, '12.3km'],
] as const) {
  test(`距離の書き方: ${meters}m は ${expected}`, () => {
    const text = formatDistance(meters);

    assert.equal(text, expected);
  });
}

for (const [minutes, expected] of [
  [25, '25分'],
  [135, '2時間15分'],
] as const) {
  test(`時間の書き方: ${minutes}分は ${expected}`, () => {
    const text = formatDuration(minutes * 60);

    assert.equal(text, expected);
  });
}
