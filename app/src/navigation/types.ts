// ナビの型（設計書 2.1）。画面・音声・位置の取得には依存しない

// GPSから届いた位置１回分。緯度・経度・精度・速さ・届いた時刻を持つ
export type LocationReading = {
  latitude: number;
  longitude: number;
  accuracyMeters: number | null; // 水平の精度。iOS の horizontalAccuracy
  speedMetersPerSecond: number | null;
  timestampMilliseconds: number;
};

// 鳴らす声の名前
export type ClipId = string; // 例 "turn-042-far", "common-offroute"

// 曲がる向き。右・左・斜め左・急な右・左に寄る・Uターン・ロータリー・到着など
export type TurnDirection =
  | 'left'
  | 'right'
  | 'slight_left'
  | 'slight_right'
  | 'sharp_left'
  | 'sharp_right'
  | 'keep_left'
  | 'keep_right'
  | 'uturn'
  | 'roundabout'
  | 'arrive';

// ルート上の曲がる所一つ（出発からそこまでの距離・道の線の何番目の点か・向き・道の名前・そこで鳴らす声）
export type Maneuver = {
  id: string; // "turn-042"
  distanceAlongMeters: number; // 出発からこの地点までの道なりの距離
  pointIndex: number; // geometry の何番目の点か
  direction: TurnDirection;
  roadName: string | null;
  /**
   * far は 300m 手前、near は 50m 手前。ahead は前の曲がる所を曲がり終わった後（最初の曲がる所は案内を始めたとき）に、
   * ここまでの距離と向きを言う（「次は、1.5キロ先、左です」）。前の曲がる所から近いときは無い
   */
  clips: { far?: ClipId; near: ClipId; ahead?: ClipId };
};

// ルート全体（全長・道の線・各点までの距離の積み上げ・曲がるところの一覧・どこで作ったか・案内のIDと、実際に鳴らす音声ファイルの対応）
export type Route = {
  schemaVersion: 1;
  name: string;
  totalMeters: number;
  geometry: [number, number][]; // [経度, 緯度]
  cumulativeMeters: number[]; // geometry[i] までの道なりの距離
  maneuvers: Maneuver[];
  /** どこで作ったルートか。computedAt はルートごとに違う値にする（保存した進み具合がどのルートのものかを見分ける） */
  source: { engine: string; osmDate: string; computedAt: string };
  /**
   * 案内の ID（turn-0003-far など）→ 鳴らす声のファイルの ID（joined-far-left など）。並びなら前から順に鳴らす。
   * 無い ID はそのまま鳴らす
   */
  clipAudio?: Record<ClipId, ClipId | ClipId[]>;
};

// ルートをどこまで進んだか
export type ProgressState = {
  segmentIndex: number; // 今いる区間（geometry[segmentIndex] → [segmentIndex + 1]）
  distanceAlongMeters: number; // 出発からの進み。減らない
  acquired: boolean; // 最初の位置合わせが済んだか
};

// ルートから外れているかの段階（on:乗っている・suspect:外れたかも・off:外れた）
export type OffRouteStatus = 'on' | 'suspect' | 'off';

// 外れたかどうかを決めるための数え
export type OffRouteState = {
  status: OffRouteStatus;
  awayCount: number; // 続けて離れていた回数
  backCount: number; // 続けて近かった回数
  lastWarningMilliseconds: number | null;
};

// ナビの今の状態をまとめたもので、ファイルに保存される
export type NavigationState = {
  routeComputedAt: string; // どのルートの状態か。同梱し直したら保存した状態を捨てる
  progress: ProgressState;
  offRoute: OffRouteState;
  playedClipIds: ClipId[]; // 鳴らしたクリップ（同じものを二度鳴らさない）
  lastReadingMilliseconds: number | null;
};

// 位置を一回処理した結果（新しい状態・今鳴らす声の並び・確かめ用の値：ルートまでの距離・次の曲がるところ・残りの距離）
export type NavigationOutput = {
  state: NavigationState;
  clipIds: ClipId[]; // 今鳴らすもの。前から順に再生する
  debug: {
    distanceToRouteMeters: number | null;
    nextManeuverId: string | null;
    remainingMeters: number | null;
  };
};

// 判定に使う閾値
export type NavigationConfiguration = {
  maximumAccuracyMeters: number;
  searchAheadMeters: number;
  readingGapMilliseconds: number;
  offRouteMeters: number;
  onRouteMeters: number;
  offRouteCount: number;
  onRouteCount: number;
  offRouteRepeatMilliseconds: number;
  farAnnouncementMeters: number;
  nearAnnouncementMeters: number;
  nearAnnouncementMinimumMeters: number;
  /** ルートの終わりからまっすぐこの距離に入ったら、到着の案内が鳴っていなくても着いたことにする */
  arrivalMeters: number;
  /** 曲がる所をこれだけ過ぎたら「曲がり終わった」として、次の曲がる所までの距離を言う（ahead） */
  aheadAfterTurnMeters: number;
  /** 曲がり終わってからこれより進んでしまっていたら（位置が途切れたなど）、言う距離がずれるので ahead を鳴らさない */
  aheadWindowMeters: number;
};

// 閾値の根拠は設計書 4章
// 型ではなく、上の型に入れる実際の値
export const DEFAULT_CONFIGURATION: NavigationConfiguration = {
  maximumAccuracyMeters: 50,
  searchAheadMeters: 2000,
  readingGapMilliseconds: 30000,
  offRouteMeters: 50,
  onRouteMeters: 30,
  offRouteCount: 3,
  onRouteCount: 2,
  offRouteRepeatMilliseconds: 60000,
  farAnnouncementMeters: 300,
  nearAnnouncementMeters: 50,
  nearAnnouncementMinimumMeters: 10,
  arrivalMeters: 30,
  aheadAfterTurnMeters: 30,
  aheadWindowMeters: 150,
};

// 型ではなく値
export const COMMON_CLIPS = {
  start: 'common-start',
  offRoute: 'common-offroute',
  onRoute: 'common-onroute',
  arrive: 'common-arrive',
  test: 'common-test',
} as const;
