// 声の再生の様子を記録に残す形にする（純粋な関数。Issue #8）。
// 「鳴り終わった」が届かないとき、鳴っていたのに知らせだけ来なかったのか、鳴っていなかったのかを後で見分けるため

/** expo-audio の AudioStatus のうち、記録に使うもの */
export type PlaybackStatusLike = {
  playing: boolean;
  isLoaded: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  playbackState: string;
  timeControlStatus: string;
  reasonForWaitingToPlay: string;
  didJustFinish: boolean;
  mediaServicesDidReset?: boolean;
};

/** 記録に書く中身。時間は 0.01 秒まで */
export function playbackStatusRecord(status: PlaybackStatusLike): Record<string, unknown> {
  return {
    playing: status.playing,
    isLoaded: status.isLoaded,
    isBuffering: status.isBuffering,
    currentTime: Math.round(status.currentTime * 100) / 100,
    duration: Math.round(status.duration * 100) / 100,
    playbackState: status.playbackState,
    timeControlStatus: status.timeControlStatus,
    reasonForWaitingToPlay: status.reasonForWaitingToPlay,
    didJustFinish: status.didJustFinish,
    mediaServicesDidReset: status.mediaServicesDidReset ?? false,
  };
}

/**
 * 様子が変わったかを比べるための文字列。再生の位置（currentTime）は毎回変わるので入れない
 * （変わったときだけ書いて、記録が増えすぎないようにする）
 */
export function playbackStatusKey(status: PlaybackStatusLike): string {
  return [
    status.playing,
    status.isLoaded,
    status.isBuffering,
    status.playbackState,
    status.timeControlStatus,
    status.reasonForWaitingToPlay,
    status.didJustFinish,
  ].join('|');
}

/**
 * 鳴らすように言ったのに、読み込めたまま 0 秒の所で止まっているか（もう一度 play() する）。
 * 2026-11-29 の走行で、2 時間音を出さなかった後の最初の声が、読み込みの前に止められ、そのまま鳴らなかった。
 * 鳴らし直すのは 1 つの声につき 1 回だけ（電話などで音を取られているときに何度も繰り返さない）
 */
export function playbackNeedsRetry(
  status: PlaybackStatusLike,
  playRequested: boolean,
  alreadyRetried: boolean,
): boolean {
  return (
    playRequested &&
    !alreadyRetried &&
    status.isLoaded &&
    !status.playing &&
    !status.didJustFinish &&
    status.timeControlStatus === 'paused' &&
    status.currentTime < 0.05
  );
}
