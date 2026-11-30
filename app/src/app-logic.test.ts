// 画面・音声・位置の取得から切り出した純粋な部分のテスト
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ClipQueue, DEFAULT_CLIP_QUEUE_OPTIONS, type ClipQueueTimer } from './clip-queue.ts';
import { playbackNeedsRetry, playbackStatusKey, playbackStatusRecord } from './clip-status.ts';
import { crossedLogInterval, roundedOrNull, toLocationReading } from './location-reading.ts';
import { formatLogLine, newestLines } from './log-format.ts';
import { initialState, step } from './navigation/navigator.ts';
import { isNavigationState, restoreState } from './navigation/saved-state.ts';
import { readingAt, TEST_ROUTE } from './navigation/test-route.ts';
import { formatKilometers, screenLines } from './screen-text.ts';

const EXPO_LOCATION = {
  coords: {
    latitude: 35,
    longitude: 139,
    accuracy: 8 as number | null,
    speed: -1 as number | null,
    altitude: null,
    altitudeAccuracy: null,
    heading: null,
  },
  timestamp: 1234,
};

test('toLocationReading: 負の速さ（取れない）は null にする', () => {
  const location = EXPO_LOCATION;

  const reading = toLocationReading(location);

  assert.deepEqual(reading, {
    latitude: 35,
    longitude: 139,
    accuracyMeters: 8,
    speedMetersPerSecond: null,
    timestampMilliseconds: 1234,
  });
});

test('toLocationReading: 速さ 0 は 0 のまま', () => {
  const location = { ...EXPO_LOCATION, coords: { ...EXPO_LOCATION.coords, speed: 0 } };

  const reading = toLocationReading(location);

  assert.equal(reading.speedMetersPerSecond, 0);
});

test('toLocationReading: 精度が取れなければ null', () => {
  const location = { ...EXPO_LOCATION, coords: { ...EXPO_LOCATION.coords, accuracy: null } };

  const reading = toLocationReading(location);

  assert.equal(reading.accuracyMeters, null);
});

for (const [count, batchSize, expected, label] of [
  [60, 1, true, '60 件目'],
  [61, 1, false, '61 件目'],
  [62, 3, true, '60 を含む束'],
  [59, 1, false, '59 件目'],
] as const) {
  test(`crossedLogInterval: 束の中で 60 件の区切りをまたいだときだけ true（${label}）`, () => {
    const crossed = crossedLogInterval(count, batchSize, 60);

    assert.equal(crossed, expected);
  });
}

for (const [value, expected] of [
  [12.6, 13],
  [null, null],
  [undefined, null],
] as const) {
  test(`roundedOrNull: ${value} は ${expected}`, () => {
    const rounded = roundedOrNull(value);

    assert.equal(rounded, expected);
  });
}

test('formatLogLine: 時刻と出来事を 1 行の JSON にする', () => {
  const time = new Date('2026-11-23T00:00:00Z');

  const line = formatLogLine(time, 'start', { distanceAlongMeters: 0 });

  assert.equal(
    line,
    '{"time":"2026-11-23T00:00:00.000Z","event":"start","distanceAlongMeters":0}\n',
  );
});

test('newestLines: 新しい行から決まった数だけ出す', () => {
  const text = 'a\nb\nc\n';

  const lines = newestLines(text, 2);

  assert.equal(lines, 'c\nb');
});

test('newestLines: 空なら空', () => {
  const lines = newestLines('', 5);

  assert.equal(lines, '');
});

const ADVANCED_STATE = step(TEST_ROUTE, initialState(TEST_ROUTE), readingAt(500, 0, 1)).state;

test('restoreState: 同じルートなら続きから', () => {
  const saved = JSON.stringify(ADVANCED_STATE);

  const restored = restoreState(saved, TEST_ROUTE);

  assert.deepEqual(restored, ADVANCED_STATE);
});

for (const [label, saved] of [
  ['別のルート', JSON.stringify({ ...ADVANCED_STATE, routeComputedAt: 'another' })],
  ['壊れたファイル', '{壊れた'],
  ['保存した状態が無い', null],
  [
    '同じルートでも形が違う（古い版のアプリの）状態',
    JSON.stringify({ ...ADVANCED_STATE, offRoute: undefined, announce: { firedClipIds: [] } }),
  ],
] as const) {
  test(`restoreState: ${label}なら最初から`, () => {
    const restored = restoreState(saved, TEST_ROUTE);

    assert.deepEqual(restored, initialState(TEST_ROUTE));
  });
}

test('isNavigationState: 今の形の状態は使える', () => {
  const valid = isNavigationState(ADVANCED_STATE);

  assert.equal(valid, true);
});

for (const [label, value] of [
  [
    '外れの状態が無い（古い版）',
    { ...ADVANCED_STATE, offRoute: undefined, announce: { firedClipIds: [] } },
  ],
  [
    '外れの状態の値が違う',
    { ...ADVANCED_STATE, offRoute: { ...ADVANCED_STATE.offRoute, status: 'lost' } },
  ],
  ['null', null],
] as const) {
  test(`isNavigationState: ${label}なら使わない`, () => {
    const valid = isNavigationState(value);

    assert.equal(valid, false);
  });
}

/** 手で進める時計とタイマー */
function manualTimer() {
  let nowMilliseconds = 0;
  let pending: { callback: () => void; at: number } | null = null;
  const timer: ClipQueueTimer = {
    now: () => nowMilliseconds,
    setTimeout: (callback, milliseconds) => {
      pending = { callback: callback, at: nowMilliseconds + milliseconds };
      return pending;
    },
    clearTimeout: (handle) => {
      if (pending === handle) pending = null;
    },
  };
  return {
    timer: timer,
    /** 時計を進め、時刻が来たタイマーを動かす */
    advance(milliseconds: number) {
      nowMilliseconds += milliseconds;
      const due = pending;
      if (due !== null && due.at <= nowMilliseconds) {
        pending = null;
        due.callback();
      }
    },
  };
}

function recordingQueue(skipClipIds: string[] = []) {
  const started: string[] = [];
  const dropped: string[] = [];
  const clock = manualTimer();
  const queue = new ClipQueue(
    (clipId) => {
      if (skipClipIds.includes(clipId)) return 'skipped';
      started.push(clipId);
      return 'started';
    },
    clock.timer,
    {
      ...DEFAULT_CLIP_QUEUE_OPTIONS,
      onDropped: (clipId, reason) => dropped.push(`${clipId}:${reason}`),
    },
  );
  return { queue: queue, started: started, dropped: dropped, clock: clock };
}

test('ClipQueue: 鳴っている間に来たものは後ろに並べる', () => {
  const { queue, started } = recordingQueue();
  queue.enqueue(['a', 'b']);

  queue.enqueue(['c']);

  assert.deepEqual(started, ['a']);
});

test('ClipQueue: 鳴り終わるたびに次を鳴らす', () => {
  const { queue, started } = recordingQueue();
  queue.enqueue(['a', 'b']);
  queue.enqueue(['c']);

  queue.finished();
  queue.finished();

  assert.deepEqual(started, ['a', 'b', 'c']);
  assert.equal(queue.isPlaying, true);
});

test('ClipQueue: 最後の声が鳴り終わったら止まる', () => {
  const { queue } = recordingQueue();
  queue.enqueue(['a', 'b']);
  queue.finished();

  queue.finished();

  assert.equal(queue.isPlaying, false);
});

test('ClipQueue: 止まった後に並べたら、すぐに鳴らす', () => {
  const { queue, started } = recordingQueue();
  queue.enqueue(['a']);
  queue.finished();

  queue.enqueue(['d']);

  assert.deepEqual(started, ['a', 'd']);
});

test('ClipQueue: 鳴らせないものは飛ばして次を鳴らす', () => {
  const { queue, started } = recordingQueue(['missing']);

  queue.enqueue(['missing', 'b']);

  assert.deepEqual(started, ['b']);
});

test('ClipQueue: 鳴らせないものを飛ばした後、最後が鳴り終わったら何も残らない', () => {
  const { queue } = recordingQueue(['missing']);
  queue.enqueue(['missing', 'b']);

  queue.finished();

  assert.equal(queue.isPlaying, false);
  assert.equal(queue.waitingCount, 0);
});

test('ClipQueue: 鳴り終わりの知らせが来なくても、打ち切りの時間で次へ進む', () => {
  const { queue, started, dropped, clock } = recordingQueue();
  queue.enqueue(['a', 'b']);

  clock.advance(DEFAULT_CLIP_QUEUE_OPTIONS.playbackTimeoutMilliseconds);

  assert.deepEqual(started, ['a', 'b']);
  assert.deepEqual(dropped, ['a:timeout']);
});

test('ClipQueue: タイマーが遅れても、次に並べたときに打ち切りの時間を過ぎていれば進む', () => {
  const { queue, started, dropped, clock } = recordingQueue();
  queue.enqueue(['a']);
  // タイマーを動かさずに時計だけ進める（バックグラウンドでタイマーが遅れた場合）
  const later = clock.timer.now() + DEFAULT_CLIP_QUEUE_OPTIONS.playbackTimeoutMilliseconds;
  clock.timer.now = () => later;

  queue.enqueue(['b']);

  assert.deepEqual(started, ['a', 'b']);
  assert.deepEqual(dropped, ['a:timeout']);
});

test('ClipQueue: 並んでから時間がたちすぎた案内は鳴らさずに捨てる', () => {
  const { queue, started, dropped, clock } = recordingQueue();
  queue.enqueue(['a', 'old']);

  clock.advance(DEFAULT_CLIP_QUEUE_OPTIONS.staleAfterMilliseconds + 1);

  // a の打ち切りで次へ進むが、old は並んでから時間がたちすぎている
  assert.deepEqual(started, ['a']);
  assert.deepEqual(dropped, ['a:timeout', 'old:stale']);
  assert.equal(queue.isPlaying, false);
});

test('ClipQueue: 鳴り終わった後に古いタイマーが動いても、次の案内を止めない', () => {
  const { queue, started, dropped, clock } = recordingQueue();
  queue.enqueue(['a', 'b']);
  clock.advance(3000);
  queue.finished(); // a が鳴り終わり、b が始まる

  clock.advance(DEFAULT_CLIP_QUEUE_OPTIONS.playbackTimeoutMilliseconds - 3000);

  assert.deepEqual(started, ['a', 'b']);
  assert.deepEqual(dropped, []);
});

for (const [meters, expected] of [
  [null, '—'],
  [443789, '443.8 km'],
] as const) {
  test(`formatKilometers: ${meters} は ${expected}`, () => {
    const text = formatKilometers(meters);

    assert.equal(text, expected);
  });
}

test('リグレッション: 画面の文', (context) => {
  const before = initialState(TEST_ROUTE);
  const after = step(TEST_ROUTE, before, readingAt(500, 12, 1));

  const lines = {
    出発前: screenLines(TEST_ROUTE, before, null),
    走行中: screenLines(TEST_ROUTE, after.state, after.debug),
  };

  context.assert.snapshot(lines);
});

const PLAYING_STATUS = {
  playing: true,
  isLoaded: true,
  isBuffering: false,
  currentTime: 1.23456,
  duration: 2.4,
  playbackState: 'readyToPlay',
  timeControlStatus: 'playing',
  reasonForWaitingToPlay: '',
  didJustFinish: false,
};

test('声の再生の様子の記録: 時間を 0.01 秒まで書く', () => {
  const status = PLAYING_STATUS;

  const record = playbackStatusRecord(status);

  assert.equal(record.currentTime, 1.23);
  assert.equal(record.mediaServicesDidReset, false);
});

test('声の再生の様子の比べ: 再生の位置だけが違っても同じ様子', () => {
  const later = { ...PLAYING_STATUS, currentTime: 2.0 };

  const key = playbackStatusKey(later);

  assert.equal(key, playbackStatusKey(PLAYING_STATUS));
});

test('声の再生の様子の比べ: 鳴っているかが違えば違う様子', () => {
  const paused = { ...PLAYING_STATUS, playing: false };

  const key = playbackStatusKey(paused);

  assert.notEqual(key, playbackStatusKey(PLAYING_STATUS));
});

// 2026-11-29 の走行で、鳴らなかった「案内を始めます」の様子
const STUCK_STATUS = {
  playing: false,
  isLoaded: true,
  isBuffering: false,
  currentTime: 0,
  duration: 1.58,
  playbackState: 'readyToPlay',
  timeControlStatus: 'paused',
  reasonForWaitingToPlay: 'unknown',
  didJustFinish: false,
};

test('声の鳴らし直し: 読み込めたのに 0 秒で止まったままなら、鳴らし直す（Issue #8）', () => {
  const status = STUCK_STATUS;

  const retry = playbackNeedsRetry(status, true, false);

  assert.equal(retry, true);
});

test('声の鳴らし直し: 鳴らし直すのは 1 回だけ', () => {
  const alreadyRetried = true;

  const retry = playbackNeedsRetry(STUCK_STATUS, true, alreadyRetried);

  assert.equal(retry, false);
});

test('声の鳴らし直し: 打ち切って止めた後は鳴らさない', () => {
  const playRequested = false;

  const retry = playbackNeedsRetry(STUCK_STATUS, playRequested, false);

  assert.equal(retry, false);
});

for (const [label, status] of [
  [
    'ふつうに鳴るときの途中（読み込めて、鳴り始めを待っている）',
    {
      ...STUCK_STATUS,
      isBuffering: true,
      timeControlStatus: 'waitingToPlayAtSpecifiedRate',
      reasonForWaitingToPlay: 'evaluatingBufferingRate',
    },
  ],
  ['読み込む前に止まったとき（まだ鳴らせない）', { ...STUCK_STATUS, isLoaded: false, duration: 0 }],
  ['鳴り終わったとき', { ...STUCK_STATUS, currentTime: 1.58, didJustFinish: true }],
] as const) {
  test(`声の鳴らし直し: ${label}は鳴らし直さない`, () => {
    const retry = playbackNeedsRetry(status, true, false);

    assert.equal(retry, false);
  });
}
