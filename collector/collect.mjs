// 레퍼런스 아카이브 수집기
// 각 사이트의 RSS(새 글 목록) 또는 사이트맵을 읽어 제목·링크·대표 이미지 주소만 feeds.json에 모은다.
// 이미지는 내려받지 않는다. 사이트에서는 원본 주소에서 직접 불러오고, 카드를 누르면 원본 페이지로 간다.
import fs from 'node:fs/promises';

const UA = 'Mozilla/5.0 (compatible; ReferenceArchiveFeed/1.0; personal feed reader; +https://lizert0811.github.io/reference-archive/)';
const OUT = 'feeds.json';
const PER_SOURCE_MAX = 400;   // 한 곳당 최대 보관 개수
const PAGE_BUDGET = 40;       // 한 번 실행할 때 한 곳에서 새로 열어볼 페이지 수 (매일 조금씩 과거 작업까지 채움)
const TODAY = new Date().toISOString().slice(0, 10);

const sources = JSON.parse(await fs.readFile(new URL('./sources.json', import.meta.url), 'utf8'));
let db = { updated: '', sources: {}, items: [] };
try { db = JSON.parse(await fs.readFile(OUT, 'utf8')); } catch {}
const have = new Map((db.items || []).map(i => [i.id, i]));
const skip = new Set(db.skip || []);   // 로고뿐이라 뺀 항목: 다시 열지 않음

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url, ms = 20000) {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,application/xml,application/rss+xml,*/*' }, redirect: 'follow', signal: c.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return { text: await r.text(), url: r.url };
  } finally { clearTimeout(t); }
}
const dec = s => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n))
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .trim();
const strip = s => dec(s).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const tag = (x, n) => { const m = x.match(new RegExp(`<${n}(?:\\s[^>]*)?>([\\s\\S]*?)</${n}>`, 'i')); return m ? dec(m[1]) : ''; };
const attr = (x, re) => { const m = String(x || '').match(re); return m ? dec(m[1]) : ''; };
const abs = (u, base) => { try { return u ? new URL(u, base).href : ''; } catch { return ''; } };
const normDate = d => { const t = Date.parse(d || ''); return isNaN(t) ? '' : new Date(t).toISOString().slice(0, 10); };

function meta(html, base) {
  const pick = (...ps) => {
    for (const p of ps) {
      const a = new RegExp(`<meta[^>]+(?:property|name)=["']${p}["'][^>]*content=["']([^"']+)["']`, 'i');
      const b = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']${p}["']`, 'i');
      const m = html.match(a) || html.match(b); if (m) return dec(m[1]);
    }
    return '';
  };
  return {
    title: pick('og:title', 'twitter:title') || strip(tag(html, 'title')),
    img: abs(pick('og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src'), base),
    date: pick('article:published_time', 'article:modified_time', 'og:updated_time'),
  };
}

// robots.txt 존중: 막힌 경로는 열지 않는다
const robots = {};
async function allowed(u) {
  const { origin, pathname } = new URL(u);
  if (!(origin in robots)) {
    const rules = [];
    try {
      const { text } = await get(origin + '/robots.txt', 10000);
      let mine = false, sawRule = false;
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/#.*/, '').trim(); if (!line) continue;
        const i = line.indexOf(':'); if (i < 0) continue;
        const k = line.slice(0, i).trim().toLowerCase(), v = line.slice(i + 1).trim();
        if (k === 'user-agent') { if (sawRule) { mine = false; sawRule = false; } if (v === '*') mine = true; }
        else if (k === 'disallow' || k === 'allow') { sawRule = true; if (mine && k === 'disallow' && v) rules.push(new RegExp('^' + v.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*'))); }
      }
    } catch {}
    robots[origin] = rules;
  }
  const path = pathname + new URL(u).search;
  return !robots[origin].some(r => r.test(path));
}

function parseFeed(xml, base) {
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  return blocks.map(b => {
    const link = tag(b, 'link') || attr(b, /<link[^>]+rel=["']alternate["'][^>]*href=["']([^"']+)["']/i) || attr(b, /<link[^>]+href=["']([^"']+)["']/i);
    let img = attr(b, /<media:content[^>]+url=["']([^"']+)["']/i) || attr(b, /<media:thumbnail[^>]+url=["']([^"']+)["']/i)
      || attr(b, /<enclosure[^>]+url=["']([^"']+\.(?:jpe?g|png|webp|gif)[^"']*)["']/i);
    if (!img) { const body = tag(b, 'content:encoded') || tag(b, 'description') || tag(b, 'content') || tag(b, 'summary'); img = attr(body, /<img[^>]+src=["']([^"']+)["']/i); }
    return { title: strip(tag(b, 'title')), link: abs(link.trim(), base), img: abs(img, base), date: tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date') };
  }).filter(i => i.link);
}

async function findFeed(home) {
  const { text, url } = await get(home);
  const l = [...text.matchAll(/<link[^>]+>/gi)].map(x => x[0]).find(x => /rel=["']alternate["']/i.test(x) && /(rss|atom)\+xml/i.test(x) && !/(comments|podcast)/i.test(x));
  if (l) { const h = attr(l, /href=["']([^"']+)["']/i); if (h) return abs(h, url); }
  for (const p of ['feed/', 'feed', 'rss', 'rss.xml', 'atom.xml', 'index.xml', '/feed/', '/rss.xml']) {
    try { const r = await get(new URL(p, url).href, 10000); if (/<(rss|feed|rdf:RDF)[\s>]/i.test(r.text.slice(0, 3000))) return r.url; } catch {}
  }
  return '';
}

async function sitemapUrls(home, match) {
  const root = new URL(home).origin; let maps = [];
  try { const { text } = await get(root + '/robots.txt', 10000); maps = [...text.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map(m => m[1]); } catch {}
  if (!maps.length) maps = [root + '/sitemap.xml', root + '/sitemap_index.xml', root + '/wp-sitemap.xml'];
  const urls = [], seen = new Set(), re = match ? new RegExp(match, 'i') : null;
  async function walk(u, depth) {
    if (seen.has(u) || depth > 2 || seen.size > 20) return; seen.add(u);
    let text; try { ({ text } = await get(u, 20000)); } catch { return; }
    if (/<sitemapindex/i.test(text)) {
      const subs = [...text.matchAll(/<loc>([\s\S]*?)<\/loc>/gi)].map(m => dec(m[1]));
      const pref = re ? subs.filter(s => re.test(s) || /(project|work|post|page|product|book|portfolio)/i.test(s)) : [];
      for (const s of (pref.length ? pref : subs).slice(0, 10)) await walk(s, depth + 1);
    } else {
      for (const m of text.matchAll(/<url>([\s\S]*?)<\/url>/gi)) { const loc = tag(m[1], 'loc'); if (loc) urls.push({ link: loc, date: tag(m[1], 'lastmod') }); }
    }
  }
  for (const m of maps) await walk(m, 0);
  const pages = urls.filter(u => { try { const p = new URL(u.link); return p.pathname.length > 1 && !/\.(jpe?g|png|gif|webp|pdf|xml)$/i.test(p.pathname); } catch { return false; } });
  let picked = re ? pages.filter(u => re.test(new URL(u.link).pathname)) : pages;
  if (!picked.length) picked = pages;
  picked.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return picked;
}

for (const s of sources) {
  const st = { name: s.name, cat: s.cat, mode: '', found: 0, added: 0, total: 0, error: '' };
  try {
    let cands = [];
    if (s.mode !== 'sitemap') {
      const feed = s.feed || await findFeed(s.home).catch(e => { st.error = 'home ' + e.message; return ''; });
      if (feed) { try { const { text, url } = await get(feed); cands = parseFeed(text, url).slice(0, 60); st.mode = 'rss'; } catch (e) { st.error = 'feed ' + e.message; } }
    }
    if (s.mode !== 'rss') {
      const sm = await sitemapUrls(s.home, s.match);
      const known = new Set(cands.map(c => c.link));
      for (const u of sm) if (!known.has(u.link)) cands.push(u);
      if (sm.length) st.mode = st.mode ? st.mode + '+sitemap' : 'sitemap';
      if (!st.mode) st.mode = 'none';
    }
    st.found = cands.length;
    let opened = 0;
    for (const c of cands) {
      const id = s.id + ':' + c.link;
      if (have.has(id) || skip.has(id)) continue;
      if (!c.img || !c.title) {
        if (opened >= PAGE_BUDGET) continue;
        if (!(await allowed(c.link))) continue;
        opened++;
        try { const { text, url } = await get(c.link, 15000); const m = meta(text, url); c.title = c.title || m.title; c.img = c.img || m.img; c.date = c.date || m.date; } catch { continue; }
        await sleep(500);
      }
      if (!c.img) continue;
      have.set(id, { id, src: s.name, cat: s.cat, title: c.title || '', link: c.link, img: c.img, date: normDate(c.date), added: TODAY });
      st.added++;
    }
  } catch (e) { st.error = e.message; }
  // 같은 곳에서 3번 이상 반복되는 이미지는 사이트 기본 로고·대표 이미지이므로 뺀다
  const freq = {};
  for (const i of have.values()) if (i.src === s.name) freq[i.img] = (freq[i.img] || 0) + 1;
  for (const [k, i] of have) if (i.src === s.name && freq[i.img] >= 3) { have.delete(k); skip.add(k); }
  // 한 곳당 최신순 상한
  const mine = [...have.values()].filter(i => i.src === s.name).sort((a, b) => (b.date || b.added).localeCompare(a.date || a.added));
  for (const old of mine.slice(PER_SOURCE_MAX)) have.delete(old.id);
  st.total = Math.min(mine.length, PER_SOURCE_MAX);
  db.sources[s.name] = st;
  console.log(`${s.name.padEnd(24)} ${st.mode.padEnd(8)} found ${String(st.found).padStart(4)}  +${st.added}  total ${st.total} ${st.error}`);
}

db.updated = new Date().toISOString();
db.items = [...have.values()];
db.skip = [...skip];
await fs.writeFile(OUT, JSON.stringify(db));
console.log('items', db.items.length);
