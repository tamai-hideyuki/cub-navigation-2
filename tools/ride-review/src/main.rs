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

/// これより遠い曲がる所は、組にしない（m）
const MAXIMUM_REMAINING_METERS: f64 = 1000.0;
/// 位置がこれより長く途切れたら、答えの秒数が当てにならないので組にしない（秒）
const MAXIMUM_GAP_SECONDS: f64 = 30.0;

/// 記録の行から、ナビが使った位置だけを取り出す
fn points(lines: &[LogLine]) -> Vec<Point> {
    let mut points: Vec<Point> = Vec::new();
    for line in lines {
        // if let で、Location で navigation があるときだけ中に入る
        if let Event::Location { timestamp, speed, navigation: Some(navigation) } = &line.event {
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
    let usage = "使い方: ride-review check <記録>... / ride-review samples <記録>...";
    let command = args.get(1).context(usage)?;
    let paths = &args[2..];
    if paths.is_empty() {
        bail!("記録のファイルを渡してください（{usage}）");
    }

    // 文字列で match するときは、.as_str() で &str にする
    match command.as_str() {
        "check" => run_check(paths),
        "samples" => run_samples(paths),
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
}
