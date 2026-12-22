#!/usr/bin/env node
/* Builds Tranqui's offline data into ../data/<city>, for each city in cities.js:
   Sources: OpenStreetMap (Geofabrik extract), the NO2 map of the city (city open data), Protomaps (map).
     streets.<hash>.json  street network with traffic lights and yearly NO2 per segment
     places.<hash>.json   search index: streets, addresses, named places
     map.<hash>.pmtiles   vector map (Protomaps basemap)
     manifest.json        file names, dates, sources
   Needs Node 20 or newer. Run from anywhere:  node build/build.mjs
   Options:
     --city copenhagen                    build only this city (default: all cities)
     --bbox minLon,minLat,maxLon,maxLat   area (default: see cities.js). Use it with --city
     --update-no2                         download the air maps again and save them in build/no2 (default: use the saved copies)
     --maxzoom 15                         most detailed map zoom level
     --from DIR                           no downloads: read area.osm.pbf (or streets.json and places.json in Overpass JSON),
                                          no2.csv and map.pmtiles from DIR. Use it with --city
     --out DIR                            output folder (default: data next to index.html). Each city gets its own folder in it   */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { readArea } from './osm.mjs';

const require = createRequire(import.meta.url);
const T = require('../router.js'), D = require('../data.js'), CITIES = require('../cities.js');
const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, '..');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const ONLY = arg('city'), BOX = arg('bbox');
const MAXZOOM = +arg('maxzoom', 15), FROM = arg('from'), OUT = path.resolve(arg('out', path.join(ROOT, 'data')));
const CACHE = path.join(HERE, '.cache'), PMTILES_VERSION = '1.31.2';
const HW = 'trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street|service|pedestrian|cycleway|track|path|busway';
const PLACE_KEYS = ['amenity', 'shop', 'tourism', 'leisure', 'historic', 'railway', 'public_transport', 'healthcare', 'sport', 'office', 'craft', 'education', 'club', 'place', 'natural', 'man_made', 'building'];
const NAMES = ['alt_name', 'official_name', 'short_name', 'brand', 'name:en'];   // other names, for search
// Data sources of each city. osm: addresses of the extract, in order of preference. names: more OSM name keys for search. no2: reads the air map.
const SOURCES = {
  barcelona: {
    area: 'Catalonia', file: 'cataluna-latest.osm.pbf', names: ['name:ca', 'name:es'], no2: no2Barcelona, credit: 'Ajuntament de Barcelona and ASPB (CC BY 4.0)',
    osm: ['https://download.geofabrik.de/europe/spain/cataluna-latest.osm.pbf', 'https://download.geofabrik.de/europe/spain/cataluna/cataluna-latest.osm.pbf'],
  },
  copenhagen: {
    area: 'Denmark', file: 'denmark-latest.osm.pbf', names: ['name:da'], no2: no2Copenhagen, credit: 'Copenhagen Air View, Utrecht University & Google 2021 (CC BY 4.0)',
    osm: ['https://download.geofabrik.de/europe/denmark-latest.osm.pbf'],
  },
};
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const MB = n => (n / 1048576).toFixed(1) + ' MB';
fs.mkdirSync(CACHE, { recursive: true });

async function fetchOK(url, opt) {
  const r = await fetch(url, { ...opt, headers: { 'User-Agent': 'Tranqui data build (https://github.com)', ...(opt && opt.headers) } });
  if (!r.ok) throw Error(`${new URL(url).host}: HTTP ${r.status}`);
  return r;
}

/* ---------- OpenStreetMap: daily Geofabrik extract, read on this computer ---------- */
const HW_RE = new RegExp(`^(${HW})$`), FOOT_BIKE = /^(yes|designated|permissive|dismount)$/;
const isSignal = t => t.highway === 'traffic_signals' || t.crossing === 'traffic_signals' || t['crossing:signals'] === 'yes';
// A place for search: an address, or a named thing. Named points count even without a known category;
// named ways and relations need a category (else they are streets, rivers, bus lines, boundaries).
const isPlace = (t, type) => !!(t['addr:housenumber'] && t['addr:street']) || !!(t.name && (PLACE_KEYS.some(k => t[k]) ||
  (type === 'node' && !t.highway && !t.barrier && !t.power && !t.entrance && !t.railway && !t.traffic_sign)));
const wayKind = t => HW_RE.test(t.highway || '') || (t.highway === 'footway' && FOOT_BIKE.test(t.bicycle || '')) ? 'street' : isPlace(t, 'way') ? 'place' : null;

async function download(url, file) {
  const r = await fetchOK(url), total = +r.headers.get('content-length') || 0;
  let got = 0, step = 0;
  const count = new Transform({ transform(c, _, done) {
    got += c.length;
    if (total && got / total >= (step + 1) / 10) { step = Math.floor(got / total * 10); log(`  ${MB(got)} of ${MB(total)}`); }
    done(null, c);
  } });
  await pipeline(Readable.fromWeb(r.body), count, fs.createWriteStream(file + '.part'));
  fs.renameSync(file + '.part', file);
}
async function osm({ osm: urls, file: name, area }, bbox) {
  let file = FROM && path.join(FROM, 'area.osm.pbf');
  if (FROM && !fs.existsSync(file)) {
    const read = n => JSON.parse(fs.readFileSync(path.join(FROM, n + '.json'), 'utf8'));
    return { streets: read('streets'), places: read('places') };
  }
  if (!FROM) {
    file = path.join(CACHE, name);
    if (!fs.existsSync(file) || Date.now() - fs.statSync(file).mtimeMs > 20 * 36e5) {
      let err;
      for (const url of urls) {
        try { log('OpenStreetMap: downloading', url); await download(url, file); err = null; break; }
        catch (e) { err = e; log('  failed:', e.message); }
      }
      if (err) throw Error('The OpenStreetMap extract did not download: ' + err.message);
    } else log('OpenStreetMap: using the copy from', fs.statSync(file).mtime.toISOString().slice(0, 16));
  }
  log('OpenStreetMap: reading', path.basename(file), `(${area}, about a minute)`);
  const t = Date.now(), r = readArea(file, bbox, { way: wayKind, signal: isSignal, place: isPlace });
  log(`OpenStreetMap: ${r.nodes} nodes in the area, read in ${((Date.now() - t) / 1000).toFixed(0)} s, data up to ${r.date || 'unknown date'}`);
  return r;
}

/* ---------- Air maps: yearly mean NO2 per street section. Each reader returns { lines: [{ v, pts: [[lat, lon], ...] }], year, source } ---------- */
// Copenhagen Air View: measured by a car on every street of the city from November 2018 to March 2020. GeoJSON, sections of about 30 m.
async function no2Copenhagen() {
  let json, source = 'https://kbhkort.kk.dk/media/airview/CAV_25May2021.geojson';
  if (FROM) { source = 'no2.geojson'; json = JSON.parse(fs.readFileSync(path.join(FROM, source), 'utf8')); }
  else { log('NO2 map:', source); json = await (await fetchOK(source)).json(); }
  const lines = [];
  for (const { geometry: g, properties: p } of json.features) {
    if (!g || !(p.Mixed_NO2 > 0)) continue;                             // -999999: no value
    for (const l of g.type === 'MultiLineString' ? g.coordinates : [g.coordinates]) if (l.length > 1) lines.push({ v: p.Mixed_NO2, pts: l.map(([lon, lat]) => [lat, lon]) });
  }
  if (!lines.length) throw Error('Copenhagen Air View: no NO2 values found. The file format changed.');
  log(`NO2 map: ${lines.length} street sections with a value, of ${json.features.length}`);
  return { lines, year: '2018–2020', source };
}
// Barcelona: city map (model), CSV with one row per street section.
const NO2_BARCELONA = 'https://opendata-ajuntament.barcelona.cat/data/api/3/action/package_show?id=mapes-immissio-qualitat-aire';
// ETRS89 / UTM zone 31N (EPSG:25831) to latitude, longitude.
function utm31(E, N) {
  const a = 6378137, f = 1 / 298.257222101, k0 = .9996, e2 = f * (2 - f), ep2 = e2 / (1 - e2), x = E - 5e5;
  const mu = N / k0 / (a * (1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256)), e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const p = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu) + 151 * e1 ** 3 / 96 * Math.sin(6 * mu) + 1097 * e1 ** 4 / 512 * Math.sin(8 * mu);
  const s = Math.sin(p), c = Math.cos(p), t = s / c, n = a / Math.sqrt(1 - e2 * s * s), T1 = t * t, C = ep2 * c * c, R = a * (1 - e2) / (1 - e2 * s * s) ** 1.5, d = x / (n * k0);
  const lat = p - n * t / R * (d ** 2 / 2 - (5 + 3 * T1 + 10 * C - 4 * C * C - 9 * ep2) * d ** 4 / 24 + (61 + 90 * T1 + 298 * C + 45 * T1 * T1 - 252 * ep2 - 3 * C * C) * d ** 6 / 720);
  const lon = (d - (1 + 2 * T1 + C) * d ** 3 / 6 + (5 - 2 * C + 28 * T1 - 3 * C * C + 8 * ep2 + 24 * T1 * T1) * d ** 5 / 120) / c;
  return [lat * 180 / Math.PI, 3 + lon * 180 / Math.PI];
}
function csv(text) {
  const head = text.slice(0, text.indexOf('\n')), sep = (head.match(/;/g) || []).length > (head.match(/,/g) || []).length ? ';' : ',';
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); if (row.some(Boolean)) rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  row.push(cell); if (row.some(Boolean)) rows.push(row);
  return rows;
}
// "40-45" -> 42.5, ">50" -> 52.5, "<20" -> 17.5, "38" -> 38
function rang(s) {
  const t = String(s).replace(/(\d),(\d)/g, '$1.$2'), n = (t.match(/\d+(\.\d+)?/g) || []).map(Number);
  if (!n.length) return 0;
  if (n.length > 1) return (n[0] + n[1]) / 2;
  if (/[>≥]|m[eé]s|more|over/i.test(t)) return n[0] + 2.5;
  if (/[<≤]|menys|menos|less|under/i.test(t)) return Math.max(1, n[0] - 2.5);
  return n[0];
}
async function no2Barcelona() {
  let text, year, source;
  if (FROM) { text = fs.readFileSync(path.join(FROM, 'no2.csv'), 'utf8'); year = 'test'; source = 'no2.csv'; }
  else {
    const res = (await (await fetchOK(NO2_BARCELONA)).json()).result.resources
      .filter(r => /tramer_no2/i.test(r.name + r.url) && /csv/i.test(r.format + r.url))
      .map(r => ({ ...r, year: +((r.name + r.url).match(/(20\d\d)/) || [0, 0])[1] }))
      .sort((a, b) => b.year - a.year);
    if (!res.length) throw Error('No NO2 street-section CSV found in the Barcelona open data catalogue.');
    ({ year, url: source } = res[0]);
    log(`NO2 map: ${year}, ${source}`);
    text = await (await fetchOK(source)).text();
  }
  const rows = csv(text.replace(/^\uFEFF/, '')), h = rows.shift().map(s => s.trim());
  const col = re => h.findIndex(c => re.test(c));
  const ci = col(/rang|valor|no2|mitjana/i), gi = col(/geom|wkt/i);
  if (ci < 0 || gi < 0) throw Error('NO2 CSV: columns not found in header: ' + h.join(' | '));
  const lines = [];
  for (const r of rows) {
    const v = rang(r[ci]);
    if (!v) continue;
    for (const m of String(r[gi]).matchAll(/\(([^()]+)\)/g)) {
      const pts = m[1].split(',').map(p => p.trim().split(/\s+/).map(Number)).filter(p => p.length >= 2 && p.every(isFinite))
        .map(([x, y]) => Math.abs(x) > 180 ? utm31(x, y) : [y, x]);
      if (pts.length > 1) lines.push({ v, pts });
    }
  }
  log(`NO2 map: ${lines.length} street sections, ${rows.length} rows`);
  return { lines, year, source };
}

// The air maps are saved in the repository: they change once a year at most, and the Barcelona server refuses downloads from GitHub (HTTP 403).
// File: { year, source, saved, lines: [[value, lat, lon, lat, lon, ...], ...] }, coordinates in whole micro-degrees.
async function airMap(city) {
  if (FROM) return SOURCES[city].no2();
  const file = path.join(HERE, 'no2', city + '.json.gz');
  if (process.argv.includes('--update-no2') || !fs.existsSync(file)) {
    const { lines, year, source } = await SOURCES[city].no2();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, zlib.gzipSync(JSON.stringify({ year, source, saved: new Date().toISOString().slice(0, 10),
      lines: lines.map(l => [l.v, ...l.pts.flat().map(x => Math.round(x * 1e6))]) }), { level: 9 }));
    log('NO2 map: saved', path.relative(ROOT, file), MB(fs.statSync(file).size));
  }
  const { year, source, saved, lines } = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)));
  log(`NO2 map: ${lines.length} street sections, ${year}, copy from ${saved}`);
  return { year, source, lines: lines.map(([v, ...c]) => ({ v, pts: Array.from({ length: c.length / 2 }, (_, i) => [c[2 * i] / 1e6, c[2 * i + 1] / 1e6]) })) };
}

// Finds the nearest of `lines` ({ v, pts }) that runs the same way as a segment a-b (within 35°), at most maxD metres (up to 40) from its middle.
// Returns a function (a, b, maxD) -> v, or undefined.
function parallel(lines, bbox) {
  const lat0 = (bbox[1] + bbox[3]) / 2, kx = Math.cos(lat0 * Math.PI / 180) * 111320, C = 40;
  const P = (la, lo) => [lo * kx, la * 111320], key = (x, y) => Math.floor(x / C) * 100003 + Math.floor(y / C), grid = new Map();
  const ang = (dx, dy) => (Math.atan2(dy, dx) * 180 / Math.PI + 180) % 180, segs = [];
  for (const l of lines) for (let i = 1; i < l.pts.length; i++) {
    const [ax, ay] = P(...l.pts[i - 1]), [bx, by] = P(...l.pts[i]), s = segs.push([ax, ay, bx, by, l.v]) - 1, L = Math.hypot(bx - ax, by - ay);
    const cells = new Set();
    for (let k = 0, m = Math.ceil(L / 20); k <= m; k++) { const f = m ? k / m : 0; cells.add(key(ax + f * (bx - ax), ay + f * (by - ay))); }
    for (const c of cells) (grid.get(c) || (grid.set(c, []), grid.get(c))).push(s);
  }
  return (a, b, maxD) => {
    const [ax, ay] = P(...a), [bx, by] = P(...b), mx = (ax + bx) / 2, my = (ay + by) / 2, wa = ang(bx - ax, by - ay);
    let bd = maxD, v;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const s of grid.get(key(mx + i * C, my + j * C)) || []) {
      const [sx, sy, tx, ty, sv] = segs[s], dx = tx - sx, dy = ty - sy, L = dx * dx + dy * dy;
      const f = L ? Math.min(1, Math.max(0, ((mx - sx) * dx + (my - sy) * dy) / L)) : 0, d = Math.hypot(mx - sx - f * dx, my - sy - f * dy);
      const da = Math.abs(ang(dx, dy) - wa), diff = Math.min(da, 180 - da);
      if (d < bd && diff < 35) { bd = d; v = sv; }
    }
    return v;
  };
}
const positions = part => { const at = new Map(); for (let i = 0; i < part.nodes.length; i += 3) at.set(part.nodes[i], [part.nodes[i + 1], part.nodes[i + 2]]); return at; };

// Give each OSM segment the NO2 value of the nearest street section that runs the same way (within 20 m).
function matchNO2(part, lines, bbox) {
  const at = positions(part), near = parallel(lines, bbox);
  let total = 0, hit = 0;
  for (const w of part.ways) {
    w.q = [];
    for (let k = 1; k < w.n.length; k++) {
      const a = at.get(w.n[k - 1]), b = at.get(w.n[k]), v = (a && b && near(a, b, 20)) || 0;
      if (a && b) { total++; if (v) hit++; }
      w.q.push(v);
    }
  }
  log(`NO2 map: ${hit} of ${total} street segments matched (${(100 * hit / total).toFixed(0)} %; the map covers the city only)`);
}

// A cycle path drawn beside a street often has no name in OpenStreetMap. Give it the name of the street (within 25 m, along at least
// half of its length), so an instruction can say "Turn right onto Nørrebrogade" and not only "Turn right".
function nameCyclePaths(part, bbox) {
  const at = positions(part), pts = w => w.n.map(id => at.get(id)).filter(Boolean), ROADS = /^(primary|secondary|tertiary|unclassified|residential|living_street)$/;
  const near = parallel(part.ways.filter(w => w.t.name && ROADS.test(w.t.highway)).map(w => ({ v: w.t.name, pts: pts(w) })), bbox);
  let total = 0, named = 0;
  for (const w of part.ways) {
    if (w.t.name || !(w.t.highway === 'cycleway' || (/^(path|footway)$/.test(w.t.highway) && w.t.bicycle === 'designated'))) continue;
    const p = pts(w), by = new Map();
    let all = 0;
    for (let k = 1; k < p.length; k++) {
      const l = Math.hypot(p[k][0] - p[k - 1][0], (p[k][1] - p[k - 1][1]) * Math.cos(p[k][0] * Math.PI / 180)), v = near(p[k - 1], p[k], 25);
      all += l; if (v) by.set(v, (by.get(v) || 0) + l);
    }
    const [name, l] = [...by].sort((a, b) => b[1] - a[1])[0] || ['', 0];
    total++;
    if (l > 0 && l >= all / 2) { w.t.name = name; named++; }
  }
  log(`Cycle paths: ${named} of ${total} paths with no name got the name of the street beside them`);
}

/* ---------- Search index ---------- */
function places(streetsPart, json, names) {
  const at = new Map();
  for (let i = 0; i < streetsPart.nodes.length; i += 3) at.set(streetsPart.nodes[i], [streetsPart.nodes[i + 1], streetsPart.nodes[i + 2]]);
  // One entry per street name and place: ways with the same name closer than 300 m join.
  const byName = new Map();
  for (const w of streetsPart.ways) {
    const name = w.t.name;
    if (!name) continue;
    const pts = w.n.map(id => at.get(id)).filter(Boolean);
    if (!pts.length) continue;
    const bb = [Math.min(...pts.map(p => p[0])), Math.min(...pts.map(p => p[1])), Math.max(...pts.map(p => p[0])), Math.max(...pts.map(p => p[1]))];
    (byName.get(name) || (byName.set(name, []), byName.get(name))).push({ bb, pts });
  }
  const streets = [], g = .0027;   // about 300 m
  const near = (a, b) => a[0] < b[2] + g && a[2] > b[0] - g && a[1] < b[3] + g * 1.33 && a[3] > b[1] - g * 1.33;   // bb = [minLat, minLon, maxLat, maxLon]
  for (const [name, ways] of byName) {
    let groups = [];
    for (const w of ways) {
      const join = groups.filter(gr => near(gr.bb, w.bb)), m = { bb: [...w.bb], pts: w.pts };
      for (const gr of join) { m.pts = m.pts.concat(gr.pts); m.bb = [Math.min(m.bb[0], gr.bb[0]), Math.min(m.bb[1], gr.bb[1]), Math.max(m.bb[2], gr.bb[2]), Math.max(m.bb[3], gr.bb[3])]; }
      groups = groups.filter(gr => !join.includes(gr)).concat([m]);
    }
    for (const gr of groups) {
      const c = [(gr.bb[0] + gr.bb[2]) / 2, (gr.bb[1] + gr.bb[3]) / 2];
      const p = gr.pts.reduce((b, q) => Math.hypot(q[0] - c[0], q[1] - c[1]) < Math.hypot(b[0] - c[0], b[1] - c[1]) ? q : b);
      streets.push({ name, lat: p[0], lon: p[1] });
    }
  }
  const addrs = [], pois = [], seenAddr = new Set();
  const SKIP = { railway: /^(station|halt|tram_stop|subway_entrance)$/, public_transport: /^station$/ };
  for (const e of json.elements) {
    const t = e.tags || {}, lat = e.lat != null ? e.lat : e.center && e.center.lat, lon = e.lon != null ? e.lon : e.center && e.center.lon;
    if (lat == null) continue;
    if (t['addr:housenumber'] && t['addr:street']) {
      for (const hn of t['addr:housenumber'].split(/[;,]/).map(s => s.trim()).filter(Boolean)) {
        const k = t['addr:street'] + '|' + hn + '|' + lat.toFixed(4) + lon.toFixed(4);
        if (!seenAddr.has(k)) { seenAddr.add(k); addrs.push({ street: t['addr:street'], hn, lat, lon }); }
      }
    }
    if (!t.name) continue;
    if (Object.keys(SKIP).some(k => t[k] && !SKIP[k].test(t[k])) && !PLACE_KEYS.some(k => !SKIP[k] && t[k])) continue;   // railway lines, platforms
    const k = PLACE_KEYS.find(k => t[k] && (!SKIP[k] || SKIP[k].test(t[k])));
    if (!k && e.type !== 'node') continue;
    const v = !k ? 'place' : t[k] === 'yes' ? k : t[k];
    // Other names, and sports (tennis, padel ...) as extra search words
    const alt = [...new Set(NAMES.concat(names).map(n => t[n]).concat((t.sport || '').split(';')).map(s => s && s.trim()).filter(s => s && s !== t.name))].join('|');
    const addr = t['addr:street'] && t['addr:housenumber'] ? t['addr:street'] + ' ' + t['addr:housenumber'] : '';
    pois.push({ name: t.name, kind: v.charAt(0).toUpperCase() + v.slice(1).replace(/_/g, ' '), lat, lon, alt, addr });
  }
  log(`Search: ${streets.length} streets, ${addrs.length} addresses, ${pois.length} named places`);
  return { streets, addrs, pois };
}

/* ---------- Map: extract from the latest Protomaps daily build ---------- */
async function pmtilesTool() {
  try { execFileSync('pmtiles', ['version'], { stdio: 'ignore' }); return 'pmtiles'; } catch {}
  const bin = path.join(CACHE, 'pmtiles' + (process.platform === 'win32' ? '.exe' : ''));
  if (fs.existsSync(bin)) return bin;
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64', v = PMTILES_VERSION;
  const file = { linux: `go-pmtiles_${v}_Linux_${arch}.tar.gz`, darwin: `go-pmtiles-${v}_Darwin_${arch}.zip`, win32: `go-pmtiles_${v}_Windows_${arch}.zip` }[process.platform];
  if (!file) throw Error('Install the pmtiles tool from https://github.com/protomaps/go-pmtiles/releases and run again.');
  log('Downloading the pmtiles tool:', file);
  const archive = path.join(CACHE, file);
  fs.writeFileSync(archive, Buffer.from(await (await fetchOK(`https://github.com/protomaps/go-pmtiles/releases/download/v${v}/${file}`)).arrayBuffer()));
  execFileSync('tar', ['-xf', archive, '-C', CACHE]);
  fs.chmodSync(bin, 0o755);
  return bin;
}
async function map(file, bbox) {
  if (FROM) { fs.copyFileSync(path.join(FROM, 'map.pmtiles'), file); return { build: 'test' }; }
  const builds = (await (await fetchOK('https://build-metadata.protomaps.dev/builds.json')).json())
    .filter(b => /^4\./.test(b.version) && /\.pmtiles$/.test(b.key)).sort((a, b) => a.key.localeCompare(b.key));
  if (!builds.length) throw Error('No Protomaps build with tile schema 4 found.');
  const b = builds[builds.length - 1];
  log(`Map: extracting from Protomaps build ${b.key} (schema ${b.version}), zoom 0 to ${MAXZOOM}`);
  execFileSync(await pmtilesTool(), ['extract', `https://build.protomaps.com/${b.key}`, file, `--bbox=${bbox.join(',')}`, `--maxzoom=${MAXZOOM}`], { stdio: 'inherit' });
  return { build: b.key };
}

/* ---------- Main ---------- */
const hash = buf => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 10);
async function buildCity(city) {
  const src = SOURCES[city], bbox = BOX ? BOX.split(',').map(Number) : CITIES[city].bbox, out = path.join(OUT, city);
  log(`${CITIES[city].name}: area ${bbox.join(', ')}${FROM ? ' (from ' + FROM + ')' : ''}`);
  const { streets: streetsJson, places: placesJson } = await osm(src, bbox), osmDate = (streetsJson.osm3s || {}).timestamp_osm_base || new Date().toISOString();
  const part = T.parts(streetsJson, () => 'all').get('all');
  log(`Streets: ${part.ways.length} ways, ${part.nodes.length / 3} nodes, ${part.sig.length / 2} traffic-light nodes`);
  const no2 = await airMap(city);
  matchNO2(part, no2.lines, bbox);
  const index = places(part, placesJson, src.names);
  nameCyclePaths(part, bbox);                // after the search index: search needs only the real streets

  fs.mkdirSync(out, { recursive: true });
  const tmpMap = path.join(out, 'map.tmp.pmtiles'), mapInfo = await map(tmpMap, bbox);
  const files = {}, sizes = {};
  for (const [k, buf] of [['streets', Buffer.from(JSON.stringify(D.encodeStreets(part)))], ['places', Buffer.from(JSON.stringify(D.encodePlaces(index)))]]) {
    files[k] = `${k}.${hash(buf)}.json`; sizes[k] = buf.length; fs.writeFileSync(path.join(out, files[k]), buf);
  }
  files.map = `map.${hash(fs.readFileSync(tmpMap))}.pmtiles`; sizes.map = fs.statSync(tmpMap).size;
  fs.renameSync(tmpMap, path.join(out, files.map));
  const manifest = {
    v: 2, city, built: new Date().toISOString(), bbox, maxzoom: MAXZOOM, files, sizes,
    osm: osmDate, no2: { year: no2.year, source: no2.source }, map: mapInfo,
    attribution: '© OpenStreetMap contributors (ODbL) · Map: Protomaps · NO₂: ' + src.credit,
  };
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 1));
  for (const f of fs.readdirSync(out)) if (f !== 'manifest.json' && !Object.values(files).includes(f)) fs.rmSync(path.join(out, f));
  log('Done:', city, Object.entries(files).map(([k, f]) => `${f} ${MB(sizes[k])}`).join(', '));
}
if (ONLY && !SOURCES[ONLY]) throw Error(`Unknown city "${ONLY}". Cities: ${Object.keys(SOURCES).join(', ')}.`);
if ((BOX || FROM) && !ONLY) throw Error('Use --bbox and --from with --city.');
for (const city of ONLY ? [ONLY] : Object.keys(SOURCES)) await buildCity(city);
// Before version 13, the Barcelona files were directly in data/. The app does not read them any more.
for (const f of fs.readdirSync(OUT)) if (/^(manifest\.json|(streets|places|map)\.[0-9a-f]{10}\.(json|pmtiles))$/.test(f)) fs.rmSync(path.join(OUT, f));
