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

test('部品をつなぐときは距離と向きの2つ、つないで作ったときは1つを鳴らす', () => {
  assert.deepEqual(guidanceClips('far', 'left', 'parts'), ['part-far', 'part-left']);
  assert.deepEqual(guidanceClips('near', 'slight_right', 'joined'), ['joined-near-slight_right']);
});

test('鳴らす声は、どれも作る声の一覧に入っている', () => {
  const phrases = allPhrases();
  for (const distance of ['far', 'near'] as const) {
    for (const direction of ['left', 'right', 'uturn', 'arrive'] as const) {
      for (const mode of ['parts', 'joined'] as const) {
        for (const clipId of guidanceClips(distance, direction, mode))
          assert.ok(phrases[clipId], clipId);
      }
    }
  }
  assert.equal(phrases['joined-far-left'], '300メートル先、左です');
  // 共通 8・部品 2+11・つないだもの 2×11・距離 62+1・「その先すぐ」11
  assert.equal(Object.keys(phrases).length, 8 + 13 + 22 + 63 + 11);
});

test('次の曲がる所までの距離は、1km 未満は 100m・10km 未満は 0.5km・30km 未満は 1km・その先は 5km ごとに丸める', () => {
  assert.equal(roundAheadMeters(40), 100, '100m より近くても 100m');
  assert.equal(roundAheadMeters(872), 900);
  assert.equal(roundAheadMeters(980), 1_000);
  assert.equal(roundAheadMeters(1_240), 1_000);
  assert.equal(roundAheadMeters(1_260), 1_500);
  assert.equal(roundAheadMeters(9_800), 10_000);
  assert.equal(roundAheadMeters(12_400), 12_000);
  assert.equal(roundAheadMeters(41_200), 40_000);
  assert.equal(roundAheadMeters(102_000), 100_000);
  assert.equal(roundAheadMeters(103_000), null);
  assert.equal(aheadClipId(103_000), 'ahead-over');
});

test('丸めた距離は、どれも声がある', () => {
  const phrases = allPhrases();
  const steps = new Set(aheadStepsMeters());
  for (let meters = 0; meters <= 110_000; meters += 37) {
    const rounded = roundAheadMeters(meters);
    if (rounded !== null) assert.ok(steps.has(rounded), String(meters));
    for (const clipId of aheadClips(meters, 'left')) assert.ok(phrases[clipId], clipId);
  }
  assert.equal(phrases['ahead-700'], '次は、700メートル先、');
  assert.equal(phrases['ahead-1500'], '次は、1.5キロ先、');
  assert.equal(phrases['ahead-12000'], '次は、12キロ先、');
  assert.equal(phrases['ahead-over'], '次は、100キロ以上先、');
  assert.equal(phrases['then-soon-left'], 'その先すぐ、左です');
});
