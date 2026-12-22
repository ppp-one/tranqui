/* Tranqui place search, on the device. Finds streets, addresses and named places, and names a tapped point.
   Accepts full addresses as people write them, for example "Ptge. de Permanyer, 17, Eixample, 08009 Barcelona". */
(function (root) {
'use strict';
// Compare form of a text: lower case, no accents, only letters and digits. æ and ø are letters, not accented letters, so they need their own rule.
const norm = s => String(s).toLowerCase().replace(/æ/g, 'ae').replace(/ø/g, 'o').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
// The same, with the spelling rules of the city (see cities.js): "Gl. Kongevej" = "Gammel Kongevej".
const normFor = c => s => {
  let t = norm(s);
  for (const [a, b] of c.fold) t = t.replace(a, b);
  return Object.keys(c.short).length ? t.split(' ').map(w => Object.hasOwn(c.short, w) ? c.short[w] : w).join(' ') : t;
};
const AREA_KINDS = /^(City|Town|Village|Hamlet|Suburb|Neighbourhood|Quarter|Borough)$/;
// A sport word also matches a sports centre or pitch with no sport given (score 1, below an exact match).
// A place with another sport given (a skate park) does not match.
const SPORTS = new Set(('tennis tenis padel futbol football soccer basquet basket basketball volei volleyball natacio swimming piscina ' +
  'gym gimnas rugby hockey squash pickleball skate skateboard athletics atletisme boules petanca golf climbing escalada ' +
  'fodbold handbold badminton svomning svommehal klatring fitness').split(' '));
const SPORTY = new Set('sports sport esportiu esportiva esports poliesportiu pitch idraet idraetshal idraetsanlaeg idraetspark sportshal'.split(' '));
const M = 111320, CELL = 50;
const key = (x, y) => Math.floor(x / CELL) * 100003 + Math.floor(y / CELL);

function entry(norm, name, alt, sub, lat, lon, street) {
  const all = [name, ...(alt ? alt.split('|') : [])], words = [...new Set(all.flatMap(n => norm(n).split(' ')).filter(Boolean))];
  // initials: first letters of the name's words, for short forms such as CEM (Centre Esportiu Municipal)
  const sporty = words.some(w => SPORTY.has(w)) && !words.some(w => SPORTS.has(w));
  return { name, n: norm(name), words, sporty, joined: all.map(n => norm(n).replace(/ /g, '')), initials: norm(name).split(' ').map(w => w[0]).join(''), sub, street, lat, lon };
}

// places: see data.js. city: the search part of an entry in cities.js.
function index(places, city) {
  const norm = normFor(city), OPTIONAL = city.optional;
  const lat0 = places.streets.length ? places.streets[0].lat : 0, kx = Math.cos(lat0 * Math.PI / 180) * M;
  const xy = p => [p.lon * kx, p.lat * M], grid = new Map();
  const put = (kind, p) => { const [x, y] = xy(p); const k = key(x, y); (grid.get(k) || (grid.set(k, []), grid.get(k))).push([kind, p, x, y]); };
  const entries = [], addr = new Map(), area = new Set(city.region), areas = [];
  for (const s of places.streets) entries.push(entry(norm, s.name, '', 'Street', s.lat, s.lon, true));
  for (const p of places.pois) {
    const e = entry(norm, p.name, [p.alt, p.kind].filter(Boolean).join('|'), p.kind + (p.addr ? ' · ' + p.addr : ''), p.lat, p.lon, false);   // the kind is searchable: "bakery", "tennis"
    e.isArea = AREA_KINDS.test(p.kind);
    entries.push(e);
    put('poi', p);
    if (AREA_KINDS.test(p.kind)) {
      const ws = norm(p.name).split(' ').filter(w => w.length > 2 && !OPTIONAL.has(w));
      ws.forEach(w => area.add(w));
      if (ws.length) areas.push({ words: ws, lat: p.lat, lon: p.lon });
    }
  }
  for (const a of places.addrs) {
    const k = norm(a.street);
    (addr.get(k) || (addr.set(k, []), addr.get(k))).push(a);
    put('addr', a);
  }
  // Streets that only appear in addresses
  const named = new Set(entries.filter(e => e.street).map(e => e.n));
  for (const [k, list] of addr) if (!named.has(k)) { const a = list[list.length >> 1]; entries.push(entry(norm, a.street, '', 'Street', a.lat, a.lon, true)); }
  return { entries, addr, grid, kx, xy, area, areas, norm, city };
}

// Edit distance, stopping early above `max`.
function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let low = i;
    for (let j = 1; j <= b.length; j++) { cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); low = Math.min(low, cur[j]); }
    if (low > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
// How well one typed word matches a place: 3 whole word, 2 start of a word or inside the name without spaces, 1 near spelling, 0 no.
function match(x, e) {
  let best = 0;
  for (const w of e.words) { if (w === x) return 3; if (!best && w.startsWith(x)) best = 2; }
  if (best) return best;
  if (x.length >= 4 && e.joined.some(j => j.includes(x))) return 2;
  if (x.length >= 3 && x.length <= 5 && /^[a-z]+$/.test(x) && e.initials.includes(x)) return 2;
  if (e.sporty && SPORTS.has(x)) return 1;
  if (x.length >= 5) {
    const tol = x.length >= 8 ? 2 : 1;
    for (const w of e.words.concat(e.joined)) if (w[0] === x[0] && (lev(x, w, tol) <= tol ||
      (w.length > x.length && (lev(x, w.slice(0, x.length), tol) <= tol || lev(x, w.slice(0, x.length + 1), tol) <= tol)))) return 1;
  }
  return 0;
}

// Split the typed text into: words that must match, words that may match, and a house number.
function parse(P, text) {
  const { optional: OPTIONAL, postcode, number, firstNumber, drop } = P.city, isPostcode = t => postcode.test(t), isNum = t => number.test(t);
  const tidy = s => drop ? s.replace(drop, ' ').replace(/\b(\d{1,3}) ([a-z])$/, '$1$2') : s;       // "45 A" = "45A"
  const parts = String(text).split(',').map(s => tidy(P.norm(s)).split(' ').filter(Boolean)).filter(p => p.length);
  // House number: the last short number in the text. Earlier numbers can be part of a street name ("Carrer 4", "Carrer Fila 1").
  // firstNumber (Denmark): the last number in the first part that has one. Numbers after it are the floor ("Nørrebrogade 45, 2.").
  const nums = (firstNumber ? parts.find(p => p.some(isNum)) || [] : parts.flat()).filter(isNum), num = nums.length && parts.flat().filter(t => !isPostcode(t)).length > 1 ? nums[nums.length - 1] : null;
  const at = num ? parts[firstNumber ? 'findIndex' : 'findLastIndex'](p => p.includes(num)) : -1;
  const clean = parts.map((p, i) => {
    const q = p.filter(t => !isPostcode(t));
    if (i === at) q.splice(q.lastIndexOf(num), 1);
    return firstNumber && at >= 0 && i > at ? q.filter(t => !isNum(t)) : q;
  }).filter(p => p.length);
  if (!clean.length) return null;
  const first = clean[0], rest = clean.slice(1).flat();
  const loose = t => OPTIONAL.has(t) || (clean.flat().some(u => !P.area.has(u) && !OPTIONAL.has(u)) && P.area.has(t));
  let need = first.filter(t => !loose(t)), opt = first.filter(loose).concat(rest);
  if (!need.length) { need = first.filter(t => !OPTIONAL.has(t)); opt = first.filter(t => OPTIONAL.has(t)).concat(rest); }
  if (!need.length) { need = first; opt = rest; }
  // A neighbourhood or district named in the text ("padel bon pastor"): search around it
  const toks = new Set(clean.flat());
  let centre = null;
  for (const a of P.areas) if (a.words.every(w => toks.has(w)) && (!centre || a.words.length > centre.words.length)) centre = a;
  return { need, opt, num, whole: first.join(' '), centre };
}

// Up to `limit` places for a typed text; among equal matches, the nearest to (lat, lon) first.
// First all main words must match. If nothing does, a looser search: rare words count for more than common words,
// and a place must match words worth at least 30 % of the text ("La Llosa de Bon Pastor Tennis i Padel" finds
// "Bon Pastor ... Centre Esportiu Municipal": "Bon Pastor" is rare, "tennis" is common).
function search(P, text, lat, lon, limit = 8) {
  const q = parse(P, text);
  if (!q) return [];
  if (q.centre) ({ lat, lon } = q.centre);
  let hits = scan(P, q, lat, lon);
  if (!hits.length) hits = loose(P, q, lat, lon);
  const out = [], seen = new Set();
  for (const [, e] of hits) {
    let r = q.num && e.street ? address(P, e, q.num) : null;
    if (!r || (r.miss && e.words.includes(q.num))) r = { label: e.name, sub: e.sub, lat: e.lat, lon: e.lon };
    const k = r.label + '|' + Math.round(r.lat * 200) + '|' + Math.round(r.lon * 200);
    if (seen.has(k)) continue;
    seen.add(k); out.push(r);
    if (out.length >= limit) break;
  }
  // An exact address was found: other streets without that number are noise
  if (q.num && out.some(r => r.sub === 'Address')) return out.filter(r => !r.miss).map(({ miss, ...r }) => r);
  return out.map(({ miss, ...r }) => r);
}
function loose(P, q, lat, lon) {
  const toks = [...new Set(q.need.concat(q.opt.filter(t => !P.city.optional.has(t))))];
  if (toks.length < 2) return [];
  const kx = Math.cos(lat * Math.PI / 180), df = toks.map(() => 0), cand = [];
  for (const e of P.entries) {
    if (q.centre && e.isArea) continue;          // the named neighbourhood is the place to search around, not a result
    const s = toks.map(x => match(x, e));
    if (s.some(Boolean)) { cand.push([e, s]); s.forEach((v, i) => { if (v) df[i]++; }); }
  }
  const w = df.map(d => Math.log(1 + P.entries.length / Math.max(1, d))), total = w.reduce((a, b) => a + b, 0), hits = [];
  for (const [e, s] of cand) {
    const got = s.reduce((a, v, i) => a + (v ? w[i] * (.7 + v / 10) : 0), 0);
    if (got < .3 * total) continue;
    const km = Math.hypot(e.lat - lat, (e.lon - lon) * kx) * M / 1000;
    hits.push([got - Math.min(3, km / 3), e]);
  }
  return hits.sort((a, b) => b[0] - a[0]);
}
function scan(P, q, lat, lon) {
  const kx = Math.cos(lat * Math.PI / 180), hits = [];
  for (const e of P.entries) {
    let score = 0, ok = true;
    for (const x of q.need) { const s = match(x, e); if (!s) { ok = false; break; } score += s; }
    if (!ok) continue;
    for (const x of q.opt) if (match(x, e) >= 2) score += 1;
    const bare = e.n.replace(/^(el|la|les|els|l|the) /, '');           // "el Bon Pastor" is a whole match for "bon pastor"
    if (e.n === q.whole || bare === q.whole) score += 3; else if (e.n.startsWith(q.whole)) score += 1.5;
    if (q.num && e.street) score += e.words.includes(q.num) ? 4 : 2;
    const km = Math.hypot(e.lat - lat, (e.lon - lon) * kx) * M / 1000;
    hits.push([score - Math.min(3, km / 3) - e.words.length * .05, e]);
  }
  return hits.sort((a, b) => b[0] - a[0]);
}

// A house number on a street: the exact number, else the nearest number on the same side (same odd or even).
function address(P, e, num) {
  const norm = P.norm, list = P.addr.get(e.n) || [], want = parseInt(num), kx = Math.cos(e.lat * Math.PI / 180);
  let best = null, bc = Infinity;
  for (const a of list) {
    const n = parseInt(a.hn), exact = norm(a.hn) === num;
    if (!exact && isNaN(n)) continue;
    const far = Math.hypot(a.lat - e.lat, (a.lon - e.lon) * kx) * M;      // same name in another town: prefer this street
    const c = (exact ? 0 : Math.abs(n - want) + (n % 2 !== want % 2 ? 1000 : 0) + 1) + far / 1000;
    if (c < bc) { bc = c; best = a; }
  }
  if (!best || (norm(best.hn) !== num && Math.abs(parseInt(best.hn) - want) > 30)) return { label: e.name, sub: `Street (no number ${num} found)`, lat: e.lat, lon: e.lon, miss: true };
  return { label: e.name + ' ' + (norm(best.hn) === num ? best.hn : num), sub: norm(best.hn) === num ? 'Address' : `Address (near number ${best.hn})`, lat: best.lat, lon: best.lon };
}

// Name for a tapped point: an address within 35 m, a named place within 25 m, else the nearest named street.
function reverse(P, G, T, lat, lon) {
  const [x, y] = P.xy({ lat, lon });
  let best = null, bd = Infinity;
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const [kind, p, px, py] of P.grid.get(key(x + i * CELL, y + j * CELL)) || []) {
    const d = Math.hypot(px - x, py - y) + (kind === 'poi' ? 10 : 0);
    if (d < bd && d < 35) { bd = d; best = kind === 'addr' ? p.street + ' ' + p.hn : p.name; }
  }
  if (best) return best;
  if (!G) return '';
  const n = T.snap(G, [lat, lon]);
  if (n < 0 || Math.hypot(G.lat[n] - lat, (G.lon[n] - lon) * P.kx / M) * M > 80) return '';
  for (let e = G.off[n]; e < G.off[n + 1]; e++) if (G.ways[G.way[e]].name) return G.ways[G.way[e]].name;
  return '';
}

const api = { norm, index, parse, search, reverse };
root.TranquiSearch = api;
if (typeof module === 'object') module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
