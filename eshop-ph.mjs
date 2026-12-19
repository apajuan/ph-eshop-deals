#!/usr/bin/env node
// PH eShop deals: a small local browser for the Philippine Nintendo eShop,
// plus the US, Japan and Singapore eShops that Filipino players also use.
//
//   node eshop-ph.mjs              start the page at http://localhost:8787
//   node eshop-ph.mjs --build      write games-<store>.json for every store and stop
//   node eshop-ph.mjs --build jp   only rebuild the stores named (comma-separated)
//   PORT=9000 node eshop-ph.mjs    use another port
//
// Needs Node 18 or newer. No packages to install.
//
// Where the data comes from:
//   - Philippines, Singapore and Japan: the search service that Nintendo's Asian
//     websites use for their own game lists (search.nintendo.jp). Sale prices and
//     sale end dates there match Nintendo's price API exactly.
//   - US: the search index behind nintendo.com/us/store (Algolia). It holds prices,
//     sale end dates and the US store's own popularity ranking.
//   - Popularity outside the US: the Asian stores don't publish a ranking, so each
//     game is matched to Nintendo of Europe's download ranking (downloads_rank_i),
//     by product code first and by title second. Games with no match sort last.
//   - Japan's list has Japanese titles. Each game gets its English title from the
//     Singapore store, or else the European one, matched by product code.

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8787;
const MAX_AGE_MS = 3 * 60 * 60 * 1000; // refresh data after 3 hours

export const STORES = ['ph', 'us', 'jp', 'sg'];
const ASIA = { ph: 'nintendo_soft_ph', sg: 'nintendo_soft_sg', jp: 'nintendo_soft' };
// Every list on search.nintendo.jp gives times in Japan time, whatever the store:
// a PH sale that ends at 23:59:59 Manila time is listed as "00:59:59" the next day.
const FEED_TZ = '+09:00';
const dataFile = store => path.join(DIR, `games-${store}.json`);

const ASIA_SEARCH = feed => `https://search.nintendo.jp/${feed}/search.json`;
const EU_SEARCH = 'https://searching.nintendo-europe.com/en/select';
// The US store's public search index. The app ID and search-only key are the
// ones nintendo.com/us/store itself sends from the browser.
const US_INDEX = 'https://U3B6GR4UA3-dsn.algolia.net/1/indexes/';
const US_HEADERS = {
  'X-Algolia-Application-Id': 'U3B6GR4UA3',
  'X-Algolia-API-Key': 'a29c6927638bfd8cee23993e51e721c9',
  'Content-Type': 'application/json',
};
const PLATFORMS = { '1_HAC': 'Switch', '05_BEE': 'Switch 2' };
const DLC_FORMS = new Set(['DL_DLC', 'DLC']);

async function getJSON(url, init = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { ...init, headers: { 'User-Agent': 'Mozilla/5.0 (eshop-ph local tool)', ...init.headers } });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}: ${(await res.text()).slice(0, 200)}`);
      return await res.json();
    } catch (err) {
      if (attempt >= 3) throw err;
      await new Promise(r => setTimeout(r, 1000 * attempt));
    }
  }
}

const norm = t => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
// "2027-01-05 00:59:59" in Japan time -> ISO string with offset
const feedTime = s => (s ? s.replace(' ', 'T') + FEED_TZ : null);
// Product codes look like HACPAB6PA or BEEPAAAAA; the 4 letters after the
// platform and type letters are shared by every region's version of a game.
const codeOf = s => (s && s.length >= 4 ? s.slice(0, 4) : null);

// ---------- Nintendo of Europe: popularity ranking and English titles ----------

let euCache = null;
async function fetchEU() {
  if (euCache && Date.now() - euCache.at < MAX_AGE_MS) return euCache.promise;
  const promise = (async () => {
    const docs = [];
    for (let start = 0; ; ) {
      const q = new URLSearchParams({
        q: '*',
        fq: 'type:GAME AND (playable_on_txt:"HAC" OR playable_on_txt:"BEE")',
        fl: 'title,downloads_rank_i,product_code_txt',
        rows: '2000', start: String(start), wt: 'json',
      });
      const d = await getJSON(`${EU_SEARCH}?${q}`);
      const got = d?.response?.docs || [];
      docs.push(...got);
      start += got.length;
      if (!got.length || start >= d.response.numFound) break;
    }
    // Lower downloads_rank_i means more downloads. Keep the best rank per key.
    const rankByCode = new Map(), rankByTitle = new Map(), titleByCode = new Map();
    const keep = (m, k, r) => { if (k && (!m.has(k) || r < m.get(k))) m.set(k, r); };
    for (const e of docs) {
      const codes = (e.product_code_txt || []).filter(pc => pc.length >= 8).map(pc => pc.slice(4, 8));
      for (const c of codes) if (!titleByCode.has(c)) titleByCode.set(c, e.title);
      const r = e.downloads_rank_i;
      if (!r) continue;
      for (const c of codes) keep(rankByCode, c, r);
      keep(rankByTitle, norm(e.title), r);
    }
    return { rankByCode, rankByTitle, titleByCode };
  })();
  euCache = { at: Date.now(), promise };
  promise.catch(() => { euCache = null; });
  return promise;
}

// ---------- Philippines, Singapore, Japan ----------

async function fetchAsia(feed) {
  const LIMIT = 400, AT_ONCE = 4;
  const page = (hard, n) => getJSON(`${ASIA_SEARCH(feed)}?${new URLSearchParams({ opt_osale: '1', opt_hard: hard, limit: String(LIMIT), page: String(n) })}`)
    .then(d => d?.result || {});
  const items = [];
  for (const hard of Object.keys(PLATFORMS)) {
    // The first page says how many games there are; fetch the rest a few at a time.
    const first = await page(hard, 1);
    items.push(...(first.items || []));
    const pages = Math.ceil((first.total || 0) / LIMIT);
    for (let n = 2; n <= pages; n += AT_ONCE) {
      const batch = [];
      for (let k = n; k < n + AT_ONCE && k <= pages; k++) batch.push(page(hard, k));
      for (const r of await Promise.all(batch)) items.push(...(r.items || []));
    }
  }
  return items;
}

// Japan's genre names, in English.
const JP_GENRES = {
  'アクション': 'Action', 'アドベンチャー': 'Adventure', 'ロールプレイング': 'Role-Playing',
  'シミュレーション': 'Simulation', 'パズル': 'Puzzle', 'シューティング': 'Shooter',
  'スポーツ': 'Sports', 'レース': 'Racing', 'パーティー': 'Party', 'テーブル': 'Board Game',
  'ストラテジー': 'Strategy', '格闘': 'Fighting', 'リズム': 'Music', '音楽': 'Music',
  '学習': 'Education', 'トレーニング': 'Training', '実用': 'Utility', 'コミュニケーション': 'Communication',
  'その他': 'Other', 'アーケード': 'Arcade', 'ボードゲーム': 'Board Game', 'ホラー': 'Horror',
  'ビジュアルノベル': 'Visual Novel', 'ノベル': 'Visual Novel', 'クイズ': 'Quiz', 'ライフスタイル': 'Lifestyle',
  'フィットネス': 'Fitness', 'プラットフォーマー': 'Platformer', 'ローグライク': 'Roguelike',
};

async function buildAsia(store) {
  const [items, eu, sg] = await Promise.all([
    fetchAsia(ASIA[store]),
    fetchEU(),
    store === 'jp' ? fetchAsia(ASIA.sg) : null,
  ]);
  // Japan only: English titles from Singapore's list, by product code.
  const sgTitle = new Map();
  for (const i of sg || []) { const c = codeOf(i.icode); if (c && !sgTitle.has(c)) sgTitle.set(c, i.title); }

  const seen = new Set();
  const games = [];
  for (const i of items) {
    if (i.current_price == null || i.price == null) continue;          // physical-only listings
    if (!['onsale', 'preorder'].includes(i.ssitu)) continue;
    if (DLC_FORMS.has(i.sform)) continue;
    if (!PLATFORMS[i.hard]) continue;
    if (!i.nsuid || seen.has(i.nsuid)) continue;
    seen.add(i.nsuid);
    const code = codeOf(i.icode);
    let title = i.title, alt = null, genres = i.genre || [];
    if (store === 'jp') {
      const en = sgTitle.get(code) || eu.titleByCode.get(code);
      if (en && en !== i.title) { alt = i.title; title = en; }
      genres = [...new Set(genres.map(g => JP_GENRES[g] || g))];
    }
    const euRank = eu.rankByCode.get(code) ?? eu.rankByTitle.get(norm(title)) ?? null;
    const onSale = i.sprice != null && i.sprice < i.price;
    const g = {
      id: i.nsuid,
      title,
      platform: PLATFORMS[i.hard],
      maker: i.maker || '',
      genres,
      price: i.price,
      sale: onSale ? i.sprice : null,
      off: onSale && i.price > 0 ? Math.round((1 - i.sprice / i.price) * 100) : 0,
      saleEnd: onSale ? feedTime(i.sedate) : null,
      released: feedTime(i.dsdate) || feedTime(i.pdate),
      preorder: i.ssitu === 'preorder',
      rank: euRank,
      img: i.iurl && !String(i.iurl).startsWith('http') ? i.iurl : null,
      colors: (i.dcolors || []).slice(0, 3),
    };
    if (alt) g.alt = alt;
    games.push(g);
  }
  return games;
}

// ---------- US ----------

const US_FILTER = 'editions:"Digital" AND NOT topLevelFilters:"DLC" AND (corePlatforms:"Nintendo Switch" OR corePlatforms:"Nintendo Switch 2")';
const US_FIELDS = 'title,nsuid,url,price,eshopDetails,corePlatforms,gameGenreLabels,softwarePublisher,releaseDate,productImage,popularityRank,availability';
const US_MAX = 1000; // Algolia returns at most 1,000 hits per query

async function usQuery(params, index = 'store_game_en_us') {
  // The index groups related products (distinct); turn that off so every game
  // counts once in nbHits and a page can hold 1,000 hits.
  const q = new URLSearchParams({ query: '', distinct: 'false', ...params });
  return getJSON(US_INDEX + index + '/query', {
    method: 'POST', headers: US_HEADERS, body: JSON.stringify({ params: q.toString() }),
  });
}

// Fetch every hit matching filters + numericFilters. Algolia stops at 1,000 per
// query, so big groups are split: first by price, then (for a single price with
// more than 1,000 games, such as $4.99) by age rating, and last by reading the
// group from both ends of the A–Z and Z–A indexes, which covers up to 2,000.
async function usFetchAll(filters, lo = 0, hi = 100000, out = new Map(), warn = []) {
  const nf = JSON.stringify([`price.finalPrice>=${lo / 100}`, `price.finalPrice<=${hi / 100}`]);
  const base = { filters, numericFilters: nf };
  const head = await usQuery({ ...base, hitsPerPage: '0', facets: '["contentRatingCode"]' });
  const n = head.nbHits;
  const add = d => { for (const h of d.hits || []) if (h.nsuid) out.set(h.nsuid, h); };
  const grab = async (params, index) => add(await usQuery({ ...params, hitsPerPage: String(US_MAX), attributesToRetrieve: US_FIELDS }, index));
  if (n === 0) return out;
  if (n <= US_MAX) { await grab(base); return out; }
  if (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    await usFetchAll(filters, lo, mid, out, warn);
    await usFetchAll(filters, mid + 1, hi, out, warn);
    return out;
  }
  // One price, too many games: split by age rating, plus a group for unrated games.
  const ratings = Object.keys(head.facets?.contentRatingCode || {});
  const groups = ratings.map(r => `${filters} AND contentRatingCode:"${r}"`);
  groups.push(`${filters}${ratings.map(r => ` AND NOT contentRatingCode:"${r}"`).join('')}`);
  for (const f of groups) {
    const p = { filters: f, numericFilters: nf };
    const c = (await usQuery({ ...p, hitsPerPage: '0' })).nbHits;
    if (c === 0) continue;
    if (c <= US_MAX) { await grab(p); continue; }
    await grab(p, 'store_game_en_us_title_asc');
    await grab(p, 'store_game_en_us_title_des');
    if (c > 2 * US_MAX) warn.push(`${c - 2 * US_MAX} US games at $${lo / 100} could not be read`);
  }
  return out;
}

async function buildUS() {
  const warn = [];
  const hits = await usFetchAll(US_FILTER, 0, 100000, new Map(), warn);
  for (const w of warn) console.warn('Warning: ' + w);
  const games = [];
  for (const h of hits.values()) {
    const p = h.price || {}, e = h.eshopDetails || {};
    const reg = p.regPrice ?? e.regularPrice, now = p.finalPrice ?? reg;
    if (reg == null || now == null) continue;
    const onSale = now < reg;
    const g = {
      id: h.nsuid,
      title: h.title,
      platform: (h.corePlatforms || []).includes('Nintendo Switch 2') ? 'Switch 2' : 'Switch',
      maker: h.softwarePublisher || '',
      genres: h.gameGenreLabels || [],
      price: reg,
      sale: onSale ? now : null,
      off: onSale && reg > 0 ? Math.round((1 - now / reg) * 100) : 0,
      saleEnd: onSale ? e.discountPriceEnd || null : null,
      released: h.releaseDate || null,
      preorder: !!e.isPreorderable || (h.availability || []).includes('Pre-order'),
      rank: h.popularityRank ?? null,
      img: h.productImage || null,
      colors: [],
    };
    if (h.url) g.url = h.url;
    games.push(g);
  }
  return games;
}

// ---------- Build and cache ----------

export async function buildData(store) {
  const games = store === 'us' ? await buildUS() : await buildAsia(store);
  // Turn the source ranking into a rank within this store's list: 1 = most popular.
  games.filter(g => g.rank != null)
    .sort((a, b) => a.rank - b.rank)
    .forEach((g, n) => { g.pop = n + 1; });
  for (const g of games) { if (g.pop == null) g.pop = null; delete g.rank; }

  return {
    updated: new Date().toISOString(),
    store,
    schedule: process.env.SCHEDULE || null, // 'daily' when built by the GitHub workflow
    matched: games.filter(g => g.pop != null).length,
    games,
  };
}

async function readCached(store) {
  try {
    const d = JSON.parse(await fs.readFile(dataFile(store), 'utf8'));
    return Date.now() - Date.parse(d.updated) < MAX_AGE_MS ? d : null;
  } catch { return null; }
}

const pending = new Map();
async function getData(store, force = false) {
  if (!force) { const c = await readCached(store); if (c) return c; }
  if (!pending.has(store)) {
    pending.set(store, (async () => {
      const t = Date.now();
      console.log(`Fetching the ${store.toUpperCase()} catalogue...`);
      const d = await buildData(store);
      await fs.writeFile(dataFile(store), JSON.stringify(d));
      console.log(`${store.toUpperCase()}: ${d.games.length} games, ${d.games.filter(g => g.sale != null).length} on sale, ${d.matched} ranked (${((Date.now() - t) / 1000).toFixed(1)}s)`);
      return d;
    })().finally(() => pending.delete(store)));
  }
  return pending.get(store);
}

async function serve() {
  await getData('ph');
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const m = url.pathname.match(/^\/games-([a-z]{2})\.json$/);
    try {
      if (url.pathname === '/' || url.pathname === '/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(await fs.readFile(path.join(DIR, 'index.html')));
      } else if (m && STORES.includes(m[1])) {
        const d = await getData(m[1], url.searchParams.has('refresh'));
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(d));
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found');
      }
    } catch (err) {
      console.error(err);
      res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end('Could not reach Nintendo: ' + err.message);
    }
  });
  server.listen(PORT, '127.0.0.1', () => console.log(`Open http://localhost:${PORT} (Ctrl+C to stop)`));
}

// Build each store on its own, so one store's outage doesn't stop the others.
// The Philippine store is the main one: the build fails only if it fails.
async function buildAll(stores) {
  let phFailed = false;
  for (const s of stores) {
    try { await getData(s, true); }
    catch (err) {
      if (s === 'ph') phFailed = true;
      const msg = `Could not build the ${s.toUpperCase()} store: ${err.message}`;
      console.error(process.env.GITHUB_ACTIONS ? `::warning::${msg}` : msg);
    }
  }
  if (phFailed) process.exit(1);
}

const bi = process.argv.indexOf('--build');
if (bi !== -1) {
  const arg = process.argv[bi + 1];
  const stores = arg && !arg.startsWith('-') ? arg.split(',').filter(s => STORES.includes(s)) : STORES;
  buildAll(stores.length ? stores : STORES).catch(err => { console.error(err); process.exit(1); });
} else {
  serve().catch(err => { console.error(err); process.exit(1); });
}
