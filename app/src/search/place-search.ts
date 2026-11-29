// 端末の中の検索のデータ（Documents/search/search.sqlite、tiles/build_search.py で作る）で、目的地を名前で探す。通信は使わない
import { Directory, File, Paths } from 'expo-file-system';
import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';

import type { Coordinate } from '../routing/request';
import { normalizeSearchText } from './normalize';
import { rankPlaces, type Place, type RankedPlace } from './ranking';

export const SEARCH_DIRECTORY = new Directory(Paths.document, 'search');
export const SEARCH_DATABASE_FILE = new File(SEARCH_DIRECTORY, 'search.sqlite');

/** 並べ直す前に取り出す数。よく出る言葉（「駅」など）でも、優先度の高いものから取る */
const CANDIDATE_LIMIT = 400;
/**
 * それとは別に、今いる場所から近い順に取り出す数。合うものが多い言葉（チェーン店の名前など）では、
 * 優先度の順の 400 件に近くのものが入らないため（Issue #10）
 */
const NEAR_CANDIDATE_LIMIT = 100;
/** trigram は3文字から。2文字以下は LIKE で探す */
const TRIGRAM_MINIMUM_LENGTH = 3;

type PlaceRow = {
  id: number;
  name: string;
  readings: string | null;
  category: string;
  priority: number;
  city: string | null;
  address: string | null;
  longitude: number;
  latitude: number;
  extra: string | null;
  search_text: string;
};

let database: Promise<SQLiteDatabase> | null = null;

function open(): Promise<SQLiteDatabase> {
  if (!database) {
    const directory = decodeURIComponent(SEARCH_DIRECTORY.uri.replace('file://', '')).replace(
      /\/$/,
      '',
    );
    database = openDatabaseAsync('search.sqlite', { useNewConnection: true }, directory);
  }
  return database;
}

export function hasSearchData(): boolean {
  return SEARCH_DATABASE_FILE.exists;
}

export async function searchPlaces(
  query: string,
  here: Coordinate | null,
  limit = 30,
): Promise<RankedPlace[]> {
  const normalized = normalizeSearchText(query);
  if (normalized === '') return [];
  const db = await open();
  const [from, match] =
    normalized.length >= TRIGRAM_MINIMUM_LENGTH
      ? [
          'places_search s JOIN places p ON p.id = s.rowid WHERE places_search MATCH ?',
          `"${normalized.replace(/"/g, '""')}"`,
        ]
      : ['places p WHERE p.search_text LIKE ?', `%${normalized.replace(/[%_]/g, '')}%`];
  const rows = await db.getAllAsync<PlaceRow>(
    `SELECT p.* FROM ${from} ORDER BY p.priority DESC LIMIT ?`,
    [match, CANDIDATE_LIMIT],
  );
  if (here) {
    // 近さは緯度・経度の差で比べる（経度の 1 度は緯度の 1 度より短いので、cos で縮める）
    const longitudeScale = Math.cos((here.latitude * Math.PI) / 180) ** 2;
    const nearRows = await db.getAllAsync<PlaceRow>(
      `SELECT p.* FROM ${from}
       ORDER BY (p.latitude - ?) * (p.latitude - ?) + (p.longitude - ?) * (p.longitude - ?) * ?
       LIMIT ?`,
      [
        match,
        here.latitude,
        here.latitude,
        here.longitude,
        here.longitude,
        longitudeScale,
        NEAR_CANDIDATE_LIMIT,
      ],
    );
    const seen = new Set(rows.map((row) => row.id));
    for (const row of nearRows) if (!seen.has(row.id)) rows.push(row);
  }
  const places: Place[] = rows.map((row) => ({
    id: row.id,
    name: row.name,
    readings: row.readings,
    category: row.category,
    priority: row.priority,
    city: row.city,
    address: row.address,
    longitude: row.longitude,
    latitude: row.latitude,
    extra: row.extra,
    searchText: row.search_text,
  }));
  return rankPlaces(places, query, here, limit);
}
