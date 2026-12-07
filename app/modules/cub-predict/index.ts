// 曲がる所まで何秒かを予測する、小さなニューラルネット（中身は Rust。rust/src/lib.rs）
// 声には使わず、走行の記録に残して、走った後に答えと比べる（tools/ride-review の shadow）
import { requireOptionalNativeModule } from 'expo-modules-core';

type CubPredictNativeModule = {
  load(modelJson: string): boolean;
  isLoaded(): boolean;
  predictSeconds(remainingMeters: number, speedMetersPerSecond: number): number | null;
};

// 入っていないアプリ（このモジュールより前にビルドしたもの）でも案内は止めないよう、無ければ null
const native = requireOptionalNativeModule<CubPredictNativeModule>('CubPredict');

/** モデルの JSON を読み込む。読めたら true（モジュールが無いときも false） */
export function loadPredictModel(modelJson: string): boolean {
  return native?.load(modelJson) ?? false;
}

/** 曲がる所まで何秒か。モデルが無い・遅すぎる・遠すぎるときは null */
export function predictSeconds(remainingMeters: number, speedMetersPerSecond: number): number | null {
  return native?.predictSeconds(remainingMeters, speedMetersPerSecond) ?? null;
}
