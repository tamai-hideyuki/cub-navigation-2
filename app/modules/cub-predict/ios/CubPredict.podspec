# 曲がる所まで何秒かを当てる、小さなニューラルネット（Rust）を包むモジュール
# Rust のビルドは build-rust.sh でしておき、ここではできた xcframework をつなぐだけ
Pod::Spec.new do |s|
  s.name           = 'CubPredict'
  s.version        = '0.1.0'
  s.summary        = '曲がる所まで何秒かを予測する（Rust）'
  s.license        = 'MIT'
  s.author         = 'cub-navigation-2'
  s.homepage       = 'https://github.com/tamai-hideyuki/cub-navigation-2'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  # cub_predict.h は公開ヘッダーになり、同じモジュールの Swift から関数が見える
  s.source_files = '*.{h,swift}'
  s.vendored_frameworks = 'CubPredictRust.xcframework'
end
