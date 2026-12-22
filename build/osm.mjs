/* Reads an OpenStreetMap .osm.pbf file (for example the Geofabrik extract of Catalonia) and keeps what Tranqui needs
   inside a bounding box. Plain Node, no packages. Output has the same shape as Overpass JSON, so the rest of the build is unchanged.
   File format: https://wiki.openstreetmap.org/wiki/PBF_Format */
import fs from 'node:fs';
import zlib from 'node:zlib';

// --- Minimal protobuf reading. Numbers stay exact up to 2^53, enough for OSM ids and coordinates.
function varint(b, p) { let r = 0, m = 1, x; do { x = b[p.i++]; r += (x & 127) * m; m *= 128; } while (x & 128); return r; }
const zz = n => n % 2 ? -(n + 1) / 2 : n / 2;
function fields(b, start, end) {           // -> [[field, wire, value or [start, end]], ...]
  const p = { i: start }, out = [];
  while (p.i < end) {
    const t = varint(b, p), f = Math.floor(t / 8), w = t & 7;
    if (w === 0) out.push([f, w, varint(b, p)]);
    else if (w === 2) { const n = varint(b, p); out.push([f, w, [p.i, p.i + n]]); p.i += n; }
    else if (w === 1) p.i += 8;
    else if (w === 5) p.i += 4;
    else throw Error('PBF: unknown wire type ' + w);
  }
  return out;
}
function packed(b, [s, e], signed, delta) {
  const p = { i: s }, out = [];
  let acc = 0;
  while (p.i < e) { let v = varint(b, p); if (signed) v = zz(v); out.push(delta ? acc += v : v); }
  return out;
}

/**
 * @param file  path to .osm.pbf
 * @param bbox  [minLon, minLat, maxLon, maxLat]
 * @param want  { way(tags) -> 'street' | 'place' | null, signal(tags) -> bool, place(tags, type) -> bool; type is node, way or relation }
 * @returns { streets: {elements}, places: {elements}, date }
 */
export function readArea(file, [x0, y0, x1, y1], want) {
  const fd = fs.openSync(file, 'r'), head = Buffer.alloc(4);
  let ids = new Float64Array(1 << 20), lat = new Float64Array(1 << 20), lon = new Float64Array(1 << 20), n = 0, sorted = true, date = null;
  const tagged = [], streetWays = [], placeWays = [], used = new Set();
  // Box of every way that starts in the area, so a relation (a place drawn as several ways) can find its position.
  let wid = new Float64Array(1 << 18), wbb = new Float64Array(4 << 18), wn = 0, wsorted = true;
  const storeWay = (id, a, c, z, d) => {
    if (wn === wid.length) { const i2 = new Float64Array(wn * 2), b2 = new Float64Array(wn * 8); i2.set(wid); b2.set(wbb); wid = i2; wbb = b2; }
    if (wn && id <= wid[wn - 1]) wsorted = false;
    wid[wn] = id; wbb.set([a, c, z, d], wn * 4); wn++;
  };
  let wmap = null;
  const findWay = id => {
    if (!wsorted) { if (!wmap) { wmap = new Map(); for (let i = 0; i < wn; i++) wmap.set(wid[i], i); } const i = wmap.get(id); return i === undefined ? -1 : i; }
    let a = 0, z = wn - 1;
    while (a <= z) { const m = (a + z) >> 1, v = wid[m]; if (v === id) return m; if (v < id) a = m + 1; else z = m - 1; }
    return -1;
  };
  const store = (id, la, lo) => {
    if (n === ids.length) for (const k of ['ids', 'lat', 'lon']) { const a = new Float64Array(n * 2); a.set(k === 'ids' ? ids : k === 'lat' ? lat : lon); if (k === 'ids') ids = a; else if (k === 'lat') lat = a; else lon = a; }
    if (n && id <= ids[n - 1]) sorted = false;
    ids[n] = id; lat[n] = la; lon[n] = lo; n++;
  };
  let map = null;
  const find = id => {
    if (!sorted) { if (!map) { map = new Map(); for (let i = 0; i < n; i++) map.set(ids[i], i); } const i = map.get(id); return i === undefined ? -1 : i; }
    let a = 0, z = n - 1;
    while (a <= z) { const m = (a + z) >> 1, v = ids[m]; if (v === id) return m; if (v < id) a = m + 1; else z = m - 1; }
    return -1;
  };

  for (let pos = 0; ;) {
    if (fs.readSync(fd, head, 0, 4, pos) < 4) break;
    const hl = head.readUInt32BE(0), hb = Buffer.alloc(hl);
    fs.readSync(fd, hb, 0, hl, pos + 4);
    let type = '', size = 0;
    for (const [f, , v] of fields(hb, 0, hl)) { if (f === 1) type = hb.toString('utf8', v[0], v[1]); if (f === 3) size = v; }
    const bb = Buffer.alloc(size);
    fs.readSync(fd, bb, 0, size, pos + 4 + hl);
    pos += 4 + hl + size;
    let data = null;
    for (const [f, , v] of fields(bb, 0, size)) {
      if (f === 1) data = bb.subarray(v[0], v[1]);
      else if (f === 3) data = zlib.inflateSync(bb.subarray(v[0], v[1]));
      else if (f >= 4) throw Error('PBF: only raw and zlib blocks are supported');
    }
    if (type === 'OSMHeader') {
      for (const [f, , v] of fields(data, 0, data.length)) if (f === 32) date = new Date(v * 1000).toISOString();
      continue;
    }
    if (type !== 'OSMData') continue;
    block(data);
  }
  fs.closeSync(fd);

  function block(b) {
    let strings = [], gran = 100, lato = 0, lono = 0;
    const groups = [];
    for (const [f, , v] of fields(b, 0, b.length)) {
      if (f === 1) strings = fields(b, v[0], v[1]).map(([, , r]) => b.toString('utf8', r[0], r[1]));
      else if (f === 2) groups.push(v);
      else if (f === 17) gran = v;
      else if (f === 19) lato = v;
      else if (f === 20) lono = v;
    }
    const deg = (o, v) => 1e-9 * (o + gran * v);
    for (const [gs, ge] of groups) for (const [f, , v] of fields(b, gs, ge)) {
      if (f === 2) dense(b, v, strings, deg, lato, lono);
      else if (f === 1) node(b, v, strings, deg, lato, lono);
      else if (f === 3) way(b, v, strings);
      else if (f === 4) relation(b, v, strings);
    }
  }
  function dense(b, [s, e], strings, deg, lato, lono) {
    let ir, ar, or, kr;
    for (const [f, , v] of fields(b, s, e)) { if (f === 1) ir = v; else if (f === 8) ar = v; else if (f === 9) or = v; else if (f === 10) kr = v; }
    if (!ir) return;
    const pi = { i: ir[0] }, pa = { i: ar[0] }, po = { i: or[0] }, pk = kr ? { i: kr[0] } : null;
    let id = 0, la = 0, lo = 0;
    while (pi.i < ir[1]) {
      id += zz(varint(b, pi)); la += zz(varint(b, pa)); lo += zz(varint(b, po));
      const y = deg(lato, la), x = deg(lono, lo), inside = x >= x0 && x <= x1 && y >= y0 && y <= y1;
      let tags = null;
      if (pk) for (;;) {
        const k = varint(b, pk);
        if (!k) break;
        const v = varint(b, pk);
        if (inside) (tags || (tags = {}))[strings[k]] = strings[v];
      }
      if (inside) { store(id, y, x); if (tags && (want.signal(tags) || want.place(tags, 'node'))) tagged.push({ type: 'node', id, lat: y, lon: x, tags }); }
    }
  }
  function node(b, [s, e], strings, deg, lato, lono) {
    let id = 0, la = 0, lo = 0, keys = [], vals = [];
    for (const [f, , v] of fields(b, s, e)) {
      if (f === 1) id = zz(v); else if (f === 8) la = zz(v); else if (f === 9) lo = zz(v);
      else if (f === 2) keys = packed(b, v); else if (f === 3) vals = packed(b, v);
    }
    const y = deg(lato, la), x = deg(lono, lo);
    if (x < x0 || x > x1 || y < y0 || y > y1) return;
    store(id, y, x);
    if (keys.length) { const tags = {}; keys.forEach((k, i) => { tags[strings[k]] = strings[vals[i]]; }); if (want.signal(tags) || want.place(tags, 'node')) tagged.push({ type: 'node', id, lat: y, lon: x, tags }); }
  }
  function way(b, [s, e], strings) {
    let id = 0, keys = null, vals = null, refs = null;
    for (const [f, , v] of fields(b, s, e)) { if (f === 1) id = v; else if (f === 2) keys = v; else if (f === 3) vals = v; else if (f === 8) refs = v; }
    if (!refs) return;
    const tags = {};
    if (keys) { const kk = packed(b, keys), vv = packed(b, vals); kk.forEach((k, i) => { tags[strings[k]] = strings[vv[i]]; }); }
    const kind = keys ? want.way(tags) : null;
    if (!kind && find(zz(varint(b, { i: refs[0] }))) < 0) return;     // first node outside the area: skip without reading all nodes
    const nodes = packed(b, refs, true, true), at = nodes.map(find);
    let a = 90, c = 180, z = -90, d = -180;
    for (const i of at) if (i >= 0) { a = Math.min(a, lat[i]); z = Math.max(z, lat[i]); c = Math.min(c, lon[i]); d = Math.max(d, lon[i]); }
    if (a > z) return;
    storeWay(id, a, c, z, d);
    if (kind === 'street') { streetWays.push({ type: 'way', id, nodes, tags }); for (const i of at) if (i >= 0) used.add(i); }
    else if (kind === 'place') placeWays.push({ type: 'way', id, center: { lat: (a + z) / 2, lon: (c + d) / 2 }, tags });
  }
  function relation(b, [s, e], strings) {
    let id = 0, keys = null, vals = null, mem = null, types = null;
    for (const [f, , v] of fields(b, s, e)) { if (f === 1) id = v; else if (f === 2) keys = v; else if (f === 3) vals = v; else if (f === 9) mem = v; else if (f === 10) types = v; }
    if (!keys || !mem) return;
    const tags = {}, kk = packed(b, keys), vv = packed(b, vals);
    kk.forEach((k, i) => { tags[strings[k]] = strings[vv[i]]; });
    if (!want.place(tags, 'relation')) return;
    const ms = packed(b, mem, true, true), ty = types ? packed(b, types) : [];
    let a = 90, c = 180, z = -90, d = -180;
    ms.forEach((m, k) => {
      if (ty[k] === 0) { const i = find(m); if (i >= 0) { a = Math.min(a, lat[i]); z = Math.max(z, lat[i]); c = Math.min(c, lon[i]); d = Math.max(d, lon[i]); } }
      else if (ty[k] === 1) { const i = findWay(m); if (i >= 0) { a = Math.min(a, wbb[4 * i]); c = Math.min(c, wbb[4 * i + 1]); z = Math.max(z, wbb[4 * i + 2]); d = Math.max(d, wbb[4 * i + 3]); } }
    });
    if (a <= z) placeWays.push({ type: 'relation', id, center: { lat: (a + z) / 2, lon: (c + d) / 2 }, tags });
  }

  const tagIds = new Map(tagged.map(t => [t.id, t]));
  const streetNodes = [...used].map(i => tagIds.get(ids[i]) || { type: 'node', id: ids[i], lat: lat[i], lon: lon[i] });
  const signals = tagged.filter(t => want.signal(t.tags) && !used.has(find(t.id)));   // signals not on a kept way
  const meta = { osm3s: { timestamp_osm_base: date } };
  return {
    streets: { elements: [...streetNodes, ...signals, ...streetWays], ...meta },
    places: { elements: [...tagged.filter(t => want.place(t.tags, 'node')), ...placeWays], ...meta },
    date, nodes: n,
  };
}
