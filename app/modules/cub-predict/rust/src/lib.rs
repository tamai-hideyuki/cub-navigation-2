//! 曲がる所まであと何秒かを当てる、小さなニューラルネット（中間の層が 1 つ）
//!
//! - 学ぶのは Mac の tools/ride-review（train コマンド）。学んだ重みは JSON にして、tools/install-data.sh で iPhone に写す
//! - 予測（前向きの計算）はここにだけ書き、Mac と iPhone で同じコードを使う
//! - iPhone からは、下の方の extern "C" の関数を Swift が呼ぶ（modules/cub-predict/ios）

use std::ffi::{CStr, c_char};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

/// これより遅い点（止まっている・歩くほど）は、学ばないし予測もしない（m/s。3.6 km/h）
/// 止まっている間は、いつ動き出すかが位置と速さからは分からず、答えが数百秒にもなるため
pub const MINIMUM_SPEED: f64 = 1.0;
/// これより遠い曲がる所は、学ばないし予測もしない（m）
pub const MAXIMUM_REMAINING_METERS: f64 = 1000.0;
/// ネットに入れる数の数
pub const INPUT_COUNT: usize = 3;

/// 予測できる点か（速さと残りの距離が、学んだ範囲に入っているか）
pub fn is_predictable(remaining_meters: f64, speed: f64) -> bool {
    // is_finite は「NaN や無限大ではない」
    remaining_meters.is_finite()
        && speed.is_finite()
        && speed >= MINIMUM_SPEED
        && (0.0..=MAXIMUM_REMAINING_METERS).contains(&remaining_meters)
}

/// 組から、ネットに入れる数を作る（残りの距離・速さ・残り ÷ 速さ）
pub fn inputs(remaining_meters: f64, speed: f64) -> [f64; INPUT_COUNT] {
    [remaining_meters, speed, remaining_meters / speed]
}

/// 中間の層が 1 つのニューラルネット
/// 予測 = 出力の重み · tanh(中間の重み · そろえた入力 + 中間のバイアス) + 出力のバイアス
/// 入力は平均とばらつきでそろえてから入れ、出力もそろえた形で学ぶので、最後に秒に戻す
/// Serialize, Deserialize で、そのまま JSON に書き出せて、読み込める
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mlp {
    pub input_means: [f64; INPUT_COUNT],
    pub input_deviations: [f64; INPUT_COUNT],
    /// 中間の層の数（hidden_weights の長さ）ごとに、入力それぞれに掛ける重み
    pub hidden_weights: Vec<[f64; INPUT_COUNT]>,
    pub hidden_biases: Vec<f64>,
    pub output_weights: Vec<f64>,
    pub output_bias: f64,
    pub output_mean: f64,
    pub output_deviation: f64,
}

impl Mlp {
    /// 入力をそろえる（平均を引いて、標準偏差で割る）
    pub fn scale(&self, inputs: &[f64; INPUT_COUNT]) -> [f64; INPUT_COUNT] {
        std::array::from_fn(|k| (inputs[k] - self.input_means[k]) / self.input_deviations[k])
    }

    /// そろえた入力から、中間の層の値と、そろえた形の出力を計算する（学ぶときは中間の層の値も要る）
    pub fn forward(&self, scaled: &[f64; INPUT_COUNT]) -> (Vec<f64>, f64) {
        let hidden: Vec<f64> = self
            .hidden_weights
            .iter()
            .zip(&self.hidden_biases)
            .map(|(weights, bias)| {
                let sum: f64 = weights.iter().zip(scaled).map(|(w, x)| w * x).sum();
                (sum + bias).tanh()
            })
            .collect();
        let output = hidden.iter().zip(&self.output_weights).map(|(h, w)| h * w).sum::<f64>() + self.output_bias;
        (hidden, output)
    }

    /// 曲がる所まで何秒かを予測する。学んだ範囲の外なら None
    pub fn predict_seconds(&self, remaining_meters: f64, speed: f64) -> Option<f64> {
        if !is_predictable(remaining_meters, speed) {
            return None;
        }
        let (_, output) = self.forward(&self.scale(&inputs(remaining_meters, speed)));
        // 秒に戻す。負の秒は無いので 0 で止める
        Some((output * self.output_deviation + self.output_mean).max(0.0))
    }

    /// 形が正しいか（中間の層の数がそろっているか、数が NaN ではないか）。JSON を読んだ後に確かめる
    pub fn is_valid(&self) -> bool {
        let size = self.hidden_weights.len();
        let numbers = self
            .input_means
            .iter()
            .chain(&self.input_deviations)
            .chain(self.hidden_weights.iter().flatten())
            .chain(&self.hidden_biases)
            .chain(&self.output_weights)
            .chain([&self.output_bias, &self.output_mean, &self.output_deviation]);
        size > 0
            && self.hidden_biases.len() == size
            && self.output_weights.len() == size
            && self.input_deviations.iter().all(|d| *d != 0.0)
            && numbers.into_iter().all(|n| n.is_finite())
    }
}

// ここから下は iPhone（Swift）から呼ぶための、C の形の関数

/// 読み込んだモデル。Swift からどのスレッドで呼ばれても壊れないように、Mutex（一度に 1 人だけ触れる箱）に入れる
static MODEL: Mutex<Option<Mlp>> = Mutex::new(None);

/// モデルの JSON（Mac の train が書き出したもの）を読み込む。読めたら true
///
/// # Safety
/// model_json は、0 で終わる UTF-8 の文字列を指していること（Swift の String を渡せばそうなる）
/// unsafe(no_mangle) は「関数の名前を Rust の流儀で変えずに、そのまま C から見える名前にする」
/// extern "C" は「C と同じ呼び方の決まりにする」
#[unsafe(no_mangle)]
pub unsafe extern "C" fn cub_predict_load(model_json: *const c_char) -> bool {
    if model_json.is_null() {
        return false;
    }
    // C の文字列（ポインタ）を Rust の &str にする。中身を信じて読むので unsafe
    let Ok(text) = unsafe { CStr::from_ptr(model_json) }.to_str() else {
        return false;
    };
    let Ok(model) = serde_json::from_str::<Mlp>(text) else {
        return false;
    };
    if !model.is_valid() {
        return false;
    }
    // lock() で箱を開ける。前に誰かが触っている途中で落ちていても（poisoned）、中身は使えるので取り出す
    let mut slot = MODEL.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    *slot = Some(model);
    true
}

/// モデルを読み込み済みか
#[unsafe(no_mangle)]
pub extern "C" fn cub_predict_is_loaded() -> bool {
    MODEL.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).is_some()
}

/// 曲がる所まで何秒かを予測する。モデルが無い・学んだ範囲の外なら NaN（C には Option が無いので）
#[unsafe(no_mangle)]
pub extern "C" fn cub_predict_seconds(remaining_meters: f64, speed_meters_per_second: f64) -> f64 {
    let slot = MODEL.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    slot.as_ref()
        .and_then(|model| model.predict_seconds(remaining_meters, speed_meters_per_second))
        .unwrap_or(f64::NAN)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::CString;

    /// テスト用のモデル。中間の層 1 つで、tanh を通さずに近い形になるよう、重みを小さくしてある
    fn model() -> Mlp {
        Mlp {
            input_means: [0.0; INPUT_COUNT],
            input_deviations: [1.0; INPUT_COUNT],
            hidden_weights: vec![[0.001, 0.0, 0.0]],
            hidden_biases: vec![0.0],
            output_weights: vec![1000.0],
            output_bias: 0.0,
            output_mean: 0.0,
            output_deviation: 1.0,
        }
    }

    #[test]
    fn 予測は前向きの計算を秒に戻したもの() {
        // 準備
        let model = model();

        // 実行
        let seconds = model.predict_seconds(100.0, 5.0).unwrap();

        // 確かめ（1000 × tanh(0.001 × 100)）
        assert!((seconds - 1000.0 * 0.1f64.tanh()).abs() < 1e-9);
    }

    #[test]
    fn 遅すぎる点と遠すぎる点は予測しない() {
        // 準備
        let model = model();

        // 実行・確かめ
        assert_eq!(model.predict_seconds(100.0, 0.5), None);
        assert_eq!(model.predict_seconds(1500.0, 5.0), None);
        assert_eq!(model.predict_seconds(f64::NAN, 5.0), None);
    }

    #[test]
    fn 形がそろっていないモデルは正しくない() {
        // 準備
        let mut model = model();
        model.output_weights.push(1.0);

        // 実行・確かめ
        assert!(!model.is_valid());
    }

    #[test]
    fn ネイティブ向けの関数で読み込んで予測する() {
        // 準備
        let json = CString::new(serde_json::to_string(&model()).unwrap()).unwrap();
        let broken = CString::new("{}").unwrap();

        // 実行・確かめ（壊れた JSON は読まず、前のモデルも消さない）
        assert!(unsafe { cub_predict_load(json.as_ptr()) });
        assert!(!unsafe { cub_predict_load(broken.as_ptr()) });
        assert!(!unsafe { cub_predict_load(std::ptr::null()) });
        assert!(cub_predict_is_loaded());
        assert!((cub_predict_seconds(100.0, 5.0) - 1000.0 * 0.1f64.tanh()).abs() < 1e-9);
        assert!(cub_predict_seconds(100.0, 0.5).is_nan());
    }
}
