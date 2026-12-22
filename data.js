/* Tranqui data files: compact JSON for the street network and the search index.
   build/build.mjs writes them, worker.js reads them. Coordinates are whole micro-degrees (about 0.1 m), stored as differences. */
(function (root) {
'use strict';
const E6 = 1e6;
const delta = a => a.map((v, i) => i ? v - a[i - 1] : v);
const undelta = a => { const o = new Array(a.length); let s = 0; for (let i = 0; i < a.length; i++) o[i] = s += a[i]; return o; };
const int = v => Math.round(v * E6);

// part: { nodes: [id, lat, lon, ...], sig: [lat, lon, ...], ways: [{ n: node ids, t: tags, q?: NO2 per segment }] }
function encodeStreets(part) {
  const at = new Map(), idx = new Map(), lat = [], lon = [], tags = [], tagIdx = new Map(), w = [], q = [];
  for (let i = 0; i < part.nodes.length; i += 3) at.set(part.nodes[i], i);
  let last = 0;
  for (const way of part.ways) {
    const keep = [];
    way.n.forEach((id, k) => { if (at.has(id)) keep.push(k); });
    const ids = keep.map(k => way.n[k]);
    if (ids.length < 2) continue;
    const key = JSON.stringify(Object.keys(way.t).sort().map(k => [k, way.t[k]]));
    if (!tagIdx.has(key)) tagIdx.set(key, tags.push(way.t) - 1);
    w.push(tagIdx.get(key), ids.length);
    for (const id of ids) {
      if (!idx.has(id)) { const i = at.get(id); idx.set(id, lat.length); lat.push(int(part.nodes[i + 1])); lon.push(int(part.nodes[i + 2])); }
      const n = idx.get(id); w.push(n - last); last = n;
    }
    for (let k = 1; k < keep.length; k++) q.push(way.q && keep[k] === keep[k - 1] + 1 ? Math.round(way.q[keep[k] - 1] || 0) : 0);
  }
  const sl = [], so = [];
  for (let i = 0; i < part.sig.length; i += 2) { sl.push(int(part.sig[i])); so.push(int(part.sig[i + 1])); }
  return { v: 1, lat: delta(lat), lon: delta(lon), sig: [delta(sl), delta(so)], tags, w, q };
}

function decodeStreets(j) {
  const lat = undelta(j.lat), lon = undelta(j.lon), nodes = new Float64Array(lat.length * 3), ways = [];
  for (let i = 0; i < lat.length; i++) { nodes[3 * i] = i; nodes[3 * i + 1] = lat[i] / E6; nodes[3 * i + 2] = lon[i] / E6; }
  let p = 0, qi = 0, last = 0;
  while (p < j.w.length) {
    const t = j.tags[j.w[p++]], c = j.w[p++], n = new Array(c);
    for (let k = 0; k < c; k++) n[k] = last += j.w[p++];
    ways.push({ id: ways.length, n, t, q: j.q.slice(qi, qi += c - 1) });
  }
  const sl = undelta(j.sig[0]), so = undelta(j.sig[1]), sig = new Float64Array(sl.length * 2);
  for (let i = 0; i < sl.length; i++) { sig[2 * i] = sl[i] / E6; sig[2 * i + 1] = so[i] / E6; }
  return { nodes, sig, ways };
}

// streets: [{ name, lat, lon }], addrs: [{ street, hn, lat, lon }], pois: [{ name, kind, lat, lon, alt?: 'name|name', addr?: 'street number' }]
function encodePlaces({ streets, addrs, pois }) {
  const names = [], ni = new Map();
  addrs = [...addrs].sort((a, b) => a.street.localeCompare(b.street) || a.lat - b.lat);
  for (const a of addrs) if (!ni.has(a.street)) ni.set(a.street, names.push(a.street) - 1);
  return {
    v: 1,
    s: streets.map(s => [s.name, int(s.lat), int(s.lon)]),
    an: names,
    a: [delta(addrs.map(a => ni.get(a.street))), addrs.map(a => a.hn), delta(addrs.map(a => int(a.lat))), delta(addrs.map(a => int(a.lon)))],
    p: pois.map(p => { const r = [p.name, p.kind, int(p.lat), int(p.lon)]; if (p.alt || p.addr) r.push(p.alt || ''); if (p.addr) r.push(p.addr); return r; }),
  };
}

function decodePlaces(j) {
  const [as, ah, al, ao] = j.a, s = undelta(as), la = undelta(al), lo = undelta(ao);
  return {
    streets: j.s.map(([name, lat, lon]) => ({ name, lat: lat / E6, lon: lon / E6 })),
    addrs: ah.map((hn, i) => ({ street: j.an[s[i]], hn, lat: la[i] / E6, lon: lo[i] / E6 })),
    pois: j.p.map(([name, kind, lat, lon, alt = '', addr = '']) => ({ name, kind, lat: lat / E6, lon: lon / E6, alt, addr })),
  };
}

const api = { encodeStreets, decodeStreets, encodePlaces, decodePlaces };
root.TranquiData = api;
if (typeof module === 'object') module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
