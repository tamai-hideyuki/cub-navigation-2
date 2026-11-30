// 案内の声の一覧（設計書 4 章）。ルートがその場で変わるので、道路名は読まず、距離と向きの組み合わせで案内する。
// 声のファイルは tools/build-voice.ts が macOS の say で作る。画面・端末に依存しない
import { COMMON_CLIPS, type ClipId, type TurnDirection } from '../navigation/types.ts';

/** 曲がる所までの距離の言い方。far は 300m 手前、near は 50m 手前（前の版と同じ） */
export type GuidanceDistance = 'far' | 'near';

export const DISTANCE_TEXT: Record<GuidanceDistance, string> = {
  far: '300メートル先、',
  near: 'まもなく、',
};

export const DIRECTION_TEXT: Record<TurnDirection, string> = {
  left: '左です',
  right: '右です',
  slight_left: '斜め左です',
  slight_right: '斜め右です',
  sharp_left: '大きく左です',
  sharp_right: '大きく右です',
  keep_left: '左側を進みます',
  keep_right: '右側を進みます',
  uturn: 'Uターンです',
  roundabout: 'ロータリーです',
  arrive: '目的地です',
};

/** 1つで鳴らす声（前の版の COMMON_CLIPS に、リルートの声を足した） */
export const COMMON_TEXT: Record<string, string> = {
  [COMMON_CLIPS.start]: '案内を始めます',
  [COMMON_CLIPS.offRoute]: 'ルートを外れています',
  [COMMON_CLIPS.onRoute]: 'ルートに戻りました',
  [COMMON_CLIPS.arrive]: '目的地に着きました。お疲れさまでした',
  [COMMON_CLIPS.test]: 'テストです。聞こえますか',
  'common-rerouted': 'ルートを計算し直しました',
  'common-no-route': 'ルートが見つかりません',
  'common-unreachable': 'この目的地へは、125ccでは行けません',
};

/**
 * 案内の鳴らし方（PoC 6 で比べる）
 * - parts: 距離と向きを別々の声にして続けて鳴らす
 * - joined: 距離と向きをつないだ1つの声を鳴らす
 */
export type JoinMode = 'parts' | 'joined';

export function guidanceClips(
  distance: GuidanceDistance,
  direction: TurnDirection,
  mode: JoinMode,
): ClipId[] {
  return mode === 'joined'
    ? [`joined-${distance}-${direction}`]
    : [`part-${distance}`, `part-${direction}`];
}

/**
 * 次の曲がる所までの距離の言い方（「次は、1.5キロ先、」）。曲がり終わった後と、案内を始めたときに、
 * 向きの声（「左です」）の前に付けて鳴らす。ぴったりの数を言うと声が増えるので丸める:
 * 1km 未満は 100m・10km 未満は 0.5km・30km 未満は 1km・それより先は 5km ごと。100km より先は「100キロ以上先」
 */
export const AHEAD_MAXIMUM_METERS = 100_000;
export const AHEAD_OVER_MAXIMUM_CLIP_ID = 'ahead-over';

function aheadStepMeters(meters: number): number {
  if (meters < 1_000) return 100;
  if (meters < 10_000) return 500;
  if (meters < 30_000) return 1_000;
  return 5_000;
}

/** 距離を丸めた値（m）。100km より先は null */
export function roundAheadMeters(meters: number): number | null {
  const step = aheadStepMeters(meters);
  const rounded = Math.max(100, Math.round(meters / step) * step);
  return rounded > AHEAD_MAXIMUM_METERS ? null : rounded;
}

/** 距離の声の ID（ahead-1500 など） */
export function aheadClipId(meters: number): ClipId {
  const rounded = roundAheadMeters(meters);
  return rounded === null ? AHEAD_OVER_MAXIMUM_CLIP_ID : `ahead-${rounded}`;
}

/** 作る距離の声の全部（丸めた後の値） */
export function aheadStepsMeters(): number[] {
  const steps: number[] = [];
  for (let meters = 100; meters <= AHEAD_MAXIMUM_METERS; meters += aheadStepMeters(meters)) {
    steps.push(meters);
  }
  return steps;
}

function distanceSpeech(meters: number): string {
  if (meters < 1_000) return `${meters}メートル`;
  const kilometers = meters / 1_000;
  return `${Number.isInteger(kilometers) ? kilometers : kilometers.toFixed(1)}キロ`;
}

/** すぐ先（300m 未満）にまた曲がるときに、「まもなく、右です」の後ろに続ける声 */
export const THEN_SOON_TEXT = 'その先すぐ、';

/** 次の曲がる所の案内の声（距離の声 → 向きの声の順に鳴らす） */
export function aheadClips(meters: number, direction: TurnDirection): ClipId[] {
  return [aheadClipId(meters), `part-${direction}`];
}

/** 「その先すぐ、左です」の声 */
export function thenSoonClipId(direction: TurnDirection): ClipId {
  return `then-soon-${direction}`;
}

/** 作る声の全部（ID → 読む文） */
export function allPhrases(): Record<ClipId, string> {
  const phrases: Record<ClipId, string> = { ...COMMON_TEXT };
  const distances = Object.keys(DISTANCE_TEXT) as GuidanceDistance[];
  const directions = Object.keys(DIRECTION_TEXT) as TurnDirection[];
  for (const distance of distances) phrases[`part-${distance}`] = DISTANCE_TEXT[distance];
  for (const direction of directions) phrases[`part-${direction}`] = DIRECTION_TEXT[direction];
  for (const distance of distances) {
    for (const direction of directions) {
      phrases[`joined-${distance}-${direction}`] =
        DISTANCE_TEXT[distance] + DIRECTION_TEXT[direction];
    }
  }
  for (const meters of aheadStepsMeters()) {
    phrases[`ahead-${meters}`] = `次は、${distanceSpeech(meters)}先、`;
  }
  phrases[AHEAD_OVER_MAXIMUM_CLIP_ID] = `次は、${distanceSpeech(AHEAD_MAXIMUM_METERS)}以上先、`;
  for (const direction of directions) {
    phrases[thenSoonClipId(direction)] = THEN_SOON_TEXT + DIRECTION_TEXT[direction];
  }
  return phrases;
}
