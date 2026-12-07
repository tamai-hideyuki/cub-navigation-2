#!/bin/bash
# 予測のライブラリ（rust/）を iPhone 用とシミュレーター用にビルドし、ios/CubPredictRust.xcframework にまとめる
# Xcode はこの xcframework をつなぐだけで、Rust はビルドしない。Rust を変えたら、これを動かしてからアプリをビルドする
# （tools/install-iphone.sh は毎回動かす。変わっていなければ数秒で終わる）
#
# 使い方: app/modules/cub-predict/build-rust.sh
#   前提: rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios
set -euo pipefail
cd "$(dirname "$0")"
MODULE="$(pwd)"
OUTPUT="$MODULE/ios/CubPredictRust.xcframework"

fail() { echo "[build-rust] 止めた: $*" >&2; exit 1; }
command -v cargo > /dev/null || fail "cargo が無い（rustup を入れて、PATH を通す）"

# アプリの podspec と同じ、いちばん古い iOS の版に合わせる（合わないとリンクで警告が出る）
export IPHONEOS_DEPLOYMENT_TARGET=16.4

cd "$MODULE/rust"
# シミュレーターは、Release などでは Intel の Mac 用（x86_64）も一緒にビルドされるので、両方作る
for target in aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios; do
  cargo build --release --target "$target" --lib 2> "$MODULE/build-rust.log" \
    || { tail -20 "$MODULE/build-rust.log" >&2; fail "$target のビルドに失敗した（rustup target add $target が要るかも）"; }
done

# シミュレーター用の 2 つ（arm64 と x86_64）は、lipo で 1 つのファイルにまとめる
mkdir -p target/ios-simulator
lipo -create \
  target/aarch64-apple-ios-sim/release/libcub_predict.a \
  target/x86_64-apple-ios/release/libcub_predict.a \
  -output target/ios-simulator/libcub_predict.a

# 同じ arm64 でも iPhone とシミュレーターは別物なので、lipo でまとめず xcframework にする
rm -rf "$OUTPUT"
xcodebuild -create-xcframework \
  -library target/aarch64-apple-ios/release/libcub_predict.a \
  -library target/ios-simulator/libcub_predict.a \
  -output "$OUTPUT" > /dev/null
echo "[build-rust] ios/CubPredictRust.xcframework を作った"
