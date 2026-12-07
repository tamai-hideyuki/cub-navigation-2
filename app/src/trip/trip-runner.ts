// 走行（目的地までの1回の案内）を動かす（設計書 1 章の「位置のタスク」と 3 章のリルート）。
// 位置が来るたびにナビの本体を進め、声を鳴らし、外れが確かになったら現在地から計算し直す。
// ルートと進み具合はファイルに残す（アプリが落ちても、開き直せば続きから案内する）。
// index.ts の一番上で読む（バックグラウンドで起こされたとき、画面より先にタスクが定義されている必要があるため）
import { File, Paths } from 'expo-file-system';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { AppState, Platform } from 'react-native';

import {
  isOpen,
  memoryFootprintMegabytes,
  openTiles,
  route as routeOnDevice,
} from '../../modules/cub-routing';
import {
  addBackgroundLocationSessionListener,
  startBackgroundLocationSession,
  stopBackgroundLocationSession,
} from '../../modules/cub-routing/background-location-session';
import { loadPredictModel, predictSeconds } from '../../modules/cub-predict';
import { enqueueClips, prepareAudio } from '../clip-player';
import { installedOsmDate, readInstalledData } from '../data/manifest';
import { toLocationReading } from '../location-reading';
import { closeTripLog, isTripLogOpen, openTripLog, writeLog, writeTripLog } from '../log';
import { hasArrived, initialState, step } from '../navigation/navigator';
import {
  DEFAULT_REROUTE_CONFIGURATION,
  EMPTY_REROUTE_HISTORY,
  shouldReroute,
  type RerouteHistory,
} from '../navigation/reroute-policy';
import { isNavigationState } from '../navigation/saved-state';
import {
  DEFAULT_CONFIGURATION,
  type LocationReading,
  type NavigationState,
  type Route,
} from '../navigation/types';
import { buildRouteRequest, summarizeRouteResponse, type Coordinate } from '../routing/request';
import { audioClipIds, routeFromValhalla } from '../routing/route-from-valhalla';
import {
  navigationRecord,
  routeRecord,
  routeStartOffsetMeters,
  TRIP_LOG_SCHEMA_VERSION,
  tripLogFileName,
} from './trip-log-format';
import {
  rerouteDiscardReason,
  rerouteResultApplies,
  rerouteClipIds,
  tripAfterReroute,
  tripAfterRerouteFailure,
} from './trip-reroute';

export const TRIP_TASK_NAME = 'cub-navigation-2-trip';

/** 端末の中のタイル（Mac から tools/install-data.sh で写す。設計書 9 章） */
export const TILE_EXTRACT_FILE = new File(Paths.document, 'valhalla_tiles.tar');
const ROUTE_FILE = new File(Paths.document, 'trip-route.json');
/** 曲がる所まで何秒かを予測するモデル（Mac の tools/ride-review の train で作り、tools/install-data.sh で写す） */
const PREDICT_MODEL_FILE = new File(Paths.document, 'predict-model.json');
const STATE_FILE = new File(Paths.document, 'trip-state.json');

/** 着いてからこの時間たったら、位置の取得を止める（電池のため）。画面は「着きました」のまま */
const STOP_AFTER_ARRIVAL_MILLISECONDS = 120_000;

export type PlannedRoute = {
  route: Route;
  totalSeconds: number;
  /** Valhalla に渡した要求と、答えそのもの（走行ごとの記録に残す） */
  request: ReturnType<typeof buildRouteRequest>;
  response: unknown;
  milliseconds: number;
};

export type Trip = {
  destination: Coordinate;
  /** 名前で探して決めたときの目的地の名前（地図を長押しして決めたときは null。Issue #16） */
  destinationName: string | null;
  route: Route;
  /** Valhalla の見込みの時間（秒）。残りの時間はこれを残りの距離で割り振る */
  totalSeconds: number;
  state: NavigationState;
  reroute: RerouteHistory;
  rerouteCount: number;
  arrived: boolean;
  arrivedAtMilliseconds: number | null;
  /** 最後に計算し直せなかったとき true（画面の帯を赤にする） */
  lastRerouteFailed: boolean;
  /** 走行ごとの記録のファイル名（Documents/logs/ の中。設計書 3.1） */
  logFileName: string | null;
  /** 案内の声を消している（ナビの判断と記録は続ける。Issue #15） */
  voiceMuted: boolean;
};

/** ルートが見つからない（行けない・範囲の外）。Valhalla の 442 など */
export class NoRouteError extends Error {}

let trip: Trip | null = null;
/** 走行を始めた・止めた・ファイルから戻した回数。計算し直しの最中に走行が変わったかを見分ける */
let tripSerial = 0;
let routeCounter = 0;
let busy = false;
/** 走行の途中で地図が新しくなった（Mac から写し直した）。次の位置で計算し直す */
let mapChanged = false;

async function ensureTilesOpen(): Promise<void> {
  if (isOpen()) return;
  if (!TILE_EXTRACT_FILE.exists)
    throw new Error('ルート用のタイルが無い（Documents/valhalla_tiles.tar）');
  await openTiles(decodeURIComponent(TILE_EXTRACT_FILE.uri.replace('file://', '')));
}

/** origin から destination までのルートを、端末の中で計算する */
export async function planRoute(
  origin: Coordinate,
  destination: Coordinate,
  headingDegrees: number | null = null,
): Promise<PlannedRoute> {
  await ensureTilesOpen();
  const request = buildRouteRequest(origin, destination, { headingDegrees });
  let result;
  try {
    result = await routeOnDevice(request);
  } catch (error) {
    const message = String(error);
    if (/442|No path|No suitable edges|outside/i.test(message)) throw new NoRouteError(message);
    throw error;
  }
  routeCounter++;
  const route = routeFromValhalla(result.response, '目的地まで', {
    engine: 'valhalla',
    osmDate: installedOsmDate(),
    computedAt: `${new Date().toISOString()}#${routeCounter}`,
  });
  writeLog('route-planned', {
    kilometers: Math.round(route.totalMeters / 100) / 10,
    maneuvers: route.maneuvers.length,
    milliseconds: Math.round(result.milliseconds),
  });
  return {
    route,
    totalSeconds: summarizeRouteResponse(result.response).minutes * 60,
    request,
    response: result.response,
    milliseconds: result.milliseconds,
  };
}

function saveRoute(): void {
  if (!trip) return;
  try {
    if (!ROUTE_FILE.exists) ROUTE_FILE.create();
    ROUTE_FILE.write(
      JSON.stringify({
        destination: trip.destination,
        destinationName: trip.destinationName,
        route: trip.route,
        totalSeconds: trip.totalSeconds,
        logFileName: trip.logFileName,
      }),
    );
  } catch (error) {
    writeLog('trip-route-write-error', { message: String(error) });
  }
}

function saveState(): void {
  if (!trip) return;
  try {
    if (!STATE_FILE.exists) STATE_FILE.create();
    STATE_FILE.write(
      JSON.stringify({
        state: trip.state,
        reroute: trip.reroute,
        rerouteCount: trip.rerouteCount,
        arrived: trip.arrived,
        arrivedAtMilliseconds: trip.arrivedAtMilliseconds,
        lastRerouteFailed: trip.lastRerouteFailed,
        voiceMuted: trip.voiceMuted,
      }),
    );
  } catch (error) {
    writeLog('trip-state-write-error', { message: String(error) });
  }
}

/** アプリが起こし直されたとき、ファイルから走行を戻す */
function loadTrip(): Trip | null {
  if (trip) return trip;
  try {
    if (!ROUTE_FILE.exists) return null;
    const saved = JSON.parse(ROUTE_FILE.textSync());
    const route: Route = saved.route;
    let state = initialState(route);
    let rest: Partial<Trip> = {};
    if (STATE_FILE.exists) {
      const savedState = JSON.parse(STATE_FILE.textSync());
      if (
        isNavigationState(savedState.state) &&
        savedState.state.routeComputedAt === route.source.computedAt
      ) {
        state = savedState.state;
        rest = savedState;
      }
    }
    tripSerial++;
    trip = {
      destination: saved.destination,
      destinationName: typeof saved.destinationName === 'string' ? saved.destinationName : null,
      route,
      totalSeconds: saved.totalSeconds,
      state,
      reroute: rest.reroute ?? EMPTY_REROUTE_HISTORY,
      rerouteCount: rest.rerouteCount ?? 0,
      arrived: rest.arrived ?? false,
      arrivedAtMilliseconds: rest.arrivedAtMilliseconds ?? null,
      lastRerouteFailed: rest.lastRerouteFailed ?? false,
      logFileName: typeof saved.logFileName === 'string' ? saved.logFileName : null,
      voiceMuted: rest.voiceMuted === true,
    };
    if (trip.logFileName !== null && !isTripLogOpen()) {
      openTripLog(trip.logFileName);
      writeTripLog('trip-log-reopen', { arrived: trip.arrived, appState: AppState.currentState });
    }
    // 保存したルートが前の地図で引いたものなら、新しい地図で引き直す（設計書 9.3）
    mapChanged =
      !trip.arrived &&
      route.source.engine === 'valhalla' &&
      route.source.osmDate !== installedOsmDate();
    if (mapChanged) writeLog('trip-map-changed', { routeOsmDate: route.source.osmDate });
    return trip;
  } catch (error) {
    writeLog('trip-read-error', { message: String(error) });
    return null;
  }
}

async function reroute(reading: LocationReading, headingDegrees: number | null): Promise<void> {
  if (!trip) return;
  // 計算している間に「停止」された・別の走行になったら、答えは捨てる（Issue #18）
  const serialBefore = tripSerial;
  const started = Date.now();
  writeTripLog('reroute-request', {
    origin: { longitude: reading.longitude, latitude: reading.latitude },
    headingDegrees,
    readingTimestamp: reading.timestampMilliseconds,
    offRoute: trip.state.offRoute,
    progress: trip.state.progress,
    previousRouteComputedAt: trip.route.source.computedAt,
  });
  // try で包むのはルートの計算だけ。計算できた後の失敗（声の準備など）を「計算し直せなかった」にしない
  let planned: PlannedRoute;
  try {
    planned = await planRoute(
      { longitude: reading.longitude, latitude: reading.latitude },
      trip.destination,
      headingDegrees,
    );
  } catch (error) {
    if (!rerouteResultApplies(serialBefore, tripSerial, trip)) {
      writeLog('reroute-discarded', {
        reason: rerouteDiscardReason(trip),
        message: String(error),
      });
      return;
    }
    trip = tripAfterRerouteFailure(trip, reading.timestampMilliseconds);
    writeLog('reroute-error', { message: String(error), appState: AppState.currentState });
    await announce(['common-no-route']);
    return;
  }
  if (!rerouteResultApplies(serialBefore, tripSerial, trip)) {
    writeLog('reroute-discarded', { reason: rerouteDiscardReason(trip) });
    return;
  }
  trip = tripAfterReroute(trip, planned, reading.timestampMilliseconds);
  saveRoute();
  logRoute('reroute', planned, {
    longitude: reading.longitude,
    latitude: reading.latitude,
  });
  const clipIds = rerouteClipIds(planned.route);
  writeLog('reroute', {
    milliseconds: Date.now() - started,
    count: trip.rerouteCount,
    appState: AppState.currentState,
    reroutedClipSkipped: clipIds.length === 0,
  });
  await announce(clipIds);
}

/** 声を鳴らす。消しているときは鳴らさず、鳴らさなかったことを記録に残す */
async function announce(clipIds: string[]): Promise<void> {
  if (clipIds.length === 0) return;
  if (trip?.voiceMuted) {
    writeLog('clip-muted', { clipIds });
    return;
  }
  await enqueueClips(clipIds);
}

/** 案内の声を消す・出す（走行中の画面のボタン） */
export function setVoiceMuted(muted: boolean): void {
  if (!trip || trip.voiceMuted === muted) return;
  trip = { ...trip, voiceMuted: muted };
  saveState();
  writeTripLog('voice-muted', { muted });
}

async function handleLocations(locations: Location.LocationObject[]): Promise<void> {
  const current = loadTrip();
  const receivedAt = Date.now();
  // 位置の束が届いた時刻と、中の位置の時刻の差で、iOS がまとめて遅れて渡していないかが分かる
  writeTripLog('locations', {
    count: locations.length,
    firstTimestamp: locations[0]?.timestamp ?? null,
    lastTimestamp: locations.at(-1)?.timestamp ?? null,
    delayMilliseconds: locations.length > 0 ? receivedAt - locations.at(-1)!.timestamp : null,
    dropped: !current ? 'no-trip' : busy ? 'busy' : null,
    appState: AppState.currentState,
    memoryMegabytes: Math.round(memoryFootprintMegabytes()),
  });
  if (!current || busy) {
    // 使わない位置も、届いたものは残す
    for (const location of locations)
      writeTripLog('location', { ...rawLocation(location), dropped: true });
    return;
  }
  busy = true;
  try {
    for (const location of locations) {
      if (!trip) break;
      const reading = toLocationReading(location);
      const before = trip.state;
      const output = step(trip.route, trip.state, reading);
      writeTripLog('location', {
        ...rawLocation(location),
        navigation: navigationRecord(before, output),
        predictedSeconds: shadowPredictedSeconds(
          output.debug.remainingMeters,
          reading.speedMetersPerSecond,
        ),
      });
      const audio = audioClipIds(trip.route, output.clipIds);
      // 声が鳴ったかではなく、ナビの本体の判断で決める（目的地の近くまで来たら着いたことにする。Issue #17）
      const justArrived = !trip.arrived && hasArrived(trip.route, output.state);
      trip = {
        ...trip,
        state: output.state,
        arrived: trip.arrived || justArrived,
        arrivedAtMilliseconds: justArrived
          ? reading.timestampMilliseconds
          : trip.arrivedAtMilliseconds,
      };
      if (audio.length > 0) {
        writeLog('announce', {
          clipIds: audio,
          nextManeuverId: output.debug.nextManeuverId,
          appState: AppState.currentState,
        });
        await announce(audio);
        if (!trip) break; // 鳴らす準備の間に「停止」された
      }
      if (
        trip.arrivedAtMilliseconds !== null &&
        reading.timestampMilliseconds - trip.arrivedAtMilliseconds >=
          STOP_AFTER_ARRIVAL_MILLISECONDS
      ) {
        await stopLocationUpdates();
        stopHeadingLog();
        writeLog('trip-location-stopped-after-arrival');
        break;
      }
      if (
        mapChanged ||
        shouldReroute(trip.state, trip.reroute, reading.timestampMilliseconds, trip.arrived)
      ) {
        mapChanged = false;
        const heading = location.coords.heading;
        await reroute(reading, heading !== null && heading >= 0 ? heading : null);
      }
    }
    saveState();
  } finally {
    busy = false;
  }
}

/** iOS から届いた位置の、すべての項目（加工しない） */
function rawLocation(location: Location.LocationObject): Record<string, unknown> {
  return { timestamp: location.timestamp, mocked: location.mocked ?? null, ...location.coords };
}

/** 引いたルートを、Valhalla の要求と答えごと走行ごとの記録に残す */
function logRoute(reason: 'start' | 'reroute', planned: PlannedRoute, origin: Coordinate): void {
  writeTripLog('route', {
    reason,
    route: routeRecord(planned.route),
    startOffsetMeters: routeStartOffsetMeters(origin, planned.route),
    firstManeuver: planned.route.maneuvers[0]
      ? {
          id: planned.route.maneuvers[0].id,
          distanceAlongMeters: planned.route.maneuvers[0].distanceAlongMeters,
          direction: planned.route.maneuvers[0].direction,
        }
      : null,
    milliseconds: Math.round(planned.milliseconds),
    request: planned.request,
    response: planned.response,
  });
}

// 画面を付けた・消した（AppState）。位置の束の appState と合わせて、いつ画面が消えていたかが分かる
AppState.addEventListener('change', (state) => writeTripLog('app-state', { state }));

// 方位磁針の向き（進む向き heading とは別）。動いていないときの向きや、heading のずれを後で比べるため
let headingSubscription: Location.LocationSubscription | null = null;
let lastHeadingLogMilliseconds = 0;

async function startHeadingLog(): Promise<void> {
  if (headingSubscription !== null) return;
  try {
    headingSubscription = await Location.watchHeadingAsync((heading) => {
      const now = Date.now();
      if (now - lastHeadingLogMilliseconds < 1000) return; // 1秒に1件まで
      lastHeadingLogMilliseconds = now;
      writeTripLog('compass', { ...heading, appState: AppState.currentState });
    });
  } catch (error) {
    writeTripLog('compass-error', { message: String(error) });
  }
}

function stopHeadingLog(): void {
  headingSubscription?.remove();
  headingSubscription = null;
}

// 画面を消している間も位置を受け取り続けるための宣言（iOS 17 から。設計書 3.4）。
// 2026-11-30 の帰りの走行で、画面を消すと約 50 秒で位置が止まり、5 分ごとにしか届かなかったため
async function startBackgroundSession(reason: 'start' | 'resume' | 'launch'): Promise<void> {
  try {
    const result = await startBackgroundLocationSession();
    if (result !== 'already') {
      writeLog('background-session', { reason, result, appState: AppState.currentState });
    }
  } catch (error) {
    writeLog('background-session-error', { message: String(error) });
  }
}

async function stopBackgroundSession(): Promise<void> {
  try {
    if (await stopBackgroundLocationSession()) writeLog('background-session-stop');
  } catch (error) {
    writeLog('background-session-error', { message: String(error) });
  }
}

// iOS が宣言を止める・止めないと判断したら残す（iOS 18 から）。位置が止まった理由を後で調べるため
addBackgroundLocationSessionListener((diagnostic) =>
  writeLog('background-session-diagnostic', { ...diagnostic, appState: AppState.currentState }),
);

TaskManager.defineTask<{ locations: Location.LocationObject[] }>(
  TRIP_TASK_NAME,
  async ({ data, error }) => {
    if (error) {
      writeLog('trip-task-error', { message: error.message });
      return;
    }
    if (data?.locations?.length) await handleLocations(data.locations);
  },
);

/** 案内を始める。ルートは planRoute で引いたもの */
export async function startTrip(
  destination: Coordinate,
  destinationName: string | null,
  planned: PlannedRoute,
): Promise<void> {
  const foreground = await Location.requestForegroundPermissionsAsync();
  if (foreground.status !== 'granted') throw new Error('位置の許可が無い');
  const background = await Location.requestBackgroundPermissionsAsync();
  if (
    background.status !== 'granted' &&
    (await Location.getBackgroundPermissionsAsync()).status !== 'granted'
  ) {
    throw new Error('位置の許可を「常に」にする（画面ロック中も案内するため）');
  }
  // 前の走行から長く音を出していないと、最初の声が鳴らないことがあったので、音の設定をし直す（Issue #8）
  await prepareAudio({ refresh: true });
  predictModelTried = false; // 走行の間にモデルを写し直していたら、新しい方を読む
  tripSerial++;
  trip = {
    destination,
    destinationName,
    route: planned.route,
    totalSeconds: planned.totalSeconds,
    state: initialState(planned.route),
    reroute: EMPTY_REROUTE_HISTORY,
    rerouteCount: 0,
    arrived: false,
    arrivedAtMilliseconds: null,
    lastRerouteFailed: false,
    logFileName: tripLogFileName(new Date()),
    voiceMuted: false,
  };
  openTripLog(trip.logFileName!);
  writeTripLog('trip-log-start', {
    schemaVersion: TRIP_LOG_SCHEMA_VERSION,
    destination,
    destinationName,
    platform: { os: Platform.OS, version: Platform.Version, constants: Platform.constants },
    installedData: readInstalledData().manifest,
    permissions: {
      foreground: await Location.getForegroundPermissionsAsync(),
      background: await Location.getBackgroundPermissionsAsync(),
    },
    navigationConfiguration: DEFAULT_CONFIGURATION,
    rerouteConfiguration: DEFAULT_REROUTE_CONFIGURATION,
    stopAfterArrivalMilliseconds: STOP_AFTER_ARRIVAL_MILLISECONDS,
    memoryMegabytes: Math.round(memoryFootprintMegabytes()),
  });
  const origin = planned.request.locations[0];
  logRoute('start', planned, { longitude: origin.lon, latitude: origin.lat });
  saveRoute();
  saveState();
  await startLocationUpdates('start');
  await startHeadingLog();
  writeLog('trip-start', { kilometers: Math.round(planned.route.totalMeters / 100) / 10 });
}

let predictModelTried = false;

/** 予測のモデルを一度だけ読み込む（バックグラウンドで起こされたときも、最初の位置で読む） */
function ensurePredictModel(): void {
  if (predictModelTried) return;
  predictModelTried = true;
  try {
    if (!PREDICT_MODEL_FILE.exists) {
      writeLog('predict-model', { loaded: false, reason: 'no-file' });
      return;
    }
    writeLog('predict-model', { loaded: loadPredictModel(PREDICT_MODEL_FILE.textSync()) });
  } catch (error) {
    writeLog('predict-model', { loaded: false, reason: String(error) });
  }
}

/**
 * 曲がる所まで何秒かの予測。声には使わず、記録に残して走った後に答えと比べる（tools/ride-review の shadow）。
 * 予測できないとき（モデルが無い・遅すぎる・遠すぎる）や失敗したときは null で、案内は止めない
 */
function shadowPredictedSeconds(
  remainingMeters: number | null,
  speedMetersPerSecond: number | null,
): number | null {
  if (remainingMeters === null || speedMetersPerSecond === null) return null;
  ensurePredictModel();
  try {
    return predictSeconds(remainingMeters, speedMetersPerSecond);
  } catch {
    return null;
  }
}

async function startLocationUpdates(reason: 'start' | 'resume'): Promise<void> {
  // 宣言は、位置の受け取りより先に始める
  await startBackgroundSession(reason);
  await Location.startLocationUpdatesAsync(TRIP_TASK_NAME, {
    accuracy: Location.Accuracy.BestForNavigation,
    activityType: Location.ActivityType.AutomotiveNavigation,
    pausesUpdatesAutomatically: false,
    showsBackgroundLocationIndicator: true,
    distanceInterval: 0,
  });
}

/**
 * アプリを開き直したとき、走行の途中なら位置の取得を始め直す。
 * アプリを上に払って終わらせると、iOS が位置の取得を止めることがあるため
 */
export async function resumeTripIfNeeded(): Promise<void> {
  const current = loadTrip();
  if (!current || current.arrived) return;
  if (await Location.hasStartedLocationUpdatesAsync(TRIP_TASK_NAME)) return;
  await prepareAudio({ refresh: true });
  await startLocationUpdates('resume');
  await startHeadingLog();
  writeLog('trip-resume');
}

async function stopLocationUpdates(): Promise<void> {
  if (await Location.hasStartedLocationUpdatesAsync(TRIP_TASK_NAME)) {
    await Location.stopLocationUpdatesAsync(TRIP_TASK_NAME);
  }
  await stopBackgroundSession();
}

export async function stopTrip(): Promise<void> {
  await stopLocationUpdates();
  stopHeadingLog();
  tripSerial++;
  trip = null;
  for (const file of [ROUTE_FILE, STATE_FILE]) {
    try {
      if (file.exists) file.delete();
    } catch {
      // 消せなくても次の startTrip で上書きする
    }
  }
  writeLog('trip-stop');
  closeTripLog();
}

/** 画面に出すための、今の走行（無ければ null） */
export function currentTrip(): Trip | null {
  return loadTrip();
}

/** 走行の記録があるか（アプリを開き直したときに、走行中の画面に戻すため。着いた後も「停止」を押すまでは戻す） */
export async function isTripRunning(): Promise<boolean> {
  return loadTrip() !== null;
}

// iOS がアプリを裏で起こし直したとき、走行の途中なら宣言をすぐに作り直す（すぐでないと宣言が終わる）。
// 着いた後は、位置の受け取りを止めているので作り直さない
if (loadTrip()?.arrived === false) startBackgroundSession('launch');
