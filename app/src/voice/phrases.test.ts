import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  aheadClipId,
  aheadClips,
  aheadStepsMeters,
  allPhrases,
  guidanceClips,
  roundAheadMeters,
} from './phrases.ts';

test('部品をつなぐときは、距離と向きの2つを鳴らす', () => {
  const clips = guidanceClips('far', 'left', 'parts');

  assert.deepEqual(clips, ['part-far', 'part-left']);
});

test('つないで作った声を使うときは、1つを鳴らす', () => {
  const clips = guidanceClips('near', 'slight_right', 'joined');

  assert.deepEqual(clips, ['joined-near-slight_right']);
});

test('曲がる案内で鳴らす声は、どれも作る声の一覧に入っている', () => {
  const combinations = (['far', 'near'] as const).flatMap((distance) =>
    (['left', 'right', 'uturn', 'arrive'] as const).flatMap((direction) =>
      (['parts', 'joined'] as const).map((mode) => ({ distance, direction, mode })),
    ),
  );
  const phrases = allPhrases();

  const clipIds = combinations.flatMap(({ distance, direction, mode }) =>
    guidanceClips(distance, direction, mode),
  );

  assert.deepEqual(
    clipIds.filter((clipId) => !phrases[clipId]),
    [],
  );
});

test('作る声は 117 個で、つないだ声は距離と向きをつないだ文', () => {
  const phrases = allPhrases();

  // 共通 8・部品 2+11・つないだもの 2×11・距離 62+1・「その先すぐ」11
  assert.equal(Object.keys(phrases).length, 8 + 13 + 22 + 63 + 11);
  assert.equal(phrases['joined-far-left'], '300メートル先、左です');
});

for (const [meters, expected] of [
  [40, 100],
  [872, 900],
  [980, 1_000],
  [1_240, 1_000],
  [1_260, 1_500],
  [9_800, 10_000],
  [12_400, 12_000],
  [41_200, 40_000],
  [102_000, 100_000],
  [103_000, null],
] as const) {
  test(`次の曲がる所までの距離を丸める: ${meters}m → ${expected ?? '100km より先'}`, () => {
    const rounded = roundAheadMeters(meters);

    assert.equal(rounded, expected);
  });
}

test('100km より先は「100キロ以上先」の声', () => {
  const clipId = aheadClipId(103_000);

  assert.equal(clipId, 'ahead-over');
});

const DISTANCES_UP_TO_110_KILOMETERS = Array.from({ length: 3_000 }, (_, index) => index * 37);

test('丸めた距離は、どれも作る距離の一覧に入っている', () => {
  const steps = new Set(aheadStepsMeters());

  const rounded = DISTANCES_UP_TO_110_KILOMETERS.map(roundAheadMeters).filter(
    (meters) => meters !== null,
  );

  assert.deepEqual(
    rounded.filter((meters) => !steps.has(meters)),
    [],
  );
});

test('どの距離でも、次の曲がる所の案内の声がある', () => {
  const phrases = allPhrases();

  const clipIds = DISTANCES_UP_TO_110_KILOMETERS.flatMap((meters) => aheadClips(meters, 'left'));

  assert.deepEqual(
    clipIds.filter((clipId) => !phrases[clipId]),
    [],
  );
});

for (const [clipId, expected] of [
  ['ahead-700', '次は、700メートル先、'],
  ['ahead-1500', '次は、1.5キロ先、'],
  ['ahead-12000', '次は、12キロ先、'],
  ['ahead-over', '次は、100キロ以上先、'],
  ['then-soon-left', 'その先すぐ、左です'],
] as const) {
  test(`声の文: ${clipId} は「${expected}」`, () => {
    const phrases = allPhrases();

    assert.equal(phrases[clipId], expected);
  });
}
