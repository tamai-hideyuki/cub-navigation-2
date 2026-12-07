/// 使う道具を読み込む
/// BTreeMap（「名前 → 値」の表）を使えるようにする（std は Rust に最初から付いている標準ライブラリ）
use std::collections::BTreeMap;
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

/// 「この型を JSON から作れるようにするコードを、自動で書いて」という指示
#[derive(Deserialize)]

struct LogLine {
    event: String,
}

/// fn main() は、プログラムが始まる所
/// -> Result<()> は「成功したら空っぽ () を返し、失敗したらエラーを返す」という意味
fn main() -> Result<()> {
    let path = std::env::args().nth(1).context("記録のファイルを渡してください")?;
    let file = File::open(&path).with_context(|| format!("{path} を開けません"))?;

    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for (index, line) in BufReader::new(file).lines().enumerate() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let parsed: LogLine = serde_json::from_str(&line)
            .with_context(|| format!("{} 行目が読めません", index + 1))?;
        *counts.entry(parsed.event).or_insert(0) += 1;
    }

    for (event, count) in &counts {
        println!("{count:>6} {event}");
    }
    Ok(())
}

