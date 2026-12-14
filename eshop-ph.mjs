#!/usr/bin/env node
// PH eShop deals: a small local browser for the Philippine Nintendo eShop.
//
//   node eshop-ph.mjs            start the page at http://localhost:8787
//   node eshop-ph.mjs --build    write games.json next to index.html and stop
//   PORT=9000 node eshop-ph.mjs  use another port
//
// Needs Node 18 or newer. No packages to install.
//
// Where the data comes from:
//   - Games and peso prices: the search service that nintendo.com/ph uses for its
//     own game list (search.nintendo.jp/nintendo_soft_ph). Sale prices and sale
//     end dates there match Nintendo's price API exactly.
//   - Popularity: the PH store does not publish a ranking, so each game is matched
//     to Nintendo of Europe's download ranking (downloads_rank_i), by product code
//     first and by title second. Games with no match sort last.

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const DATA_FILE = path.join(DIR, 'games.json');
const PORT = Number(process.env.PORT) || 8787;
const MAX_AGE_MS = 3 * 60 * 60 * 1000; // refresh data after 3 hours

const PH_SEARCH = 'https://search.nintendo.jp/nintendo_soft_ph/search.json';
const EU_SEARCH = 'https://searching.nintendo-europe.com/en/select';
const PLATFORMS = { '1_HAC': 'Switch', '05_BEE': 'Switch 2' };

async function getJSON(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (eshop-ph local tool)' } });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.json();
    } catch (err) {
      if (attempt >= 3) throw err;
      await new Promise(r => setTimeout(r, 1000 * attempt));
    }
  }
}

async function fetchPH() {
  const items = [];
  for (const hard of Object.keys(PLATFORMS)) {
    for (let page = 1; ; page++) {
      const q = new URLSearchParams({ opt_osale: '1', opt_hard: hard, limit: '400', page: String(page) });
      const d = await getJSON(`${PH_SEARCH}?${q}`);
      const got = d?.result?.items || [];
      items.push(...got);
      if (got.length < 400) break;
    }
  }
  return items;
}

async function fetchEU() {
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
  return docs;
}

const norm = t => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
// "2027-01-05 00:59:59" in Philippine time -> ISO string with offset
const phTime = s => (s ? s.replace(' ', 'T') + '+08:00' : null);

export async function buildData() {
  const [ph, eu] = await Promise.all([fetchPH(), fetchEU()]);

  // Lower downloads_rank_i means more downloads. Keep the best rank per key.
  const byCode = new Map(), byTitle = new Map();
  const keep = (m, k, r) => { if (k && (!m.has(k) || r < m.get(k))) m.set(k, r); };
  for (const e of eu) {
    const r = e.downloads_rank_i;
    if (!r) continue;
    for (const pc of e.product_code_txt || []) if (pc.length >= 8) keep(byCode, pc.slice(4, 8), r);
    keep(byTitle, norm(e.title), r);
  }

  const seen = new Set();
  const games = [];
  for (const i of ph) {
    if (i.current_price == null || i.price == null) continue;          // physical-only listings
    if (!['onsale', 'preorder'].includes(i.ssitu)) continue;
    if (!i.nsuid || seen.has(i.nsuid)) continue;
    seen.add(i.nsuid);
    const code = (i.icode || '').slice(0, 4);
    const euRank = byCode.get(code) ?? byTitle.get(norm(i.title)) ?? null;
    const onSale = i.sprice != null && i.sprice < i.price;
    games.push({
      id: i.nsuid,
      title: i.title,
      platform: PLATFORMS[i.hard] || i.hard,
      kind: i.sform_n || '',
      maker: i.maker || '',
      genres: i.genre || [],
      price: i.price,
      sale: onSale ? i.sprice : null,
      off: onSale && i.price > 0 ? Math.round((1 - i.sprice / i.price) * 100) : 0,
      saleStart: onSale ? phTime(i.ssdate) : null,
      saleEnd: onSale ? phTime(i.sedate) : null,
      released: phTime(i.dsdate) || (i.pdate ? phTime(i.pdate) : null),
      preorder: i.ssitu === 'preorder',
      euRank,
      img: i.iurl && !String(i.iurl).startsWith('http') ? i.iurl : null,
      colors: (i.dcolors || []).slice(0, 3),
    });
  }

  // Turn the Europe rank into a rank within the PH catalogue: 1 = most downloaded.
  games.filter(g => g.euRank != null)
    .sort((a, b) => a.euRank - b.euRank)
    .forEach((g, n) => { g.pop = n + 1; });
  for (const g of games) { if (g.pop == null) g.pop = null; delete g.euRank; }

  return {
    updated: new Date().toISOString(),
    store: 'PH',
    schedule: process.env.SCHEDULE || null, // 'daily' when built by the GitHub workflow
    matched: games.filter(g => g.pop != null).length,
    games,
  };
}

async function readCached() {
  try {
    const d = JSON.parse(await fs.readFile(DATA_FILE, 'utf8'));
    return Date.now() - Date.parse(d.updated) < MAX_AGE_MS ? d : null;
  } catch { return null; }
}

let pending = null;
async function getData(force = false) {
  if (!force) { const c = await readCached(); if (c) return c; }
  if (!pending) {
    pending = (async () => {
      process.stdout.write('Fetching the PH catalogue and popularity data... ');
      const t = Date.now();
      const d = await buildData();
      await fs.writeFile(DATA_FILE, JSON.stringify(d));
      console.log(`${d.games.length} games, ${d.games.filter(g => g.sale != null).length} on sale (${((Date.now() - t) / 1000).toFixed(1)}s)`);
      return d;
    })().finally(() => { pending = null; });
  }
  return pending;
}

async function serve() {
  await getData();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/' || url.pathname === '/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(await fs.readFile(path.join(DIR, 'index.html')));
      } else if (url.pathname === '/games.json') {
        const d = await getData(url.searchParams.has('refresh'));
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

if (process.argv.includes('--build')) {
  getData(true).catch(err => { console.error(err); process.exit(1); });
} else {
  serve().catch(err => { console.error(err); process.exit(1); });
}
