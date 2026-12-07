// 予測のライブラリ（rust/src/lib.rs）の、C の形の関数。Swift（CubPredictModule.swift）から呼ぶ
// 中身は ios/CubPredictRust.xcframework（build-rust.sh で作る）
#pragma once
#include <stdbool.h>

// モデルの JSON（Mac の ride-review train が書き出したもの）を読み込む。読めたら true（読めなければ前のモデルのまま）
bool cub_predict_load(const char *model_json);

// モデルを読み込み済みか
bool cub_predict_is_loaded(void);

// 曲がる所まで何秒かを予測する。モデルが無い・学んだ範囲の外（遅い・遠い）なら NaN
double cub_predict_seconds(double remaining_meters, double speed_meters_per_second);
