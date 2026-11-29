// アプリに出す出典とライセンス（純粋なデータ）。目的地を決める画面の「出典とライセンス」と、走行中の画面の地図の出典に使う

/** 地図の上に小さく出す出典（地図の絵は OSM のデータを OpenMapTiles の形にしたもの） */
export const MAP_ATTRIBUTION = '© OpenStreetMap contributors · © OpenMapTiles';

/** JARTIC の利用の決まりで、出典と加工したことを書く（設計書 2 章） */
export const JARTIC_ATTRIBUTION =
  '出典: 公益財団法人日本道路交通情報センター「交通規制情報」を加工して作成';

export type Credit = { title: string; lines: string[] };

/** データの出典 */
export const DATA_CREDITS: Credit[] = [
  {
    title: '地図・道・場所の名前',
    lines: [
      '© OpenStreetMap contributors',
      'Open Database License（ODbL）のもとで使っています。https://www.openstreetmap.org/copyright',
    ],
  },
  {
    title: '地図の形',
    lines: ['© OpenMapTiles（https://openmaptiles.org/）'],
  },
  {
    title: '125cc 以下の通行止め',
    lines: [
      JARTIC_ATTRIBUTION,
      'https://www.jartic.or.jp/d/opendata/',
      '一部は、日本二輪車普及安全協会（JMPSA）が公開している一覧と突き合わせています。',
    ],
  },
  {
    title: '祝日（時間帯の規制に使う）',
    lines: ['内閣府「国民の祝日」のデータを加工して作成'],
  },
];

/** アプリに入っているもののライセンス */
export const SOFTWARE_CREDITS: Credit[] = [
  { title: 'Valhalla（ルートの計算）', lines: ['MIT License'] },
  { title: 'valhalla-mobile', lines: ['MIT License'] },
  { title: 'MapLibre Native', lines: ['BSD 2-Clause License'] },
  { title: 'MapLibre React Native', lines: ['MIT License'] },
  { title: 'React Native・Expo', lines: ['MIT License'] },
  { title: 'Noto Sans（地図の英数字）', lines: ['SIL Open Font License 1.1'] },
];
