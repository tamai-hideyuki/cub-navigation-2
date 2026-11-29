// 計算し直した結果を、走行に当てはめる（設計書 3 章のリルート）。端末に依存しない（Node でテストできる）。
// 計算は await の間に時間がかかるので、その間に「停止」が押された・別の走行が始まったなら当てはめない。
// 止めたはずの走行が、目的地の無い形で戻ってしまうため（Issue #18。PR #19 の考え方を取り入れた）
import { stateAfterReroute } from '../navigation/navigator.ts';
import type { Route } from '../navigation/types.ts';
import type { Trip } from './trip-runner.ts';

/** 「ルートを計算し直しました」の声 */
export const REROUTED_CLIP_ID = 'common-rerouted';

/**
 * 計算し直したルートの最初の曲がる所がこれより近ければ、「ルートを計算し直しました」（2.4 秒）を鳴らさない。
 * 先に鳴らすと、すぐ先の曲がる案内（50m の手前で鳴らす）がその後ろに並び、曲がる所を過ぎてから鳴るため
 * （2026-11-29 の走行で、15m 先の左折の案内が 5 秒遅れた）。曲がる案内そのものが、新しいルートになった知らせになる
 */
export const SKIP_REROUTED_CLIP_WITHIN_METERS = 100;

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
  return {
    ...trip,
    route: planned.route,
    totalSeconds: planned.totalSeconds,
    state: stateAfterReroute(planned.route),
    reroute: { lastAttemptMilliseconds: readingTimestampMilliseconds, lastAttemptFailed: false },
    rerouteCount: trip.rerouteCount + 1,
    lastRerouteFailed: false,
  };
}

/** 計算し直せたときに鳴らす声。最初の曲がる所がすぐ先なら鳴らさない */
export function rerouteClipIds(route: Route): string[] {
  const first = route.maneuvers[0];
  if (first !== undefined && first.distanceAlongMeters <= SKIP_REROUTED_CLIP_WITHIN_METERS) {
    return [];
  }
  return [REROUTED_CLIP_ID];
}

/** 計算し直せなかったときの、新しい走行（ルートはそのまま） */
export function tripAfterRerouteFailure(trip: Trip, readingTimestampMilliseconds: number): Trip {
  return {
    ...trip,
    reroute: { lastAttemptMilliseconds: readingTimestampMilliseconds, lastAttemptFailed: true },
    lastRerouteFailed: true,
  };
}
