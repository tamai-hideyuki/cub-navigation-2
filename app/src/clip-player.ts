// 案内を順に鳴らす（設計書 2.3 の ClipPlayer）。鳴らしている間に来たものは後ろに並べる。
// 音声モードは PoC 1 で確かめたもの: バックグラウンドで鳴らし、他のアプリの音楽を小さくする（duckOthers）
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';

import { CLIP_ASSETS } from './clip-assets';
import { ClipQueue, DEFAULT_CLIP_QUEUE_OPTIONS } from './clip-queue';
import { playbackNeedsRetry, playbackStatusKey, playbackStatusRecord } from './clip-status';
import { writeLog, writeTripLog } from './log';

let player: AudioPlayer | null = null;
let audioModeReady = false;
let currentClipId: string | null = null;
/** 最後に記録した再生の様子（変わったときだけ書く） */
let lastStatusKey: string | null = null;
/** 今の声を鳴らすように言ってあるか（鳴り終わった・打ち切ったら false） */
let playRequested = false;
/** 今の声を、もう鳴らし直したか */
let playRetried = false;

/** 音の設定をする。refresh なら、済んでいてもし直す（走り始めるとき。Issue #8） */
export async function prepareAudio(options: { refresh?: boolean } = {}): Promise<void> {
  if (audioModeReady && !options.refresh) return;
  await setAudioModeAsync({
    playsInSilentMode: true,
    shouldPlayInBackground: true,
    interruptionMode: 'duckOthers',
  });
  audioModeReady = true;
}

function startPlayback(clipId: string): 'started' | 'skipped' {
  const asset = CLIP_ASSETS[clipId];
  if (asset === undefined) {
    writeLog('clip-missing', { clipId: clipId });
    return 'skipped';
  }
  try {
    const replaced = player !== null;
    if (player === null) {
      player = createAudioPlayer(asset);
      player.addListener('playbackStatusUpdate', (status) => {
        // 再生の様子が変わったら残す（鳴り始めた・止まった・読み込めた など。Issue #8）
        const key = playbackStatusKey(status);
        if (key !== lastStatusKey) {
          lastStatusKey = key;
          writeTripLog('clip-status', { clipId: currentClipId, ...playbackStatusRecord(status) });
        }
        if (playbackNeedsRetry(status, playRequested, playRetried)) {
          // 読み込めたのに止まったまま。もう一度だけ鳴らす（Issue #8）
          playRetried = true;
          writeLog('clip-retry', { clipId: currentClipId, ...playbackStatusRecord(status) });
          player?.play();
        }
        if (status.didJustFinish) {
          playRequested = false;
          // つなぎ目の間（鳴り終わり → 次の鳴り始め）を記録から測れるように、鳴り終わりも残す（PoC 6）
          writeLog('clip-finish', { clipId: currentClipId });
          queue.finished();
        }
      });
    } else {
      player.replace(asset);
    }
    currentClipId = clipId;
    lastStatusKey = null; // 声が変わったら、次の様子は必ず残す
    playRequested = true;
    playRetried = false;
    player.play();
    writeLog('clip-play', { clipId: clipId, replaced: replaced });
    return 'started';
  } catch (error) {
    writeLog('clip-error', { clipId: clipId, message: String(error) });
    return 'skipped';
  }
}

const queue = new ClipQueue(
  startPlayback,
  {
    now: () => Date.now(),
    setTimeout: (callback, milliseconds) => setTimeout(callback, milliseconds),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  },
  {
    ...DEFAULT_CLIP_QUEUE_OPTIONS,
    onDropped: (clipId, reason) => {
      // 打ち切ったときは、その時の再生の様子も残す（鳴っていたのか、止まっていたのか。Issue #8）
      const status =
        reason === 'timeout' && player ? playbackStatusRecord(player.currentStatus) : {};
      writeLog('clip-dropped', { clipId: clipId, reason: reason, ...status });
      if (reason === 'timeout') {
        playRequested = false; // 止めた後の「止まっている」を、鳴らし直しの合図にしない
        player?.pause(); // 詰まった再生を止めてから次へ
      }
    },
  },
);

export async function enqueueClips(clipIds: string[]): Promise<void> {
  if (clipIds.length === 0) return;
  await prepareAudio();
  queue.enqueue(clipIds);
}
