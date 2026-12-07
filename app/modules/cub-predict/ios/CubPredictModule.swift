import ExpoModulesCore

// Rust の予測のライブラリ（cub_predict.h の関数）を、JS から呼べるようにする
// どれも軽い計算なので、同期の Function にする
public class CubPredictModule: Module {
  public func definition() -> ModuleDefinition {
    Name("CubPredict")

    // モデルの JSON を読み込む。読めたら true。Swift の String は、そのまま C の文字列として渡せる
    Function("load") { (modelJson: String) -> Bool in
      cub_predict_load(modelJson)
    }

    Function("isLoaded") { () -> Bool in
      cub_predict_is_loaded()
    }

    // 曲がる所まで何秒か。予測できないとき（NaN）は nil にして、JS には null で返す
    Function("predictSeconds") { (remainingMeters: Double, speedMetersPerSecond: Double) -> Double? in
      let seconds = cub_predict_seconds(remainingMeters, speedMetersPerSecond)
      return seconds.isNaN ? nil : seconds
    }
  }
}
