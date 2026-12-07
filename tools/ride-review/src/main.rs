/// 使う道具を読み込む
/// ファイルを開くためのFile
use std::fs::File;
/// BufReader は、ファイルをまとめて少しずつ読み込みます。1 文字ずつ読むより速く読めます。
/// BufRead は、.lines()（1 行ずつ取り出す）を使えるようにするためのトレイト
use std::io::{BufRead, BufReader};
/// Result は「成功するか、エラーで失敗するか」を表す型
/// Context は、エラーに説明文を足す .context() を使えるようにするトレイト
use anyhow::{Context, Result};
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
    /// 上に無い出来事（location、announce など）は全部ここに入る。これが無いと知らない行で止まる
    #[serde(other)]
    Other,
}

/// 記録の 1 行。型に書いていない項目（座標など）は読まずに飛ばす
#[derive(Deserialize)]
struct LogLine {
    time: String,
    /// JSON は 1 段なのに、型は LogLine の中に Event がある 2 段。flatten は「同じ段にあるものとして読んで」という指示
    #[serde(flatten)]
    event: Event,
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
            Event::Other => {}
        }
    }

    if let Some(clip_id) = playing {
        problems.push(format!("{clip_id} が終わらないまま記録が終わった"));
    }
    problems
}

/// fn main() は、プログラムが始まる所
/// -> Result<()> は「成功したら空っぽ () を返し、失敗したらエラーを返す」という意味
fn main() -> Result<()> {
    let path = std::env::args().nth(1).context("記録のファイルを渡してください")?;
    let file = File::open(&path).with_context(|| format!("{path} を開けません"))?;

    // まず全部の行を貯めてから、まとめて確かめる
    let mut lines: Vec<LogLine> = Vec::new();
    for (index, line) in BufReader::new(file).lines().enumerate() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let parsed: LogLine = serde_json::from_str(&line)
            .with_context(|| format!("{} 行目が読めません", index + 1))?;
        lines.push(parsed);
    }

    let problems = check(&lines);
    if problems.is_empty() {
        println!("問題なし（{} 行）", lines.len());
    }
    for problem in &problems {
        println!("{problem}");
    }
    Ok(())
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
}
