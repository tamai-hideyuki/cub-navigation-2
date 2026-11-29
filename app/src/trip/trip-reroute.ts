// 計算し直した結果を、走行に当てはめる（設計書 3 章のリルート）。端末に依存しない（Node でテストできる）。
// 計算は await の間に時間がかかるので、その間に「停止」が押された・別の走行が始まったなら当てはめない。
// 止めたはずの走行が、目的地の無い形で戻ってしまうため（Issue #18。PR #19 の考え方を取り入れた）
import { initialState } from '../navigation/navigator.ts';
import { COMMON_CLIPS, type Route } from '../navigation/types.ts';
import type { Trip } from './trip-runner.ts';

/**
 * 計算し直した結果を、今の走行に当てはめてよいか。
 * 同じ走行かは、走行の番号（始めた・止めた・ファイルから戻したときに増える）で見る。
 * 走行のオブジェクトそのもので比べると、計算の間に「声」のボタンを押しただけで（走行のオブジェクトが作り直される）捨ててしまう
 */
export function rerouteResultApplies(
  serialWhenStarted: number,
  serialNow: number,
  currentTrip: Trip | null,
): currentTrip is Trip {
  return currentTrip !== null && serialNow === serialWhenStarted;
}

/** 当てはめないときの理由（記録に残す） */
export function rerouteDiscardReason(currentTrip: Trip | null): 'stopped' | 'replaced' {
  return currentTrip === null ? 'stopped' : 'replaced';
}

/** 計算し直せたときの、新しい走行 */
export function tripAfterReroute(
  trip: Trip,
  planned: { route: Route; totalSeconds: number },
  readingTimestampMilliseconds: number,
): Trip {
  const state = initialState(planned.route);
  // 計算し直したときは「案内を始めます」を鳴らさず、「ルートを計算し直しました」を鳴らす
  return {
    ...trip,
    route: planned.route,
    totalSeconds: planned.totalSeconds,
    state: { ...state, playedClipIds: [COMMON_CLIPS.start] },
    reroute: { lastAttemptMilliseconds: readingTimestampMilliseconds, lastAttemptFailed: false },
    rerouteCount: trip.rerouteCount + 1,
    lastRerouteFailed: false,
  };
}

/** 計算し直せなかったときの、新しい走行（ルートはそのまま） */
export function tripAfterRerouteFailure(trip: Trip, readingTimestampMilliseconds: number): Trip {
  return {
    ...trip,
    reroute: { lastAttemptMilliseconds: readingTimestampMilliseconds, lastAttemptFailed: true },
    lastRerouteFailed: true,
  };
}
