// node --test で動かす（Node 23.6 以降は .ts をそのまま読める）
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  arrivalClipId,
  findNearestOnRoute,
  hasArrived,
  initialState,
  stateAfterReroute,
  step,
  updateAnnouncements,
  updateOffRoute,
  updateProgress,
} from './navigator.ts';
import {
  offsetFromOrigin,
  pathAlongTestRoute,
  readingAt,
  straightTestRoute,
  TEST_ROUTE,
} from './test-route.ts';
import {
  DEFAULT_CONFIGURATION,
  type NavigationState,
  type OffRouteState,
  type Route,
} from './types.ts';

const route = TEST_ROUTE;
const ordinarySearch = { isOffRoute: false, afterLongGap: false };

/** 点の列を順に流し、鳴ったクリップを全部集める */
function drive(
  points: [number, number][],
  routeToDrive: Route = route,
  state: NavigationState = initialState(routeToDrive),
) {
  const played: string[] = [];
  points.forEach(([east, north], second) => {
    const output = step(routeToDrive, state, readingAt(east, north, second));
    state = output.state;
    played.push(...output.clipIds);
  });
  return { played: played, state: state };
}

const countOf = (played: string[], clipId: string) =>
  played.filter((each) => each === clipId).length;

test('ルートどおりに走ると、開始・far・near・到着の順に1回ずつ鳴る', () => {
  const points = pathAlongTestRoute(10);

  const { played } = drive(points);

  assert.deepEqual(played, ['common-start', 'turn-000-far', 'turn-000-near', 'common-arrive']);
});

test('位置が飛んで far の範囲を飛ばしたら near だけ鳴る', () => {
  const points: [number, number][] = [
    [0, 0],
    [100, 0],
    [500, 0],
    [960, 0],
    [1000, 50],
  ];

  const { played } = drive(points);

  assert.deepEqual(played, ['common-start', 'turn-000-near']);
});

test('3回続けて離れたら外れの警告、2回続けて戻ったら戻った知らせ', () => {
  const points: [number, number][] = [
    [0, 0],
    [100, 0],
    [200, 200],
    [200, 200],
    [200, 200],
    [300, 0],
    [310, 0],
  ];

  const { played } = drive(points);

  assert.deepEqual(played, ['common-start', 'common-offroute', 'common-onroute']);
});

test('1〜2回だけ離れても警告しない（トンネルの出口のずれ）', () => {
  const points: [number, number][] = [
    [0, 0],
    [100, 0],
    [200, 200],
    [200, 200],
    [300, 0],
    [400, 0],
  ];

  const { played } = drive(points);

  assert.deepEqual(played, ['common-start']);
});

test('外れたままなら1分ごとに警告を繰り返す', () => {
  const points: [number, number][] = [
    [0, 0],
    [100, 0],
    ...Array.from({ length: 70 }, (): [number, number] => [200, 300]),
  ];

  const { played } = drive(points);

  assert.deepEqual(played, ['common-start', 'common-offroute', 'common-offroute']);
});

test('精度の悪い位置は使わない', () => {
  const state = step(route, initialState(route), readingAt(0, 0, 0)).state;
  const blurred = { ...readingAt(800, 0, 1), accuracyMeters: 200 };

  const output = step(route, state, blurred);

  assert.equal(output.state.progress.distanceAlongMeters, state.progress.distanceAlongMeters);
  assert.deepEqual(output.clipIds, []);
});

test('進みは戻らない（ルートを少し戻っても減らない）', () => {
  const points: [number, number][] = [
    [0, 0],
    [500, 0],
    [400, 0],
  ];

  const { state } = drive(points);

  assert.ok(state.progress.distanceAlongMeters >= 499);
});

test('途中で再起動しても、保存した状態から続き、過ぎた案内は鳴らさない', () => {
  const saved = drive([
    [0, 0],
    [600, 0],
  ]).state;
  const afterRestart: [number, number][] = [
    [650, 0],
    [700, 0],
    [760, 0],
    [960, 0],
  ];

  const { played } = drive(afterRestart, route, saved);

  assert.deepEqual(played, ['turn-000-far', 'turn-000-near']);
});

test('状態なしでルートの途中から始めたら、その場で合わせて開始を鳴らす', () => {
  const points: [number, number][] = [
    [1000, 500],
    [1000, 600],
  ];

  const { played } = drive(points);

  assert.deepEqual(played, ['common-start']);
});

// ---- 部品ごとのテスト ----

test('findNearestOnRoute: 探す範囲の外（limitMeters より先）は見ない', () => {
  const pointNearCorner = offsetFromOrigin(1000, 500);

  const nearest = findNearestOnRoute(route, pointNearCorner, 0, 300);

  assert.ok(nearest !== null);
  assert.ok(nearest.distanceAlongMeters <= 400);
});

test('findNearestOnRoute: 範囲を限らなければ、ルート全体で一番近い所', () => {
  const pointNearCorner = offsetFromOrigin(1000, 500);

  const nearest = findNearestOnRoute(route, pointNearCorner, 0, Infinity);

  assert.ok(nearest !== null && nearest.distanceMeters < 1);
});

test('updateProgress: ルートから離れている間は進めない', () => {
  const acquired = { segmentIndex: 2, distanceAlongMeters: 250, acquired: true };
  const away = offsetFromOrigin(500, 200);

  const result = updateProgress(route, acquired, away, ordinarySearch, DEFAULT_CONFIGURATION);

  assert.deepEqual(result.progress, acquired);
  assert.ok(result.distanceToRouteMeters !== null && result.distanceToRouteMeters > 190);
});

test('updateProgress: ルートから 50m より離れていたら、最初の位置合わせをしない', () => {
  const notAcquired = initialState(route).progress;
  const away = offsetFromOrigin(500, 80);

  const result = updateProgress(route, notAcquired, away, ordinarySearch, DEFAULT_CONFIGURATION);

  assert.equal(result.progress.acquired, false);
});

test('updateProgress: ルートから 50m 以内なら、最初の位置合わせをする', () => {
  const notAcquired = initialState(route).progress;
  const near = offsetFromOrigin(500, 20);

  const result = updateProgress(route, notAcquired, near, ordinarySearch, DEFAULT_CONFIGURATION);

  assert.equal(result.progress.acquired, true);
});

const onRoute: OffRouteState = {
  status: 'on',
  awayCount: 0,
  backCount: 0,
  lastWarningMilliseconds: null,
};

test('updateOffRoute: 30m〜50m の間は数えない（ばたつきを防ぐ）', () => {
  const awayTwice = { ...onRoute, awayCount: 2 };

  const result = updateOffRoute(awayTwice, 40, 0, DEFAULT_CONFIGURATION);

  assert.equal(result.offRoute.awayCount, 2);
  assert.deepEqual(result.clipIds, []);
});

test('updateOffRoute: 1回離れたら、離れかけ（suspect）になる', () => {
  const distanceMeters = 80;

  const result = updateOffRoute(onRoute, distanceMeters, 0, DEFAULT_CONFIGURATION);

  assert.equal(result.offRoute.status, 'suspect');
});

test('updateOffRoute: 離れかけ（suspect）から戻れば on に戻る', () => {
  const suspect = updateOffRoute(onRoute, 80, 0, DEFAULT_CONFIGURATION).offRoute;

  const result = updateOffRoute(suspect, 5, 1000, DEFAULT_CONFIGURATION);

  assert.equal(result.offRoute.status, 'on');
});

test('updateAnnouncements: 曲がる地点から 100m 以内では far を鳴らさず near を待つ', () => {
  const progress = { segmentIndex: 9, distanceAlongMeters: 920, acquired: true };

  const result = updateAnnouncements(route, progress, new Set(), DEFAULT_CONFIGURATION);

  assert.deepEqual(result.clipIds, []);
  assert.equal(result.nextManeuverId, 'turn-000');
  assert.equal(Math.round(result.remainingMeters ?? 0), 80);
});

// ---- 長い途切れ・長い回り道・到着の後（レビューで見つかった不具合の再発を防ぐ） ----

const longRoute = straightTestRoute(30000, 1000);

/** まっすぐのルートを、秒速 17m で eastMeters の列のとおりに走る。null は位置が来ない秒 */
function driveStraight(eastPositions: (number | null)[], northMeters = 0) {
  let state = initialState(longRoute);
  const played: string[] = [];
  eastPositions.forEach((east, second) => {
    if (east === null) return;
    const output = step(longRoute, state, readingAt(east, northMeters, second));
    state = output.state;
    played.push(...output.clipIds);
  });
  return { played: played, state: state };
}

function positionsWithGap(gapStartMeters: number, gapLengthMeters: number): (number | null)[] {
  const positions: (number | null)[] = [];
  for (let east = 0; east <= 20000; east += 17) {
    const inGap = east > gapStartMeters && east < gapStartMeters + gapLengthMeters;
    positions.push(inGap ? null : east);
  }
  return positions;
}

for (const gapKilometers of [2.5, 12]) {
  test(`位置が ${gapKilometers}km 途切れても、外れの警告は出ず、途切れの後の案内は鳴る`, () => {
    const positions = positionsWithGap(3500, gapKilometers * 1000);
    const resumeAt = 3500 + gapKilometers * 1000;
    const firstManeuverAfterGap = `turn-${String(Math.ceil(resumeAt / 1000)).padStart(3, '0')}-near`;

    const { played } = driveStraight(positions);

    assert.equal(countOf(played, 'common-offroute'), 0);
    assert.ok(
      played.includes(firstManeuverAfterGap),
      `${firstManeuverAfterGap} が鳴らない: ${played.join(',')}`,
    );
    assert.ok(played.includes('turn-018-near'));
  });
}

test('12km の回り道（ずっと外れている）の後でも、ルートに戻れば戻った知らせと案内が鳴る', () => {
  const positions: [number, number][] = [];
  for (let east = 0; east <= 3000; east += 17) positions.push([east, 0]);
  for (let east = 3000; east <= 15000; east += 17) positions.push([east, 300]); // 300m 北の別の道
  for (let east = 15000; east <= 18000; east += 17) positions.push([east, 0]);

  const { played } = drive(positions, longRoute);

  assert.ok(played.includes('common-offroute'));
  assert.ok(played.includes('common-onroute'));
  assert.ok(played.includes('turn-015-near') || played.includes('turn-016-near'));
  assert.ok(played.includes('turn-017-near'));
});

const AFTER_ARRIVAL_AWAY: [number, number][] = [
  [1200, 1000],
  [1300, 1000],
  [1400, 1000],
  [1500, 1000],
];

test('着いた後は、ルートから離れても外れの警告を出さない', () => {
  const points = [...pathAlongTestRoute(10), ...AFTER_ARRIVAL_AWAY];

  const { played, state } = drive(points);

  assert.ok(played.includes('common-arrive'));
  assert.equal(countOf(played, 'common-offroute'), 0);
  assert.equal(state.offRoute.status, 'on');
});

test('ルートを外れたまま目的地に近づいても、30m 以内に入れば着いたことにする（Issue #17）', () => {
  // 角を曲がって北へ 600m 進んだ所で東へ外れ、ルートから 60m 離れた道を通って目的地に入る
  const points: [number, number][] = [
    ...pathAlongTestRoute(10).filter(([east, north]) => east !== 997 || north <= 600),
    [1060, 700],
    [1060, 800],
    [1060, 900],
    [1040, 980],
    [1020, 995],
  ];

  const { played, state } = drive(points);

  assert.ok(played.includes('common-offroute'));
  assert.equal(state.offRoute.status, 'off'); // ルートにはまだ戻っていない
  assert.equal(played.at(-1), 'common-arrive');
  assert.ok(hasArrived(route, state));
});

/** 到着の案内の ID が声の ID と違うルート（Valhalla の答えから作ったルートと同じ形） */
const VALHALLA_LIKE_ROUTE: Route = {
  ...route,
  maneuvers: route.maneuvers.map((maneuver) =>
    maneuver.direction === 'arrive' ? { ...maneuver, clips: { near: 'turn-001-near' } } : maneuver,
  ),
  clipAudio: { 'turn-001-near': 'common-arrive' },
};

test('到着の案内の ID は、到着の曲がる所の near', () => {
  const clipId = arrivalClipId(VALHALLA_LIKE_ROUTE);

  assert.equal(clipId, 'turn-001-near');
});

test('到着の案内の ID が声の ID と違うルート（Valhalla）でも、着いた後は外れの警告を出さない', () => {
  const points = [...pathAlongTestRoute(10), ...AFTER_ARRIVAL_AWAY];

  const { played, state } = drive(points, VALHALLA_LIKE_ROUTE);

  assert.ok(played.includes('turn-001-near'));
  assert.ok(hasArrived(VALHALLA_LIKE_ROUTE, state));
  assert.equal(countOf(played, 'common-offroute'), 0);
});

// バイクの通れない道（地図で歩く道）を走っていると、新しいルートは 60m 離れた道から始まる
const ALONGSIDE_ROUTE: [number, number][] = [
  [0, 60],
  [10, 62],
  [20, 64],
];

test('出発のときは、ルートから離れていてもルートに乗るまで待つ（何も鳴らさない）', () => {
  const state = initialState(route);

  const { played } = drive(ALONGSIDE_ROUTE, route, state);

  assert.deepEqual(played, []);
});

test('計算し直した直後は、新しいルートから離れていれば外れを警告する（乗るのを待たない）', () => {
  const state = stateAfterReroute(route);

  const rerouted = drive(ALONGSIDE_ROUTE, route, state);

  assert.deepEqual(rerouted.played, ['common-offroute']);
  assert.equal(rerouted.state.offRoute.status, 'off');
});

test('計算し直した直後にルートの上にいれば、「案内を始めます」は鳴らさず、そのまま案内する', () => {
  const state = stateAfterReroute(route);

  const { played } = drive(pathAlongTestRoute(10), route, state);

  assert.deepEqual(played, ['turn-000-far', 'turn-000-near', 'common-arrive']);
});

const PROGRESS_AT_1_KILOMETER = { segmentIndex: 10, distanceAlongMeters: 1000, acquired: true };

test('updateProgress: ふだんは 2km より先の所にはルートを合わせない', () => {
  const point = offsetFromOrigin(8000, 5);

  const result = updateProgress(
    longRoute,
    PROGRESS_AT_1_KILOMETER,
    point,
    ordinarySearch,
    DEFAULT_CONFIGURATION,
  );

  assert.equal(result.progress.distanceAlongMeters, 1000);
});

test('updateProgress: 長い途切れの後は、2km より先でもルートに合わせる', () => {
  const point = offsetFromOrigin(8000, 5);
  const afterLongGap = { isOffRoute: false, afterLongGap: true };

  const result = updateProgress(
    longRoute,
    PROGRESS_AT_1_KILOMETER,
    point,
    afterLongGap,
    DEFAULT_CONFIGURATION,
  );

  assert.ok(Math.abs(result.progress.distanceAlongMeters - 8000) < 1);
});

// ---- リグレッション: 決まった走り方の、位置1件ごとの出力を全部固定する ----

test('リグレッション: いろいろな走り方の step の出力', (context) => {
  const scenarios: Record<string, [number, number][]> = {
    ルートどおり: pathAlongTestRoute(25),
    外れて戻る: [
      [0, 0],
      [100, 0],
      [200, 200],
      [200, 200],
      [200, 200],
      [300, 0],
      [310, 0],
      [400, 0],
    ],
    位置が飛ぶ: [
      [0, 0],
      [100, 0],
      [500, 0],
      [960, 0],
      [1000, 50],
      [1000, 990],
    ],
    途中から始める: [
      [1000, 500],
      [1000, 600],
      [1000, 990],
    ],
  };

  const traces: Record<string, unknown[]> = {};
  for (const [name, points] of Object.entries(scenarios)) {
    let state = initialState(route);
    traces[name] = points.map(([east, north], second) => {
      const output = step(route, state, readingAt(east, north, second));
      state = output.state;
      return {
        clipIds: output.clipIds,
        distanceAlongMeters: Math.round(output.state.progress.distanceAlongMeters * 10) / 10,
        offRoute: output.state.offRoute.status,
        nextManeuverId: output.debug.nextManeuverId,
      };
    });
  }

  context.assert.snapshot(traces);
});

// ---- 次の曲がる所までの距離を言う案内（ahead） ----

// L 字のルートの左折（1000m 先）と到着（その 1000m 先）に付ける
const ROUTE_WITH_AHEAD: Route = {
  ...route,
  maneuvers: [
    { ...route.maneuvers[0], clips: { ...route.maneuvers[0].clips, ahead: 'turn-000-ahead' } },
    { ...route.maneuvers[1], clips: { ...route.maneuvers[1].clips, ahead: 'turn-001-ahead' } },
  ],
};

/** 角（1000m）の手前から、角を曲がって north まで */
function throughCornerTo(north: number): [number, number][] {
  return [
    [900, 3],
    [960, 3],
    [997, 20],
    [997, north],
  ];
}

test('案内を始めたときに最初の曲がる所までの距離を、曲がり終わった後に次の曲がる所までの距離を、1回ずつ言う', () => {
  const points = pathAlongTestRoute(10);

  const { played } = drive(points, ROUTE_WITH_AHEAD);

  assert.deepEqual(played, [
    'common-start',
    'turn-000-ahead',
    'turn-000-far',
    'turn-000-near',
    'turn-001-ahead',
    'common-arrive',
  ]);
});

test('曲がる所を 30m 過ぎるまでは、曲がり終わった後の案内を鳴らさない', () => {
  const points = throughCornerTo(29);

  const { played } = drive(points, ROUTE_WITH_AHEAD);

  assert.ok(!played.includes('turn-001-ahead'), played.join(' '));
});

test('曲がる所を 30m 過ぎたら、曲がり終わった後の案内を鳴らす', () => {
  const points = throughCornerTo(31);

  const { played } = drive(points, ROUTE_WITH_AHEAD);

  assert.ok(played.includes('turn-001-ahead'), played.join(' '));
});

test('曲がり終わってから大きく進んでいたら（位置が途切れた）、距離がずれるので言わない', () => {
  const points: [number, number][] = [...throughCornerTo(400), [997, 500]];

  const { played } = drive(points, ROUTE_WITH_AHEAD);

  assert.ok(!played.includes('turn-001-ahead'), played.join(' '));
});

test('計算し直した直後は、「案内を始めます」の代わりに最初の曲がる所までの距離を言う', () => {
  const state = stateAfterReroute(ROUTE_WITH_AHEAD);
  const points: [number, number][] = [
    [0, 3],
    [10, 3],
  ];

  const { played } = drive(points, ROUTE_WITH_AHEAD, state);

  assert.deepEqual(played, ['turn-000-ahead']);
});

test('ルートを外れている間は、距離の案内も鳴らさない', () => {
  const points: [number, number][] = [
    [900, 3],
    [960, 3],
    [997, 5],
    [1100, 40],
    [1100, 50],
    [1100, 60],
    [1100, 70],
  ];

  const { played } = drive(points, ROUTE_WITH_AHEAD);

  assert.ok(played.includes('common-offroute'), played.join(' '));
  assert.ok(!played.includes('turn-001-ahead'), played.join(' '));
});
