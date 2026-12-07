/// 使う道具を読み込む
/// BTreeMap（「名前 → 値」の表）。捨てた理由ごとに何件かを数えるのに使う
use std::collections::BTreeMap;
/// ファイルを開くためのFile
use std::fs::File;
/// BufReader は、ファイルをまとめて少しずつ読み込みます。1 文字ずつ読むより速く読めます。
/// BufRead は、.lines()（1 行ずつ取り出す）を使えるようにするためのトレイト
use std::io::{BufRead, BufReader};
/// ファイルの道筋から、名前（拡張子なし）を取り出すのに使う
use std::path::Path;
/// Result は「成功するか、エラーで失敗するか」を表す型
/// Context は、エラーに説明文を足す .context() を使えるようにするトレイト
/// bail! は「この説明でエラーにして、すぐ返す」
use anyhow::{Context, Result, bail};
/// JSON などを Rust の型に変える仕組み（serde）の、「読み込める」という印
use serde::Deserialize;
/// 予測のライブラリ（iPhone と同じコード）。ニューラルネットの形と、予測する範囲の決まり
use cub_predict::{INPUT_COUNT, MAXIMUM_REMAINING_METERS, MINIMUM_SPEED, Mlp, inputs};

/// 出来事の種類。enum は「中に並べたどれか 1 つ」という型（TS の | でつないだ型にあたる）
/// tag = "event" は、JSON の "event" の値を見て、どれにするかを決めるという指示
/// rename_all = "kebab-case" は、Rust の名前 ClipPlay を JSON の "clip-play" に読み替えるという指示
#[derive(Deserialize)]
#[serde(tag = "event", rename_all = "kebab-case")]
enum Event {
    /// 声を鳴らし始めた
    ClipPlay {
        /// JSON では clipId だが、Rust では clip_id と書く決まりなので読み替える
        #[serde(rename = "clipId")]
        clip_id: String,
    },
    /// 声が鳴り終わった
    ClipFinish {
        #[serde(rename = "clipId")]
        clip_id: String,
    },
    /// 声を打ち切った（鳴り終わりの知らせが来ないまま時間が過ぎた、など）
    /// 記録には reason（なぜ打ち切ったか）もあるが、まだ使わないので読まない（使わない項目を書くと警告が出る）
    ClipDropped {
        #[serde(rename = "clipId")]
        clip_id: String,
    },
    /// 位置が 1 回届いた。座標は読まない
    Location {
        /// 位置の時刻（1970 年からのミリ秒）。time の文字列より計算しやすい
        timestamp: f64,
        /// 速さ（m/s）。分からないときは -1。iOS の型では null もありうるので Option にしておく
        speed: Option<f64>,
        /// ナビが処理した結果。使わなかった位置（dropped）には無い
        navigation: Option<Navigation>,
        /// iPhone の中のニューラルネットが予測した、曲がる所までの秒数（声には使わず、記録に残すだけ）
        /// 予測を入れる前の記録や、予測しない点（遅い・遠い）には無い
        #[serde(rename = "predictedSeconds")]
        predicted_seconds: Option<f64>,
    },
    /// 上に無い出来事（announce など）は全部ここに入る。これが無いと知らない行で止まる
    #[serde(other)]
    Other,
}

/// location の記録の navigation の中身（使うものだけ）
/// rename_all = "camelCase" は、route_computed_at ↔ routeComputedAt の読み替えを、全部の項目にまとめてやる指示
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Navigation {
    /// どのルートか（引き直すと変わる）
    route_computed_at: String,
    /// ナビがこの位置を使ったか（精度が悪い・時刻が戻ったなどで使わないことがある）
    used: bool,
    /// 次の曲がる所。ルートの最後では null
    next_maneuver_id: Option<String>,
    /// 次の曲がる所までの道なりの残り（m）。ルートの最後では null
    remaining_meters: Option<f64>,
    off_route: OffRoute,
}

/// ルートから外れているかの段階
#[derive(Deserialize)]
struct OffRoute {
    /// "on"（乗っている）・"suspect"（外れたかも）・"off"（外れた）
    status: String,
}

/// 記録の 1 行。型に書いていない項目（座標など）は読まずに飛ばす
#[derive(Deserialize)]
struct LogLine {
    time: String,
    /// JSON は 1 段なのに、型は LogLine の中に Event がある 2 段。flatten は「同じ段にあるものとして読んで」という指示
    #[serde(flatten)]
    event: Event,
}

/// 記録のファイルを読んで、行の並びにする
/// &str は「文字列を借りて見るだけ」という意味
fn read_lines(path: &str) -> Result<Vec<LogLine>> {
    let file = File::open(path).with_context(|| format!("{path} を開けません"))?;

    let mut lines: Vec<LogLine> = Vec::new();
    for (index, line) in BufReader::new(file).lines().enumerate() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let parsed: LogLine = serde_json::from_str(&line)
            .with_context(|| format!("{path} の {} 行目が読めません", index + 1))?;
        lines.push(parsed);
    }
    Ok(lines)
}

/// 鳴らした声が、終わらないまま残っていないかを確かめる。見つけた問題を 1 件ずつ文にして返す（空なら問題なし）
/// &[LogLine] は「LogLine の並びを、借りて見るだけ」という意味
fn check(lines: &[LogLine]) -> Vec<String> {
    let mut problems: Vec<String> = Vec::new();
    // 今鳴っている声。声は 1 つずつ順に鳴るので、多くても 1 つ
    // Option は「あるかもしれないし、無いかもしれない」型（Some(値) か None）
    let mut playing: Option<String> = None;

    for line in lines {
        // match はバリアントを 1 つでも書き忘れるとコンパイルが通らない
        match &line.event {
            Event::ClipPlay { clip_id } => {
                // Some のときだけ、中身を previous という名前で取り出す
                if let Some(previous) = &playing {
                    problems.push(format!(
                        "{}: {previous} が終わらないうちに {clip_id} を鳴らした",
                        line.time
                    ));
                }
                playing = Some(clip_id.clone());
            }
            // 2 つのバリアントで同じことをするときは | でまとめられる
            Event::ClipFinish { clip_id } | Event::ClipDropped { clip_id } => {
                // take() は中身を取り出して、playing を None に戻す
                if playing.take().is_none() {
                    problems.push(format!(
                        "{}: {clip_id} を鳴らしていないのに終わった",
                        line.time
                    ));
                }
            }
            // { .. } は「中の項目は見ない」という意味
            Event::Location { .. } | Event::Other => {}
        }
    }

    if let Some(clip_id) = playing {
        problems.push(format!("{clip_id} が終わらないまま記録が終わった"));
    }
    problems
}

/// ナビが使った位置 1 つを、計算しやすい形にしたもの
struct Point {
    /// 時刻（秒）
    seconds: f64,
    /// 速さ（m/s）。分からないときは負の数
    speed: f64,
    /// どのルートか
    route: String,
    /// 次の曲がる所
    maneuver: Option<String>,
    /// 次の曲がる所までの残り（m）
    remaining: Option<f64>,
    /// ルートに乗っているか
    on_route: bool,
    /// iPhone の中で予測した秒数
    predicted: Option<f64>,
}

/// 学習用の組 1 つ。「残りの距離・速さ」から「曲がる所まで何秒か」を当てる
/// #[derive(Debug, PartialEq)] は、テストで assert_eq! で比べたり、違ったときに中身を表示したりするため
#[derive(Debug, PartialEq)]
struct Sample {
    remaining: f64,
    speed: f64,
    seconds: f64,
}

/// 組にしなかった理由
/// Ord などは、BTreeMap のキー（並べ替えられる必要がある）に使うため。Clone, Copy は値を手軽に写せるようにするため
#[derive(Debug, PartialEq, Eq, PartialOrd, Ord, Clone, Copy)]
enum Skip {
    UnknownSpeed,
    OffRoute,
    NoManeuver,
    TooFar,
    NotPassed,
    Rerouted,
    Gap,
}

impl Skip {
    /// 理由を日本語で言う。&'static str は「プログラムにずっとある文字列」の型
    fn describe(self) -> &'static str {
        match self {
            Skip::UnknownSpeed => "速さが分からない",
            Skip::OffRoute => "ルートから外れている",
            Skip::NoManeuver => "次の曲がる所が無い",
            Skip::TooFar => "曲がる所が遠すぎる",
            Skip::NotPassed => "曲がる所を過ぎる前に記録が終わった",
            Skip::Rerouted => "曲がる所を過ぎる前にルートを引き直した",
            Skip::Gap => "曲がる所までの間に位置が途切れた",
        }
    }
}

/// 位置がこれより長く途切れたら、答えの秒数が当てにならないので組にしない（秒）
const MAXIMUM_GAP_SECONDS: f64 = 30.0;

/// 記録の行から、ナビが使った位置だけを取り出す
fn points(lines: &[LogLine]) -> Vec<Point> {
    let mut points: Vec<Point> = Vec::new();
    for line in lines {
        // if let で、Location で navigation があるときだけ中に入る
        if let Event::Location { timestamp, speed, navigation: Some(navigation), predicted_seconds } = &line.event {
            if !navigation.used {
                continue;
            }
            points.push(Point {
                seconds: timestamp / 1000.0,
                // unwrap_or は「None なら、この値を使う」
                speed: speed.unwrap_or(-1.0),
                route: navigation.route_computed_at.clone(),
                maneuver: navigation.next_maneuver_id.clone(),
                remaining: navigation.remaining_meters,
                on_route: navigation.off_route.status == "on",
                predicted: *predicted_seconds,
            });
        }
    }
    points
}

/// i 番目の点に、答え（曲がる所を過ぎるまでの秒数）を付ける。付けられないときは理由を返す
/// Result<Sample, Skip> は「Ok(組) か Err(理由) のどちらか」
fn label(points: &[Point], i: usize) -> Result<Sample, Skip> {
    let point = &points[i];
    if point.speed < 0.0 {
        return Err(Skip::UnknownSpeed);
    }
    if !point.on_route {
        return Err(Skip::OffRoute);
    }
    // let else は「この形に合わなければ、else の中で返る」。合えば remaining が使えるようになる
    let (Some(_), Some(remaining)) = (&point.maneuver, point.remaining) else {
        return Err(Skip::NoManeuver);
    };
    if remaining > MAXIMUM_REMAINING_METERS {
        return Err(Skip::TooFar);
    }

    // 後ろの点を順に見て、ルートか次の曲がる所が変わる最初の点を探す
    // &points[i + 1..] は「i + 1 番目から後ろを借りて見る」。position は条件に合う最初の何番目か（Option）を返す
    let offset = points[i + 1..]
        .iter()
        .position(|later| later.route != point.route || later.maneuver != point.maneuver)
        .ok_or(Skip::NotPassed)?; // None なら Err(NotPassed) にして返る
    let passed = &points[i + 1 + offset];
    if passed.route != point.route {
        return Err(Skip::Rerouted);
    }

    // windows(2) は、隣り合う 2 つずつを順に見る（[a, b], [b, c], …）
    let has_gap = points[i..=i + 1 + offset]
        .windows(2)
        .any(|pair| pair[1].seconds - pair[0].seconds > MAXIMUM_GAP_SECONDS);
    if has_gap {
        return Err(Skip::Gap);
    }

    Ok(Sample {
        remaining,
        speed: point.speed,
        seconds: passed.seconds - point.seconds,
    })
}

/// check のコマンド。ファイルごとに確かめた結果を出す
fn run_check(paths: &[String]) -> Result<()> {
    for path in paths {
        let lines = read_lines(path)?;
        let problems = check(&lines);
        if problems.is_empty() {
            println!("{}: 問題なし（{} 行）", ride_name(path), lines.len());
        }
        for problem in &problems {
            println!("{}: {problem}", ride_name(path));
        }
    }
    Ok(())
}

/// samples のコマンド。学習用の組を CSV で標準出力に出し、何件使って何件捨てたかを標準エラーに出す
fn run_samples(paths: &[String]) -> Result<()> {
    println!("ride,remaining_meters,speed,seconds");
    let mut used = 0;
    let mut skipped: BTreeMap<Skip, usize> = BTreeMap::new();

    for path in paths {
        let points = points(&read_lines(path)?);
        // 0..points.len() は「0 から points.len() - 1 まで」
        for i in 0..points.len() {
            match label(&points, i) {
                Ok(sample) => {
                    println!(
                        "{},{:.1},{:.2},{:.1}",
                        ride_name(path),
                        sample.remaining,
                        sample.speed,
                        sample.seconds
                    );
                    used += 1;
                }
                Err(skip) => *skipped.entry(skip).or_insert(0) += 1,
            }
        }
    }

    // eprintln! は標準エラーに出すので、> で CSV に流しても混ざらない
    eprintln!("{used:>6} 組にした");
    for (skip, count) in &skipped {
        eprintln!("{count:>6} 捨てた: {}", skip.describe());
    }
    Ok(())
}

/// CSV の 1 行（学習用の組 1 つと、どの走行のものか）
#[derive(Debug, PartialEq)]
struct Row {
    ride: String,
    remaining: f64,
    speed: f64,
    seconds: f64,
}

/// CSV の 1 行を読む。"走行,残り,速さ,秒" の形
fn parse_row(line: &str) -> Result<Row> {
    // split(',') は「, で区切った文字列を順に出す」。collect で Vec にまとめる
    let fields: Vec<&str> = line.split(',').collect();
    // スライスの形で match すると、「ちょうど 4 つ」かどうかと、取り出しを一度にできる
    let [ride, remaining, speed, seconds] = fields.as_slice() else {
        bail!("項目が 4 つではありません: {line}");
    };
    Ok(Row {
        ride: ride.to_string(),
        // parse は文字列を数にする。どの型にするかは、受け取る側（f64）から Rust が決める
        remaining: remaining.parse()?,
        speed: speed.parse()?,
        seconds: seconds.parse()?,
    })
}

/// samples で作った CSV を読む（1 行目の見出しは飛ばす）
fn read_rows(path: &str) -> Result<Vec<Row>> {
    let text = std::fs::read_to_string(path).with_context(|| format!("{path} を開けません"))?;
    let mut rows: Vec<Row> = Vec::new();
    // skip(1) で見出しを飛ばす
    for (index, line) in text.lines().enumerate().skip(1) {
        if line.trim().is_empty() {
            continue;
        }
        rows.push(parse_row(line).with_context(|| format!("{path} の {} 行目が読めません", index + 1))?);
    }
    Ok(rows)
}

/// 新しい方からこの本数の走行を、試す用にする（残りで学ぶ）
const TEST_RIDE_COUNT: usize = 2;

/// 線形回帰に入れる数の数
const FEATURE_COUNT: usize = 2;

/// 組から、線形回帰に入れる数を作る
/// [f64; 2] は「f64 がちょうど 2 つ」という型（配列）
/// 残りの距離 … 曲がる所までに信号などで待つ分は、距離に比例しやすい
/// 残り ÷ 速さ … 素朴な計算そのもの。これに掛ける数を学べば「今の速さのままより、少し遅い」などを表せる
fn features(remaining: f64, speed: f64) -> [f64; FEATURE_COUNT] {
    [remaining, remaining / speed]
}

/// 線形回帰のモデル。予測 = bias + weights[0] × 数0 + weights[1] × 数1
/// ただし学ぶときは、数をそれぞれ「平均を引いて、ばらつき（標準偏差）で割った」形にそろえてから使う
/// （そろえないと、数百ある距離と数十の秒で、ちょうどよい学びの歩幅が大きく違ってしまう）
struct Linear {
    weights: [f64; FEATURE_COUNT],
    bias: f64,
    means: [f64; FEATURE_COUNT],
    deviations: [f64; FEATURE_COUNT],
}

impl Linear {
    /// 数をそろえる（平均を引いて、標準偏差で割る）
    fn scale(&self, x: &[f64; FEATURE_COUNT]) -> [f64; FEATURE_COUNT] {
        // std::array::from_fn は、0, 1, … 番目ごとに値を作って配列にする
        std::array::from_fn(|k| (x[k] - self.means[k]) / self.deviations[k])
    }

    /// 予測する（秒）
    fn predict(&self, x: &[f64; FEATURE_COUNT]) -> f64 {
        let scaled = self.scale(x);
        // zip は 2 つの並びを組にして順に出す。sum で足し合わせる
        self.bias + self.weights.iter().zip(scaled.iter()).map(|(w, s)| w * s).sum::<f64>()
    }

    /// そろえる前の数に掛ける形に戻す。(定数, [掛ける数0, 掛ける数1]) を返す（人が読むため）
    fn unscaled(&self) -> (f64, [f64; FEATURE_COUNT]) {
        let weights: [f64; FEATURE_COUNT] = std::array::from_fn(|k| self.weights[k] / self.deviations[k]);
        let constant = self.bias - (0..FEATURE_COUNT).map(|k| weights[k] * self.means[k]).sum::<f64>();
        (constant, weights)
    }
}

/// 最急降下法で線形回帰を学ぶ
/// 1. 今の重みで全部の組を予測し、答えとの差（誤差）を出す
/// 2. 「誤差の 2 乗の平均」が小さくなる向き（勾配の逆）に、重みを少しずつ動かす
/// 3. これを epochs 回くり返す
fn train_linear(xs: &[[f64; FEATURE_COUNT]], ys: &[f64], epochs: usize, learning_rate: f64) -> Linear {
    let count = xs.len() as f64; // as f64 は、整数を小数の数に変える
    let means: [f64; FEATURE_COUNT] = std::array::from_fn(|k| xs.iter().map(|x| x[k]).sum::<f64>() / count);
    let deviations: [f64; FEATURE_COUNT] = std::array::from_fn(|k| {
        let variance = xs.iter().map(|x| (x[k] - means[k]).powi(2)).sum::<f64>() / count;
        // ばらつきが 0（全部同じ値）だと 0 で割ってしまうので、そのときは 1 で割る
        if variance > 0.0 { variance.sqrt() } else { 1.0 }
    });
    let mut model = Linear { weights: [0.0; FEATURE_COUNT], bias: 0.0, means, deviations };
    // そろえた数は毎回同じなので、先に作っておく
    let scaled: Vec<[f64; FEATURE_COUNT]> = xs.iter().map(|x| model.scale(x)).collect();

    for _ in 0..epochs {
        let mut weight_gradients = [0.0; FEATURE_COUNT];
        let mut bias_gradient = 0.0;
        for (s, y) in scaled.iter().zip(ys) {
            let prediction = model.bias + (0..FEATURE_COUNT).map(|k| model.weights[k] * s[k]).sum::<f64>();
            let error = prediction - y;
            // 誤差の 2 乗の平均を、それぞれの重みで微分したもの（の、2 を除いた形）
            for k in 0..FEATURE_COUNT {
                weight_gradients[k] += error * s[k] / count;
            }
            bias_gradient += error / count;
        }
        for k in 0..FEATURE_COUNT {
            model.weights[k] -= learning_rate * weight_gradients[k];
        }
        model.bias -= learning_rate * bias_gradient;
    }
    model
}

/// 平均とばらつき（標準偏差）。ばらつきが 0（全部同じ値）なら、0 で割らないように 1 にする
fn mean_and_deviation(values: &[f64]) -> (f64, f64) {
    let count = values.len() as f64;
    let mean = values.iter().sum::<f64>() / count;
    let variance = values.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / count;
    (mean, if variance > 0.0 { variance.sqrt() } else { 1.0 })
}

/// 決まった種から、毎回同じ並びの「でたらめな数」を作る（xorshift という作り方）
/// 外の道具（rand）を使わずに、学ぶたびに結果が同じになるようにするため
struct Random(u64);

impl Random {
    /// &mut self は「自分を書き換える」。次の数を作るたびに、中の状態が進む
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        // ^ は排他的論理和、<< と >> はビットをずらす
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    /// -1 以上 1 未満の数
    fn next_signed(&mut self) -> f64 {
        // 上の 53 ビットを使って 0 以上 1 未満にし、-1〜1 に広げる
        let unit = (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64;
        unit * 2.0 - 1.0
    }

    /// 並びを混ぜる（Fisher–Yates）。<T> は「中身の型は何でもよい」という意味（ジェネリクス）
    fn shuffle<T>(&mut self, items: &mut [T]) {
        // (1..len).rev() は「len - 1 から 1 まで、逆順に」
        for i in (1..items.len()).rev() {
            let j = (self.next_u64() % (i as u64 + 1)) as usize;
            items.swap(i, j);
        }
    }
}

/// ニューラルネットの重みそれぞれについて、「誤差を小さくするには、どちらにどれだけ動かすか」（勾配）
struct Gradients {
    hidden_weights: Vec<[f64; INPUT_COUNT]>,
    hidden_biases: Vec<f64>,
    output_weights: Vec<f64>,
    output_bias: f64,
}

impl Gradients {
    /// 全部 0 の勾配（中間の層の数 size）
    fn zeros(size: usize) -> Gradients {
        Gradients {
            hidden_weights: vec![[0.0; INPUT_COUNT]; size],
            hidden_biases: vec![0.0; size],
            output_weights: vec![0.0; size],
            output_bias: 0.0,
        }
    }

    /// 別の勾配を足し込む（ひとまとまりの組の分を合計するため）
    fn add(&mut self, other: &Gradients) {
        for j in 0..self.hidden_biases.len() {
            for k in 0..INPUT_COUNT {
                self.hidden_weights[j][k] += other.hidden_weights[j][k];
            }
            self.hidden_biases[j] += other.hidden_biases[j];
            self.output_weights[j] += other.output_weights[j];
        }
        self.output_bias += other.output_bias;
    }
}

/// 組 1 つの勾配を、逆伝播で求める。誤差は (予測 - 答え)² / 2（そろえた形）
///
/// 前向き: z_j = Σ_k 中間の重み_jk × x_k + 中間のバイアス_j、h_j = tanh(z_j)、予測 = Σ_j 出力の重み_j × h_j + 出力のバイアス
/// 逆向き（後ろから順に、連鎖律で微分を掛けていく）:
///   予測で微分 … d = 予測 - 答え
///   出力の重み_j … d × h_j、出力のバイアス … d
///   h_j で微分 … d × 出力の重み_j。tanh の微分は 1 - tanh² なので、z_j で微分 … d × 出力の重み_j × (1 - h_j²)
///   中間の重み_jk … (z_j で微分) × x_k、中間のバイアス_j … (z_j で微分)
fn gradients(model: &Mlp, scaled: &[f64; INPUT_COUNT], target: f64) -> Gradients {
    let (hidden, output) = model.forward(scaled);
    let d = output - target;
    let mut result = Gradients::zeros(hidden.len());
    for (j, h) in hidden.iter().enumerate() {
        result.output_weights[j] = d * h;
        let dz = d * model.output_weights[j] * (1.0 - h * h);
        result.hidden_biases[j] = dz;
        for k in 0..INPUT_COUNT {
            result.hidden_weights[j][k] = dz * scaled[k];
        }
    }
    result.output_bias = d;
    result
}

/// ニューラルネットを学ぶときの決まり
struct MlpSettings {
    /// 中間の層の数
    hidden: usize,
    /// 学ぶ用の組を全部見る回数
    epochs: usize,
    /// 一度に勾配を合わせる組の数（ミニバッチ）
    batch: usize,
    /// 学びの歩幅
    learning_rate: f64,
    /// でたらめな数の種
    seed: u64,
}

const MLP_SETTINGS: MlpSettings = MlpSettings { hidden: 8, epochs: 1000, batch: 32, learning_rate: 0.01, seed: 20261207 };

/// ミニバッチの確率的勾配降下法で、ニューラルネットを学ぶ
/// 1. 重みを小さなでたらめな数で始める（全部 0 だと、中間の層がどれも同じ動きになって学べない）
/// 2. 組を混ぜて batch 個ずつに分け、その分の勾配の平均だけ、重みを逆向きに動かす
/// 3. これを epochs 回くり返す
fn train_mlp(xs: &[[f64; INPUT_COUNT]], ys: &[f64], settings: &MlpSettings) -> Mlp {
    let mut random = Random(settings.seed);
    let mut input_means = [0.0; INPUT_COUNT];
    let mut input_deviations = [1.0; INPUT_COUNT];
    for k in 0..INPUT_COUNT {
        let column: Vec<f64> = xs.iter().map(|x| x[k]).collect();
        (input_means[k], input_deviations[k]) = mean_and_deviation(&column);
    }
    let (output_mean, output_deviation) = mean_and_deviation(ys);

    // 入る数が多いほど、和が大きくなりすぎないよう、始めの重みを小さくする
    let hidden_scale = 1.0 / (INPUT_COUNT as f64).sqrt();
    let output_scale = 1.0 / (settings.hidden as f64).sqrt();
    let mut model = Mlp {
        input_means,
        input_deviations,
        hidden_weights: (0..settings.hidden)
            .map(|_| std::array::from_fn(|_| random.next_signed() * hidden_scale))
            .collect(),
        hidden_biases: vec![0.0; settings.hidden],
        output_weights: (0..settings.hidden).map(|_| random.next_signed() * output_scale).collect(),
        output_bias: 0.0,
        output_mean,
        output_deviation,
    };

    let scaled: Vec<[f64; INPUT_COUNT]> = xs.iter().map(|x| model.scale(x)).collect();
    let targets: Vec<f64> = ys.iter().map(|y| (y - output_mean) / output_deviation).collect();
    let mut order: Vec<usize> = (0..xs.len()).collect();

    for _ in 0..settings.epochs {
        random.shuffle(&mut order);
        // chunks(n) は、n 個ずつに分けて順に出す（最後は n 個より少ないことがある）
        for batch in order.chunks(settings.batch) {
            let mut total = Gradients::zeros(settings.hidden);
            for &i in batch {
                total.add(&gradients(&model, &scaled[i], targets[i]));
            }
            let step = settings.learning_rate / batch.len() as f64;
            for j in 0..settings.hidden {
                for k in 0..INPUT_COUNT {
                    model.hidden_weights[j][k] -= step * total.hidden_weights[j][k];
                }
                model.hidden_biases[j] -= step * total.hidden_biases[j];
                model.output_weights[j] -= step * total.output_weights[j];
            }
            model.output_bias -= step * total.output_bias;
        }
    }
    model
}

/// 予測と答えの差（の大きさ）の平均。秒で、外れの大きさが分かる
/// impl Fn(&Row) -> f64 は「Row を受け取って f64 を返す関数なら何でも」という意味。予測の仕方を差し替えて比べるため
fn mean_absolute_error(rows: &[&Row], predict: impl Fn(&Row) -> f64) -> f64 {
    rows.iter().map(|row| (predict(row) - row.seconds).abs()).sum::<f64>() / rows.len() as f64
}

/// 走行の名前の並びのうち、新しい方から TEST_RIDE_COUNT 本を試す用にする
/// 同じ走行の隣どうしの組はほとんど同じなので、組ごとではなく走行ごとに分ける
fn test_rides(rows: &[Row]) -> Vec<String> {
    let mut rides: Vec<String> = rows.iter().map(|row| row.ride.clone()).collect();
    // 名前は「日付-時刻」なので、並べ替えれば古い順になる。dedup は隣どうしの重なりを消す
    rides.sort();
    rides.dedup();
    let start = rides.len().saturating_sub(TEST_RIDE_COUNT); // saturating_sub は、0 より下にならない引き算
    rides[start..].to_vec()
}

/// train のコマンド。古い走行で線形回帰とニューラルネットを学び、新しい走行で「距離 ÷ 速さ」と比べる
/// model_path があれば、学んだニューラルネットを JSON で書き出す（tools/install-data.sh が iPhone に写す）
fn run_train(path: &str, model_path: Option<&str>) -> Result<()> {
    let rows: Vec<Row> = read_rows(path)?.into_iter().filter(|row| row.speed >= MINIMUM_SPEED).collect();
    let test = test_rides(&rows);
    // partition は、条件で 2 つに分ける（true の方, false の方）
    let (test_rows, train_rows): (Vec<&Row>, Vec<&Row>) = rows.iter().partition(|row| test.contains(&row.ride));
    if train_rows.is_empty() || test_rows.is_empty() {
        bail!("学ぶ用か試す用の組がありません（走行が {} 本より多く要ります）", TEST_RIDE_COUNT);
    }

    let xs: Vec<[f64; FEATURE_COUNT]> = train_rows.iter().map(|row| features(row.remaining, row.speed)).collect();
    let ys: Vec<f64> = train_rows.iter().map(|row| row.seconds).collect();
    let model = train_linear(&xs, &ys, 2000, 0.1);
    let (constant, weights) = model.unscaled();
    let network_inputs: Vec<[f64; INPUT_COUNT]> = train_rows.iter().map(|row| inputs(row.remaining, row.speed)).collect();
    let network = train_mlp(&network_inputs, &ys, &MLP_SETTINGS);
    let average = ys.iter().sum::<f64>() / ys.len() as f64;

    println!("学ぶ用 {} 組（{} 本）、試す用 {} 組（新しい方から {} 本）", train_rows.len(), count_rides(&train_rows), test_rows.len(), test.len());
    println!("学んだ式: 秒 = {constant:.1} + {:.4} × 残り(m) + {:.3} × 残り÷速さ", weights[0], weights[1]);
    println!();
    println!("平均の外れ（秒）     学ぶ用   試す用");
    // クロージャ（|row| …）を並べて、同じ測り方で比べる
    // predict_seconds は範囲の外なら None だが、ここに来る組は範囲の中なので、None は来ない（来たら 0 秒として大きく外れる）
    let predictors: [(&str, Box<dyn Fn(&Row) -> f64>); 4] = [
        ("いつも平均を言う", Box::new(|_row: &Row| average)),
        ("距離 ÷ 速さ", Box::new(|row: &Row| row.remaining / row.speed)),
        ("線形回帰", Box::new(|row: &Row| model.predict(&features(row.remaining, row.speed)))),
        ("ニューラルネット", Box::new(|row: &Row| network.predict_seconds(row.remaining, row.speed).unwrap_or(0.0))),
    ];
    for (name, predict) in &predictors {
        println!(
            "{name:<12} {:>8.1} {:>8.1}",
            mean_absolute_error(&train_rows, predict),
            mean_absolute_error(&test_rows, predict)
        );
    }

    if let Some(model_path) = model_path {
        // to_string_pretty は、人が読めるように改行と字下げを入れて JSON にする
        std::fs::write(model_path, serde_json::to_string_pretty(&network)? + "\n")
            .with_context(|| format!("{model_path} に書けません"))?;
        println!();
        println!("ニューラルネットを {model_path} に書き出した（中間の層 {}、学ぶ用の走行だけで学んだもの）", MLP_SETTINGS.hidden);
    }
    Ok(())
}

/// shadow のコマンド。走行中に iPhone が予測した秒数を、走った後に分かった答えと比べる
fn run_shadow(paths: &[String]) -> Result<()> {
    let mut predicted = 0;
    let mut prediction_errors: Vec<f64> = Vec::new();
    let mut baseline_errors: Vec<f64> = Vec::new();
    for path in paths {
        let points = points(&read_lines(path)?);
        for i in 0..points.len() {
            let Some(prediction) = points[i].predicted else {
                continue;
            };
            predicted += 1;
            // 答えが付けられない点（過ぎる前に記録が終わった、途切れた など）は比べない
            if let Ok(sample) = label(&points, i) {
                prediction_errors.push((prediction - sample.seconds).abs());
                baseline_errors.push((sample.remaining / sample.speed - sample.seconds).abs());
            }
        }
    }
    if prediction_errors.is_empty() {
        println!("予測が入っていて、答えも分かる点がありません（予測した点 {predicted}）");
        return Ok(());
    }
    let average = |errors: &[f64]| errors.iter().sum::<f64>() / errors.len() as f64;
    println!("予測した点 {predicted}、そのうち答えが分かる点 {}", prediction_errors.len());
    println!();
    println!("平均の外れ（秒）");
    println!("距離 ÷ 速さ         {:>8.1}", average(&baseline_errors));
    println!("iPhone の予測        {:>8.1}", average(&prediction_errors));
    Ok(())
}

/// 組の並びに、走行が何本あるか
fn count_rides(rows: &[&Row]) -> usize {
    let mut rides: Vec<&str> = rows.iter().map(|row| row.ride.as_str()).collect();
    rides.sort();
    rides.dedup();
    rides.len()
}

/// ファイルの道筋から、走行の名前（2026-12-02-105633 など）を取り出す
fn ride_name(path: &str) -> &str {
    Path::new(path)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or(path)
}

/// fn main() は、プログラムが始まる所
/// -> Result<()> は「成功したら空っぽ () を返し、失敗したらエラーを返す」という意味
fn main() -> Result<()> {
    // 引数を全部取る。args[0] はプログラム自身の名前、args[1] がコマンド、その後ろがファイル
    let args: Vec<String> = std::env::args().collect();
    let usage = "使い方: ride-review check <記録>... / samples <記録>... / train <組の CSV> [モデルの書き出し先] / shadow <記録>...";
    let command = args.get(1).context(usage)?;
    let paths = &args[2..];
    if paths.is_empty() {
        bail!("記録のファイルを渡してください（{usage}）");
    }

    // 文字列で match するときは、.as_str() で &str にする
    match command.as_str() {
        "check" => run_check(paths),
        "samples" => run_samples(paths),
        // paths.get(1) は「2 つ目があれば Some」。map(String::as_str) で &String を &str にする
        "train" => run_train(&paths[0], paths.get(1).map(String::as_str)),
        "shadow" => run_shadow(paths),
        other => bail!("{other} は知らないコマンドです（{usage}）"),
    }
}

/// テストのときだけ使うコードだという印
#[cfg(test)]
mod tests {
    /// 外側（main.rs）の型や関数を使えるようにする
    use super::*;

    /// テスト用に、JSON の文字列の並びを LogLine の並びに読む
    fn read(json_lines: &[&str]) -> Vec<LogLine> {
        json_lines
            .iter()
            .map(|json| serde_json::from_str(json).unwrap())
            .collect()
    }

    #[test]
    fn 鳴らして終わったら問題なし() {
        // 準備
        let lines = read(&[
            r#"{"time":"t1","event":"clip-play","clipId":"a","replaced":false}"#,
            r#"{"time":"t2","event":"clip-finish","clipId":"a"}"#,
        ]);

        // 実行
        let problems = check(&lines);

        // 確かめ
        assert!(problems.is_empty());
    }

    #[test]
    fn 鳴らして打ち切られたら問題なし() {
        // 準備
        let lines = read(&[
            r#"{"time":"t1","event":"clip-play","clipId":"a","replaced":false}"#,
            r#"{"time":"t2","event":"clip-dropped","clipId":"a","reason":"timeout","playing":false}"#,
        ]);

        // 実行
        let problems = check(&lines);

        // 確かめ
        assert!(problems.is_empty());
    }

    #[test]
    fn 知らない出来事は飛ばす() {
        // 準備
        let lines = read(&[
            r#"{"time":"t1","event":"clip-play","clipId":"a","replaced":false}"#,
            r#"{"time":"t2","event":"app-state","state":"background"}"#,
            r#"{"time":"t3","event":"clip-finish","clipId":"a"}"#,
        ]);

        // 実行
        let problems = check(&lines);

        // 確かめ
        assert!(problems.is_empty());
    }

    #[test]
    fn 鳴らしたまま記録が終わったら1件() {
        // 準備
        let lines = read(&[r#"{"time":"t1","event":"clip-play","clipId":"a","replaced":false}"#]);

        // 実行
        let problems = check(&lines);

        // 確かめ
        assert_eq!(problems, vec!["a が終わらないまま記録が終わった"]);
    }

    #[test]
    fn 終わらないうちに次を鳴らしたら1件() {
        // 準備
        let lines = read(&[
            r#"{"time":"t1","event":"clip-play","clipId":"a","replaced":false}"#,
            r#"{"time":"t2","event":"clip-play","clipId":"b","replaced":true}"#,
            r#"{"time":"t3","event":"clip-finish","clipId":"b"}"#,
        ]);

        // 実行
        let problems = check(&lines);

        // 確かめ
        assert_eq!(problems, vec!["t2: a が終わらないうちに b を鳴らした"]);
    }

    #[test]
    fn 鳴らしていないのに終わったら1件() {
        // 準備
        let lines = read(&[r#"{"time":"t1","event":"clip-finish","clipId":"a"}"#]);

        // 実行
        let problems = check(&lines);

        // 確かめ
        assert_eq!(problems, vec!["t1: a を鳴らしていないのに終わった"]);
    }

    #[test]
    fn 位置の記録からナビが使った位置だけを取り出す() {
        // 準備（navigation が無い位置・使わなかった位置は取り出さない）
        let navigation = |used: bool| {
            format!(
                r#"{{"routeComputedAt":"r","used":{used},"nextManeuverId":"turn-0001","remainingMeters":120.5,"offRoute":{{"status":"on"}}}}"#
            )
        };
        let lines = read(&[
            &format!(r#"{{"time":"t1","event":"location","timestamp":1000,"speed":5,"navigation":{}}}"#, navigation(true)),
            r#"{"time":"t2","event":"location","timestamp":2000,"speed":5,"dropped":true}"#,
            &format!(r#"{{"time":"t3","event":"location","timestamp":3000,"speed":null,"navigation":{}}}"#, navigation(false)),
        ]);

        // 実行
        let points = points(&lines);

        // 確かめ
        assert_eq!(points.len(), 1);
        assert_eq!(points[0].seconds, 1.0);
        assert_eq!(points[0].speed, 5.0);
        assert_eq!(points[0].maneuver.as_deref(), Some("turn-0001"));
        assert_eq!(points[0].remaining, Some(120.5));
        assert!(points[0].on_route);
    }

    /// テスト用の点。ルート "r" に乗っていて、速さ 5 m/s
    fn point(seconds: f64, maneuver: &str, remaining: f64) -> Point {
        Point {
            seconds,
            speed: 5.0,
            route: "r".to_string(),
            maneuver: Some(maneuver.to_string()),
            remaining: Some(remaining),
            on_route: true,
            predicted: None,
        }
    }

    #[test]
    fn 曲がる所が変わったら時刻の差が答えになる() {
        // 準備
        let points = vec![
            point(10.0, "turn-0003", 180.0),
            point(11.0, "turn-0003", 172.0),
            point(34.5, "turn-0004", 410.0),
        ];

        // 実行
        let sample = label(&points, 0);

        // 確かめ
        assert_eq!(sample, Ok(Sample { remaining: 180.0, speed: 5.0, seconds: 24.5 }));
    }

    #[test]
    fn 曲がる所を過ぎる前に記録が終わったら使わない() {
        // 準備
        let points = vec![point(10.0, "turn-0003", 180.0), point(11.0, "turn-0003", 172.0)];

        // 実行
        let sample = label(&points, 0);

        // 確かめ
        assert_eq!(sample, Err(Skip::NotPassed));
    }

    #[test]
    fn 途中でルートが変わったら使わない() {
        // 準備
        let mut rerouted = point(12.0, "turn-0000", 300.0);
        rerouted.route = "r2".to_string();
        let points = vec![point(10.0, "turn-0003", 180.0), rerouted];

        // 実行
        let sample = label(&points, 0);

        // 確かめ
        assert_eq!(sample, Err(Skip::Rerouted));
    }

    #[test]
    fn 途中で30秒より長く途切れたら使わない() {
        // 準備
        let points = vec![
            point(10.0, "turn-0003", 180.0),
            point(50.0, "turn-0003", 20.0),
            point(52.0, "turn-0004", 410.0),
        ];

        // 実行
        let sample = label(&points, 0);

        // 確かめ
        assert_eq!(sample, Err(Skip::Gap));
    }

    #[test]
    fn 速さが分からなければ使わない() {
        // 準備
        let mut unknown = point(10.0, "turn-0003", 180.0);
        unknown.speed = -1.0;
        let points = vec![unknown, point(30.0, "turn-0004", 410.0)];

        // 実行
        let sample = label(&points, 0);

        // 確かめ
        assert_eq!(sample, Err(Skip::UnknownSpeed));
    }

    #[test]
    fn 曲がる所が遠すぎたら使わない() {
        // 準備
        let points = vec![point(10.0, "turn-0003", 1500.0), point(200.0, "turn-0004", 410.0)];

        // 実行
        let sample = label(&points, 0);

        // 確かめ
        assert_eq!(sample, Err(Skip::TooFar));
    }

    /// テスト用の組
    fn row(ride: &str, remaining: f64, speed: f64, seconds: f64) -> Row {
        Row { ride: ride.to_string(), remaining, speed, seconds }
    }

    #[test]
    fn 組の1行を読む() {
        // 準備
        let line = "2026-01-01-000000,180.0,5.00,24.5";

        // 実行
        let parsed = parse_row(line).unwrap();

        // 確かめ
        assert_eq!(parsed, row("2026-01-01-000000", 180.0, 5.0, 24.5));
    }

    #[test]
    fn 項目の数が違う行は読めない() {
        // 準備
        let line = "2026-01-01-000000,180.0,5.00";

        // 実行
        let parsed = parse_row(line);

        // 確かめ
        assert!(parsed.is_err());
    }

    #[test]
    fn 新しい方の走行を試す用にする() {
        // 準備（並びは古い順とは限らない）
        let rows = vec![
            row("2026-01-03-000000", 1.0, 1.0, 1.0),
            row("2026-01-01-000000", 1.0, 1.0, 1.0),
            row("2026-01-02-000000", 1.0, 1.0, 1.0),
            row("2026-01-03-000000", 1.0, 1.0, 1.0),
        ];

        // 実行
        let test = test_rides(&rows);

        // 確かめ
        assert_eq!(test, vec!["2026-01-02-000000", "2026-01-03-000000"]);
    }

    #[test]
    fn 平均の外れを測る() {
        // 準備
        let a = row("r", 0.0, 1.0, 10.0);
        let b = row("r", 0.0, 1.0, 20.0);

        // 実行（いつも 12 秒と言う）
        let error = mean_absolute_error(&[&a, &b], |_row| 12.0);

        // 確かめ（外れは 2 秒と 8 秒）
        assert_eq!(error, 5.0);
    }

    #[test]
    fn 線形回帰は直線の答えをほぼそのまま学ぶ() {
        // 準備（答え = 3 + 2 × 数0 + 0.5 × 数1）
        let xs: Vec<[f64; FEATURE_COUNT]> =
            (0..50).map(|i| [i as f64, ((i * 7) % 13) as f64 * 10.0]).collect();
        let ys: Vec<f64> = xs.iter().map(|x| 3.0 + 2.0 * x[0] + 0.5 * x[1]).collect();

        // 実行
        let model = train_linear(&xs, &ys, 2000, 0.1);

        // 確かめ
        let (constant, weights) = model.unscaled();
        assert!((constant - 3.0).abs() < 1e-6, "定数 {constant}");
        assert!((weights[0] - 2.0).abs() < 1e-6, "掛ける数0 {}", weights[0]);
        assert!((weights[1] - 0.5).abs() < 1e-6, "掛ける数1 {}", weights[1]);
        assert!((model.predict(&[10.0, 20.0]) - 33.0).abs() < 1e-6);
    }

    #[test]
    fn 逆伝播の勾配は少し動かして測った傾きと合う() {
        // 準備（重みを 1 つずつ少し動かし、誤差の変わり方から傾きを測って比べる。手で書いた逆伝播の確かめの定番）
        let model = Mlp {
            input_means: [0.0; INPUT_COUNT],
            input_deviations: [1.0; INPUT_COUNT],
            hidden_weights: vec![[0.3, -0.2, 0.5], [-0.4, 0.1, 0.2]],
            hidden_biases: vec![0.1, -0.3],
            output_weights: vec![0.7, -0.6],
            output_bias: 0.05,
            output_mean: 0.0,
            output_deviation: 1.0,
        };
        let x = [0.5, -1.2, 0.8];
        let target = 0.3;
        let loss = |m: &Mlp| (m.forward(&x).1 - target).powi(2) / 2.0;
        let numeric = |change: &dyn Fn(&mut Mlp)| {
            let mut moved = model.clone();
            change(&mut moved);
            (loss(&moved) - loss(&model)) / 1e-6
        };

        // 実行
        let analytic = gradients(&model, &x, target);

        // 確かめ
        let close = |a: f64, b: f64| (a - b).abs() < 1e-4;
        assert!(close(analytic.output_bias, numeric(&|m| m.output_bias += 1e-6)));
        for j in 0..2 {
            assert!(close(analytic.output_weights[j], numeric(&|m| m.output_weights[j] += 1e-6)));
            assert!(close(analytic.hidden_biases[j], numeric(&|m| m.hidden_biases[j] += 1e-6)));
            for k in 0..INPUT_COUNT {
                assert!(close(analytic.hidden_weights[j][k], numeric(&|m| m.hidden_weights[j][k] += 1e-6)));
            }
        }
    }

    #[test]
    fn ニューラルネットは曲がった答えを線形回帰より良く学ぶ() {
        // 準備（答え = 距離 ÷ 速さ。直線では表せない形）
        let mut xs: Vec<[f64; INPUT_COUNT]> = Vec::new();
        let mut ys: Vec<f64> = Vec::new();
        for remaining in (50..=500).step_by(50) {
            for speed in [2.0, 4.0, 8.0, 12.0] {
                xs.push([remaining as f64, speed, 0.0]); // 3 つ目（距離 ÷ 速さ）は、わざと 0 にして使わせない
                ys.push(remaining as f64 / speed);
            }
        }
        let linear_inputs: Vec<[f64; FEATURE_COUNT]> = xs.iter().map(|x| [x[0], x[1]]).collect();
        let settings = MlpSettings { hidden: 8, epochs: 2000, batch: 8, learning_rate: 0.05, seed: 1 };

        // 実行
        let network = train_mlp(&xs, &ys, &settings);
        let linear = train_linear(&linear_inputs, &ys, 2000, 0.1);

        // 確かめ
        let network_error: f64 = xs.iter().zip(&ys).map(|(x, y)| {
            let (_, output) = network.forward(&network.scale(x));
            (output * network.output_deviation + network.output_mean - y).abs()
        }).sum::<f64>() / ys.len() as f64;
        let linear_error: f64 = linear_inputs.iter().zip(&ys).map(|(x, y)| (linear.predict(x) - y).abs()).sum::<f64>() / ys.len() as f64;
        assert!(network_error < linear_error / 3.0, "ニューラルネット {network_error}、線形回帰 {linear_error}");
    }

    #[test]
    fn 混ぜても中身は同じで種が同じなら並びも同じ() {
        // 準備
        let mut a: Vec<u32> = (0..20).collect();
        let mut b: Vec<u32> = (0..20).collect();

        // 実行
        Random(7).shuffle(&mut a);
        Random(7).shuffle(&mut b);

        // 確かめ
        assert_eq!(a, b);
        assert_ne!(a, (0..20).collect::<Vec<u32>>());
        let mut sorted = a.clone();
        sorted.sort();
        assert_eq!(sorted, (0..20).collect::<Vec<u32>>());
    }

    #[test]
    fn 位置の記録から予測した秒数を読む() {
        // 準備
        let lines = read(&[
            r#"{"time":"t1","event":"location","timestamp":1000,"speed":5,"navigation":{"routeComputedAt":"r","used":true,"nextManeuverId":"turn-0001","remainingMeters":120.5,"offRoute":{"status":"on"}},"predictedSeconds":21.5}"#,
        ]);

        // 実行
        let points = points(&lines);

        // 確かめ
        assert_eq!(points[0].predicted, Some(21.5));
    }
}
