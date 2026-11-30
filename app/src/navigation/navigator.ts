// 位置1件ごとに呼ぶナビの本体（設計書 4章）。状態を受け取って新しい状態と鳴らすクリップを返す。
// 中で時計を読まない（時刻は reading.timestampMilliseconds を使う）ので、GPX の再生で同じ結果になる

import { distanceMeters, nearestPointOnSegment, type LongitudeLatitude } from './geometry.ts';
import {
  COMMON_CLIPS,
  DEFAULT_CONFIGURATION,
  type ClipId,
  type LocationReading,
  type NavigationConfiguration,
  type NavigationOutput,
  type NavigationState,
  type OffRouteState,
  type ProgressState,
  type Route,
} from './types.ts';

export function initialState(route: Route): NavigationState {
  return {
    routeComputedAt: route.source.computedAt,
    progress: { segmentIndex: 0, distanceAlongMeters: 0, acquired: false },
    offRoute: { status: 'on', awayCount: 0, backCount: 0, lastWarningMilliseconds: null },
    playedClipIds: [],
    lastReadingMilliseconds: null,
  };
}

/**
 * 計算し直した後の状態。走っている途中なので、最初からルートに乗っていることにする。
 * 新しいルートは今いる所から引くが、バイクの通れない道（地図で歩く道になっている道など）にいると、
 * 近くの別の道から始まる。乗るのを待つと、そのルートに近づくまで外れの判定も曲がる所の案内もしなくなるため
 * （2026-11-29 の走行で 46 秒黙った）。「案内を始めます」は鳴らさない
 */
export function stateAfterReroute(route: Route): NavigationState {
  const state = initialState(route);
  return {
    ...state,
    progress: { ...state.progress, acquired: true },
    playedClipIds: [COMMON_CLIPS.start],
  };
}

/**
 * 到着の案内の ID。Valhalla のルートでは到着の曲がる所の near（turn-0010-near など）で、
 * 声のファイル（common-arrive）とは ID が違う
 */
export function arrivalClipId(route: Route): ClipId {
  const arrival = route.maneuvers.filter((maneuver) => maneuver.direction === 'arrive').at(-1);
  return arrival?.clips.near ?? COMMON_CLIPS.arrive;
}

/** 着いたか（到着の案内を出したか） */
export function hasArrived(route: Route, state: NavigationState): boolean {
  return state.playedClipIds.includes(arrivalClipId(route));
}

type NearestOnRoute = { segmentIndex: number; distanceAlongMeters: number; distanceMeters: number };

/** segmentIndex から、道なりで limitMeters までの区間の中で一番近い所 */
export function findNearestOnRoute(
  route: Route,
  point: LongitudeLatitude,
  firstSegment: number,
  limitMeters: number,
): NearestOnRoute | null {
  let nearest: NearestOnRoute | null = null;
  const lastSegment = route.geometry.length - 2;
  for (let segment = firstSegment; segment <= lastSegment; segment++) {
    if (route.cumulativeMeters[segment] > limitMeters) break;
    const result = nearestPointOnSegment(
      point,
      route.geometry[segment],
      route.geometry[segment + 1],
    );
    if (nearest === null || result.distanceMeters < nearest.distanceMeters) {
      const segmentLength = route.cumulativeMeters[segment + 1] - route.cumulativeMeters[segment];
      nearest = {
        segmentIndex: segment,
        distanceAlongMeters: route.cumulativeMeters[segment] + segmentLength * result.fraction,
        distanceMeters: result.distanceMeters,
      };
    }
  }
  return nearest;
}

function progressAt(nearest: NearestOnRoute): ProgressState {
  return {
    segmentIndex: nearest.segmentIndex,
    distanceAlongMeters: nearest.distanceAlongMeters,
    acquired: true,
  };
}

type ProgressSearch = {
  /** ルートから外れている（近くで見つからなければ、ルートの先全体から探す） */
  isOffRoute: boolean;
  /** 位置が長く途切れた後（トンネル・アプリの再起動。その間に何 km 進んだかわからない） */
  afterLongGap: boolean;
};

/**
 * 4.1 進捗。前にしか進まない。ルートから離れている間は進めない（離れた所の最近点へ飛ばないため）。
 * ふだんは今の所から searchAheadMeters 先までを探す。外れている・長く途切れた後で、そこに見つからなければ、
 * ルートの先全体から探す（途切れた間にどれだけ進んでも合わせ直せるように）
 */
export function updateProgress(
  route: Route,
  progress: ProgressState,
  point: LongitudeLatitude,
  search: ProgressSearch,
  configuration: NavigationConfiguration,
): { progress: ProgressState; distanceToRouteMeters: number | null } {
  const isOnRoute = (nearest: NearestOnRoute) =>
    nearest.distanceMeters <= configuration.offRouteMeters;

  if (!progress.acquired) {
    const nearest = findNearestOnRoute(route, point, 0, Infinity);
    if (nearest === null) return { progress: progress, distanceToRouteMeters: null };
    return {
      progress: isOnRoute(nearest) ? progressAt(nearest) : progress,
      distanceToRouteMeters: nearest.distanceMeters,
    };
  }

  let nearest = findNearestOnRoute(
    route,
    point,
    progress.segmentIndex,
    progress.distanceAlongMeters + configuration.searchAheadMeters,
  );
  if ((nearest === null || !isOnRoute(nearest)) && (search.isOffRoute || search.afterLongGap)) {
    const wholeRouteAhead = findNearestOnRoute(route, point, progress.segmentIndex, Infinity);
    if (wholeRouteAhead !== null && isOnRoute(wholeRouteAhead)) nearest = wholeRouteAhead;
  }
  if (nearest === null) return { progress: progress, distanceToRouteMeters: null };

  const movesForward = nearest.distanceAlongMeters >= progress.distanceAlongMeters;
  return {
    progress: isOnRoute(nearest) && movesForward ? progressAt(nearest) : progress,
    distanceToRouteMeters: nearest.distanceMeters,
  };
}

/** 4.2 外れの判定。続けて離れたら警告し、外れたままなら1分ごとに繰り返す */
export function updateOffRoute(
  offRoute: OffRouteState,
  distanceToRouteMeters: number,
  readingMilliseconds: number,
  configuration: NavigationConfiguration,
): { offRoute: OffRouteState; clipIds: ClipId[] } {
  const next = { ...offRoute };
  if (distanceToRouteMeters > configuration.offRouteMeters) {
    next.awayCount += 1;
    next.backCount = 0;
  } else if (distanceToRouteMeters < configuration.onRouteMeters) {
    next.backCount += 1;
    next.awayCount = 0;
  }

  if (next.status !== 'off' && next.awayCount >= configuration.offRouteCount) {
    next.status = 'off';
    next.lastWarningMilliseconds = readingMilliseconds;
    return { offRoute: next, clipIds: [COMMON_CLIPS.offRoute] };
  }
  if (next.status === 'off' && next.backCount >= configuration.onRouteCount) {
    next.status = 'on';
    return { offRoute: next, clipIds: [COMMON_CLIPS.onRoute] };
  }
  if (
    next.status === 'off' &&
    next.lastWarningMilliseconds !== null &&
    readingMilliseconds - next.lastWarningMilliseconds >= configuration.offRouteRepeatMilliseconds
  ) {
    next.lastWarningMilliseconds = readingMilliseconds;
    return { offRoute: next, clipIds: [COMMON_CLIPS.offRoute] };
  }
  if (next.status === 'on' && next.awayCount > 0) next.status = 'suspect';
  if (next.status === 'suspect' && next.awayCount === 0) next.status = 'on';
  return { offRoute: next, clipIds: [] };
}

/** 4.3 案内。次の曲がる地点の手前 300m（far）と 50m（near）、前の曲がる所を曲がり終わった後（ahead）に鳴らす */
export function updateAnnouncements(
  route: Route,
  progress: ProgressState,
  playedClipIds: Set<ClipId>,
  configuration: NavigationConfiguration,
): { clipIds: ClipId[]; nextManeuverId: string | null; remainingMeters: number | null } {
  const maneuver = route.maneuvers.find(
    (candidate) =>
      candidate.distanceAlongMeters >
        progress.distanceAlongMeters - configuration.nearAnnouncementMinimumMeters &&
      !playedClipIds.has(candidate.clips.near),
  );
  if (maneuver === undefined) return { clipIds: [], nextManeuverId: null, remainingMeters: null };

  const remainingMeters = maneuver.distanceAlongMeters - progress.distanceAlongMeters;
  const clipIds: ClipId[] = [];
  // 前の曲がる所を曲がり終わった所（最初の曲がる所はルートの始まり）で、ここまでの距離を言う。
  // 言う距離はその所から測ってあるので、そこから大きく進んでいたら言わない
  const ahead = maneuver.clips.ahead;
  if (ahead !== undefined && !playedClipIds.has(ahead)) {
    const index = route.maneuvers.indexOf(maneuver);
    const aheadFromMeters =
      index === 0
        ? 0
        : route.maneuvers[index - 1].distanceAlongMeters + configuration.aheadAfterTurnMeters;
    if (
      progress.distanceAlongMeters >= aheadFromMeters &&
      progress.distanceAlongMeters <= aheadFromMeters + configuration.aheadWindowMeters
    ) {
      clipIds.push(ahead);
    }
  }
  const far = maneuver.clips.far;
  if (
    far !== undefined &&
    !playedClipIds.has(far) &&
    remainingMeters <= configuration.farAnnouncementMeters &&
    remainingMeters > configuration.nearAnnouncementMeters * 2
  ) {
    clipIds.push(far);
  }
  if (remainingMeters <= configuration.nearAnnouncementMeters) {
    clipIds.push(maneuver.clips.near);
  }
  return { clipIds: clipIds, nextManeuverId: maneuver.id, remainingMeters: remainingMeters };
}

export function step(
  route: Route,
  state: NavigationState,
  reading: LocationReading,
  configurationOverrides: Partial<NavigationConfiguration> = {},
): NavigationOutput {
  const configuration = { ...DEFAULT_CONFIGURATION, ...configurationOverrides };
  const emptyDebug = { distanceToRouteMeters: null, nextManeuverId: null, remainingMeters: null };

  // 精度の悪い位置は使わない（トンネル・ビルの谷間）
  if (
    reading.accuracyMeters !== null &&
    reading.accuracyMeters > configuration.maximumAccuracyMeters
  ) {
    return { state: state, clipIds: [], debug: emptyDebug };
  }

  const point: LongitudeLatitude = [reading.longitude, reading.latitude];
  const wasAcquired = state.progress.acquired;
  const afterLongGap =
    state.lastReadingMilliseconds !== null &&
    reading.timestampMilliseconds - state.lastReadingMilliseconds >=
      configuration.readingGapMilliseconds;
  const progressResult = updateProgress(
    route,
    state.progress,
    point,
    { isOffRoute: state.offRoute.status === 'off', afterLongGap: afterLongGap },
    configuration,
  );
  const distanceToRouteMeters = progressResult.distanceToRouteMeters;

  const clipIds: ClipId[] = [];
  const playedClipIds = new Set(state.playedClipIds);
  let offRoute = state.offRoute;

  if (!wasAcquired && progressResult.progress.acquired && !playedClipIds.has(COMMON_CLIPS.start)) {
    clipIds.push(COMMON_CLIPS.start);
  }

  // まだルートに乗っていない間（出発前・再起動の直後）と、着いた後は外れの警告をしない
  const arrivalClip = arrivalClipId(route);
  const arrivedBefore = playedClipIds.has(arrivalClip);
  if (progressResult.progress.acquired && !arrivedBefore && distanceToRouteMeters !== null) {
    const offRouteResult = updateOffRoute(
      offRoute,
      distanceToRouteMeters,
      reading.timestampMilliseconds,
      configuration,
    );
    offRoute = offRouteResult.offRoute;
    clipIds.push(...offRouteResult.clipIds);
  }

  let debug: NavigationOutput['debug'] = {
    ...emptyDebug,
    distanceToRouteMeters: distanceToRouteMeters,
  };
  if (progressResult.progress.acquired && offRoute.status !== 'off') {
    const announcement = updateAnnouncements(
      route,
      progressResult.progress,
      playedClipIds,
      configuration,
    );
    clipIds.push(...announcement.clipIds);
    debug = {
      ...debug,
      nextManeuverId: announcement.nextManeuverId,
      remainingMeters: announcement.remainingMeters,
    };
  }

  // 4.4 到着。ルートの終わりの近くまで来たら、外れている・終わりの手前で止まった等で到着の案内が
  // 鳴っていなくても着いたことにする（違う道から入った・位置が途切れた。Issue #17）
  const routeEnd = route.geometry.at(-1);
  if (
    !arrivedBefore &&
    !clipIds.includes(arrivalClip) &&
    routeEnd !== undefined &&
    distanceMeters(point, routeEnd) <= configuration.arrivalMeters
  ) {
    clipIds.push(arrivalClip);
  }

  // 繰り返す警告（offroute・onroute）は記録しない。曲がる案内・開始は一度だけ
  for (const clipId of clipIds) {
    if (clipId !== COMMON_CLIPS.offRoute && clipId !== COMMON_CLIPS.onRoute)
      playedClipIds.add(clipId);
  }

  return {
    state: {
      routeComputedAt: state.routeComputedAt,
      progress: progressResult.progress,
      offRoute: offRoute,
      playedClipIds: [...playedClipIds],
      lastReadingMilliseconds: reading.timestampMilliseconds,
    },
    clipIds: clipIds,
    debug: debug,
  };
}
