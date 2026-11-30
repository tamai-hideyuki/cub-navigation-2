import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { pointAlongRoute } from '../navigation/geometry.ts';
import { initialState, step } from '../navigation/navigator.ts';
import { COMMON_CLIPS, type Route } from '../navigation/types.ts';
import { allPhrases } from '../voice/phrases.ts';
import { audioClipIds, routeFromValhalla } from './route-from-valhalla.ts';

// パソコンの Valhalla（tiles/）で引いた本物の答え。草津駅 → 甲西駅 10.9km
const RESPONSE = JSON.parse(
  readFileSync(new URL('./fixtures/valhalla-kusatsu-kosei.json', import.meta.url), 'utf8'),
);
const SOURCE = { engine: 'valhalla', osmDate: 'test', computedAt: 'test-1' };

test('Valhalla の答えから、曲がる所と案内を作る', () => {
  const route = routeFromValhalla(RESPONSE, '草津駅 → 甲西駅', SOURCE);

  assert.ok(Math.abs(route.totalMeters - 10_933) < 50, `距離 ${route.totalMeters}`);
  assert.deepEqual(
    route.maneuvers.map((maneuver) => maneuver.direction),
    [
      'right',
      'right',
      'right',
      'keep_right',
      'slight_right',
      'left',
      'right',
      'left',
      'right',
      'arrive',
    ],
  );
  assert.equal(route.maneuvers.at(-1)?.clips.near, 'turn-0009-near');
  assert.equal(route.clipAudio?.['turn-0009-near'], COMMON_CLIPS.arrive);
});

test('前の曲がる所から十分離れている曲がる所（国道1号に入る左折）には far もある', () => {
  const route = routeFromValhalla(RESPONSE, 'test', SOURCE);

  const intoRoute1 = route.maneuvers[5];
  assert.equal(intoRoute1.roadName, '国道1号');
  assert.equal(route.clipAudio?.[intoRoute1.clips.far ?? ''], 'joined-far-left');
});

test('鳴らす声は、どれも作った声の一覧にある', () => {
  const phrases = allPhrases();

  const route = routeFromValhalla(RESPONSE, 'test', SOURCE);

  const audio = Object.values(route.clipAudio ?? {}).flat();
  assert.deepEqual(
    audio.filter((clipId) => !phrases[clipId]),
    [],
  );
});

test('次の曲がる所まで遠ければ、曲がり終わった後に距離を言う（前の曲がる所を 30m 過ぎた所からの距離）', () => {
  const route = routeFromValhalla(RESPONSE, 'test', SOURCE);

  // 国道1号に入る左折は、前の曲がる所から 902m。鳴らす所からは 872m なので「900メートル先」
  assert.deepEqual(route.clipAudio?.[route.maneuvers[5].clips.ahead ?? ''], [
    'ahead-900',
    'part-left',
  ]);
  // 次の右折は 8.8km 先
  assert.deepEqual(route.clipAudio?.[route.maneuvers[6].clips.ahead ?? ''], [
    'ahead-9000',
    'part-right',
  ]);
});

test('前の曲がる所から近い（177m）曲がる所では、距離を言わない', () => {
  const route = routeFromValhalla(RESPONSE, 'test', SOURCE);

  assert.equal(route.maneuvers[4].clips.ahead, undefined);
});

for (const [order, label, expected] of [
  [1, '次まで 191m', ['joined-near-right', 'then-soon-right']],
  [8, '到着まで 187m', ['joined-near-right', 'then-soon-arrive']],
  [2, '次まで 54m（100m 未満）', 'joined-near-right'],
  [4, '次まで 902m（300m 以上）', 'joined-near-slight_right'],
] as const) {
  test(`次の曲がる所まで 100〜300m のときだけ、near の後ろに「その先すぐ」を続ける: ${label}`, () => {
    const route = routeFromValhalla(RESPONSE, 'test', SOURCE);

    const nearAudio = route.clipAudio?.[route.maneuvers[order].clips.near];

    assert.deepEqual(nearAudio, expected);
  });
}

/** ルートの上を 8m ごとに進み、鳴らした声のファイルの ID を集める */
function driveAlong(route: Route): string[] {
  let state = initialState(route);
  const played: string[] = [];
  let second = 0;
  for (let along = 0; along <= route.totalMeters + 20; along += 8) {
    second++;
    const [longitude, latitude] = pointAlongRoute(
      route.geometry,
      route.cumulativeMeters,
      Math.min(along, route.totalMeters),
    );
    const output = step(route, state, {
      latitude,
      longitude,
      accuracyMeters: 5,
      speedMetersPerSecond: 8,
      timestampMilliseconds: second * 1000,
    });
    state = output.state;
    played.push(...audioClipIds(route, output.clipIds));
  }
  return played;
}

test('同じ向きの案内（右折が何回も）が、ルートの最後まで毎回鳴る', () => {
  const route = routeFromValhalla(RESPONSE, 'test', SOURCE);

  const played = driveAlong(route);

  const nearCount = (direction: string) =>
    played.filter((clipId) => clipId === `joined-near-${direction}`).length;
  assert.equal(nearCount('right'), 5, played.join(' '));
  assert.equal(nearCount('left'), 2);
  assert.equal(played[0], COMMON_CLIPS.start);
  assert.equal(played.at(-1), COMMON_CLIPS.arrive);
  assert.ok(!played.includes(COMMON_CLIPS.offRoute));
});

test('走ると、曲がり終わった後に次の曲がる所までの距離と向きを続けて言い、「その先すぐ」も鳴る', () => {
  const route = routeFromValhalla(RESPONSE, 'test', SOURCE);

  const played = driveAlong(route);

  const ahead = played.indexOf('ahead-9000');
  assert.ok(ahead > 0, played.join(' '));
  assert.equal(played[ahead + 1], 'part-right');
  assert.ok(played.includes('then-soon-arrive'));
});
