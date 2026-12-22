/* Tranqui route engine. Runs in a Web Worker and in Node. Needs cities.js for the air values of the city.
   Input: OpenStreetMap ways, each with an optional yearly NO2 value per segment. Output: one route per mode. */
(function (root) {
'use strict';
const RAD = Math.PI / 180, M = 111320;

// Cost of one street segment = seconds * (1 + S*stress + P*fumes - I*infra) + SIG per signalled junction.
// Walking the bike: the segment cost is multiplied by W, and each time you get off costs DIS seconds.
// W < 1 in calm and balanced: a short walk on the pavement is better than a loop round the block in traffic.
// Fast uses plain time: it walks only when walking is quicker.
const MODES = {
  calm:     { S: 3.0,  P: 1.5, I: 0.25, SIG: 45, W: 0.8, DIS: 20 },
  balanced: { S: 1.2,  P: 0.6, I: 0.15, SIG: 25, W: 0.9, DIS: 20 },
  fast:     { S: 0.25, P: 0,   I: 0,    SIG: 14, W: 1.0, DIS: 15 },
};
const SIGNAL_WAIT = 14;   // mean seconds lost at a signalled junction, used for the time estimate
const WALK_KMH = 4.5;     // walking speed with a bike
// Roads where bikes must use the path beside them (bicycle=use_sidepath): slow, so that a route takes the path. Not closed: the path can have gaps on the map.
const SIDEPATH_KMH = 9;
const DISMOUNT = 10;      // seconds to get off and on again, used for the time estimate
// Roads with a pavement where you can walk your bike against a one-way street. Not trunk roads (Rondes): no pavement.
const PAVED = /^(primary|secondary|tertiary|unclassified|residential|living_street|service)$/;
// Why you walk: 1 = no cycling allowed here, 2 = against a one-way street.
const WALK_WHY = { 1: 'no cycling here', 2: 'one-way street' };
// air: the no2 part of an entry in cities.js.
const CITIES = root.TranquiCities || require('./cities.js');
// Fumes factor from yearly NO2 in µg/m³. Barcelona: 0 at 20, 1 at 40, 2 at 60. Copenhagen has cleaner air: 0 at 10, 1 at 30, 2 at 50.
const fumesOf = (no2, air) => Math.min(2.5, Math.max(0, (no2 - air.clean) / air.span));
// Where the NO2 map has no value: the city background, plus more on roads with more traffic (fumes class of the road).
const estNO2 = (fumes, air) => air.base + air.road * fumes;
const band = (v, air) => v <= 0 ? -1 : v <= air.bands[0] ? 0 : v <= air.bands[1] ? 1 : 2;   // NO2 map colours: green, amber, red

// [traffic stress, fumes] for roads shared with cars. Trucks and heavy traffic use the top classes.
const ROAD = { trunk: [1.4, 1.2], trunk_link: [1.3, 1.1], primary: [1, 1], primary_link: [.9, .9], secondary: [.75, .8], secondary_link: [.7, .75],
  tertiary: [.5, .55], tertiary_link: [.45, .5], unclassified: [.3, .3], residential: [.25, .3], busway: [.5, .5] };
// [traffic stress, fumes, km/h] for ways with little or no car traffic.
const QUIET = { service: [.15, .2, 14], living_street: [.05, .12, 12], pedestrian: [.05, .1, 9], cycleway: [0, .08, 17],
  path: [.02, .08, 12], track: [.05, .08, 12], footway: [.05, .1, 9] };
const YES = /^(yes|designated|permissive)$/;
const KEEP = /^(highway|name|bicycle|foot|access|oneway|junction|lanes|maxspeed|hgv|maxweight|surface|motorroad|bicycle_road|cyclestreet)$|^cycleway|^sidewalk|^oneway:bicycle$/;

// OSM tags -> ride properties for each direction (f = along the way, b = against it). null = not usable.
function classify(t) {
  const hw = t.highway, road = ROAD[hw], quiet = QUIET[hw], bike = t.bicycle || '';
  if (!road && !quiet) return null;
  if (t.motorroad === 'yes' || bike === 'private') return null;
  if (/^(no|private)$/.test(t.access || '') && !YES.test(bike)) return null;
  const push = bike === 'no' || bike === 'dismount' || (hw === 'footway' && !YES.test(bike));
  if (push && road) return null;
  const one = /^(yes|true|1)$/.test(t.oneway || '') || t.junction === 'roundabout' ? 1 : t.oneway === '-1' ? -1 : 0;
  let kmh = 19, stress, fumes, infra = 0;
  if (road) {
    [stress, fumes] = road;
    const lanes = parseInt(t.lanes) || 0, max = parseInt(t.maxspeed) || 0;
    stress += lanes >= 4 ? .25 : lanes >= 3 ? .15 : lanes >= 2 && one ? .08 : 0;
    stress += max >= 50 ? .15 : max && max <= 20 ? -.12 : max && max <= 30 ? -.08 : 0;
    stress += t.hgv === 'designated' ? .3 : t.hgv === 'no' || t.maxweight ? -.08 : 0;   // truck routes and truck bans
    if (lanes >= 3) fumes += .1;
    if (t.bicycle_road === 'yes' || t.cyclestreet === 'yes') { stress = .05; infra = .8; }
    stress = Math.max(.03, stress);
  } else {
    [stress, fumes, kmh] = quiet;
    infra = hw === 'cycleway' || bike === 'designated' ? 1 : hw === 'living_street' ? .6 : hw === 'pedestrian' ? .4 : 0;
  }
  if (push) { kmh = 4; infra = 0; }
  if (road && bike === 'use_sidepath') kmh = SIDEPATH_KMH;
  const surf = t.surface || '';
  if (/cobble|sett/.test(surf)) kmh *= .7; else if (/unpaved|gravel|dirt|ground|sand|earth|grass|mud/.test(surf)) kmh *= .65;

  // Cycle lanes mapped on the road itself. 2 = protected track, 1 = painted lane, .5 = shared lane.
  const side = k => t['cycleway:' + k] || t['cycleway:both'] || t.cycleway || '';
  const q = v => /shar/.test(v) ? .5 : /track/.test(v) ? 2 : /lane/.test(v) ? 1 : 0;
  const L = side('left'), R = side('right'), best = Math.max(q(L), q(R));
  const contra = push || t['oneway:bicycle'] === 'no' || /opposite/.test(L + R) ||
    ['left', 'right', 'both'].some(k => t['cycleway:' + k + ':oneway'] === 'no');
  const dir = lane => {
    const d = { v: kmh / 3.6, stress, fumes, infra, push: push ? 1 : 0 };
    if (road && lane) { d.stress *= lane === 2 ? .25 : lane === 1 ? .6 : .9; d.infra = Math.max(infra, lane === 2 ? 1 : lane === 1 ? .6 : .2); }
    return d;
  };
  let f = dir(one ? best : q(R)), b = !one || contra ? dir(one ? best : q(L)) : null;
  // Against a one-way street with no contraflow for bikes: walk the bike on the pavement.
  const noPavement = /^(no|none)$/.test(t.sidewalk || t['sidewalk:both'] || '') || t.foot === 'no';
  if (!b && PAVED.test(hw) && !noPavement) b = { v: WALK_KMH / 3.6, stress: .05, fumes, infra: 0, push: 2 };
  if (one < 0) [f, b] = [b, f];
  const kind = hw === 'cycleway' ? 'the cycle path' : hw === 'pedestrian' ? 'the pedestrian street' : quiet && hw !== 'service' && hw !== 'living_street' ? 'the path' : '';
  return { f, b, road: !!road, kind, show: Math.max(f ? f.infra : 0, b ? b.infra : 0) >= .6 };
}

// Split Overpass JSON into compact parts for storage. keyOf(lat, lon) names the part a node belongs to (null = drop).
function parts(json, keyOf) {
  const at = new Map(), out = new Map();
  const part = k => out.get(k) || (out.set(k, { t: Date.now(), ids: new Set(), sig: [], ways: [] }), out.get(k));
  for (const e of json.elements) if (e.type === 'node') {
    at.set(e.id, e);
    const t = e.tags;
    if (t && (t.highway === 'traffic_signals' || t.crossing === 'traffic_signals' || t['crossing:signals'] === 'yes')) {
      const k = keyOf(e.lat, e.lon); if (k) part(k).sig.push(e.lat, e.lon);
    }
  }
  for (const e of json.elements) if (e.type === 'way' && e.tags && e.nodes) {
    const tags = {}, keys = new Set();
    for (const k in e.tags) if (KEEP.test(k)) tags[k] = e.tags[k];
    for (const id of e.nodes) { const n = at.get(id), k = n && keyOf(n.lat, n.lon); if (k) keys.add(k); }
    for (const k of keys) { const p = part(k); p.ways.push({ id: e.id, n: e.nodes, t: tags }); for (const id of e.nodes) p.ids.add(id); }
  }
  for (const p of out.values()) {
    const a = [];
    for (const id of p.ids) { const n = at.get(id); if (n) a.push(id, n.lat, n.lon); }
    p.nodes = Float64Array.from(a); p.sig = Float64Array.from(p.sig); delete p.ids;
  }
  return out;
}

const cell = (x, y, s) => Math.floor(x / s) * 100003 + Math.floor(y / s);
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy, t = L ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

// Build the routing graph. Each part: { nodes: [id, lat, lon, ...], sig: [lat, lon, ...], ways: [{ id, n: node ids, t: tags, q?: NO2 per segment }] }.
function build(list, air = CITIES.barcelona.no2) {
  const id2n = new Map(), lat = [], lon = [], deg = [], seen = new Set(), ways = [], cycle = [], sigs = [], no2 = [[], [], []];
  const ea = [], eb = [], ev = [], es = [], ef = [], ei = [], ew = [], ep = [], er = [], eq = [];
  for (const p of list) {
    const at = new Map();
    for (let i = 0; i < p.nodes.length; i += 3) at.set(p.nodes[i], i);
    for (let i = 0; i < p.sig.length; i++) sigs.push(p.sig[i]);
    for (const w of p.ways) {
      if (seen.has(w.id)) continue;
      seen.add(w.id);
      const c = classify(w.t);
      if (!c) continue;
      const W = ways.push({ name: w.t.name || '', kind: c.kind }) - 1, line = [];
      let prev = -1, run = null, rb = -1;
      w.n.forEach((id, k) => {
        let n = id2n.get(id);
        if (n === undefined) {
          const i = at.get(id);
          if (i === undefined) { prev = -1; return; }
          n = lat.length; id2n.set(id, n); lat.push(p.nodes[i + 1]); lon.push(p.nodes[i + 2]); deg.push(0);
        }
        if (prev >= 0 && prev !== n) {
          const q = (w.q && w.q[k - 1]) || 0, bd = band(q, air);
          deg[prev]++; deg[n]++;
          for (const [d, a, b] of [[c.f, prev, n], [c.b, n, prev]]) if (d) {
            ea.push(a); eb.push(b); ev.push(d.v); es.push(d.stress); ef.push(d.fumes); ei.push(d.infra); ew.push(W); ep.push(d.push); er.push(c.road ? 1 : 0); eq.push(q);
          }
          if (bd !== rb || !run) { run = bd < 0 ? null : [lat[prev], lon[prev]]; if (run) no2[bd].push(run); rb = bd; }
          if (run) run.push(lat[n], lon[n]);
        } else run = null;
        line.push(lat[n], lon[n]); prev = n;
      });
      if (c.show) cycle.push(line);
    }
  }
  const N = lat.length, n = ea.length;
  if (!n) return null;
  const lat0 = lat[0], lon0 = lon[0], kx = Math.cos(lat0 * RAD) * M;
  const X = new Float32Array(N), Y = new Float32Array(N);
  for (let i = 0; i < N; i++) { X[i] = (lon[i] - lon0) * kx; Y[i] = (lat[i] - lat0) * M; }
  const el = new Float32Array(n);
  for (let e = 0; e < n; e++) el[e] = Math.hypot(X[eb[e]] - X[ea[e]], Y[eb[e]] - Y[ea[e]]);

  // A cycle path next to a busy road shares its air: raise fumes for car-free ways within 20 m of a main road.
  const big = new Map();
  for (let e = 0; e < n; e++) if (er[e] && ef[e] >= .5) {
    for (let k = 0, m = Math.ceil(el[e] / 30); k <= m; k++) {
      const f = m ? k / m : 0, c = cell(X[ea[e]] + f * (X[eb[e]] - X[ea[e]]), Y[ea[e]] + f * (Y[eb[e]] - Y[ea[e]]), 40);
      (big.get(c) || (big.set(c, []), big.get(c))).push(e);
    }
  }
  for (let e = 0; e < n; e++) if (!er[e]) {
    const mx = (X[ea[e]] + X[eb[e]]) / 2, my = (Y[ea[e]] + Y[eb[e]]) / 2;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const r of big.get(cell(mx + i * 40, my + j * 40, 40)) || [])
      if (.85 * ef[r] > ef[e] && segDist(mx, my, X[ea[r]], Y[ea[r]], X[eb[r]], Y[eb[r]]) < 20) ef[e] = .85 * ef[r];
  }

  // Traffic lights. One junction has several signal nodes, so group nodes closer than 30 m into one zone.
  const S = sigs.length / 2, sx = new Float32Array(S), sy = new Float32Array(S), par = Int32Array.from({ length: S }, (_, i) => i), sgrid = new Map();
  const find = i => { while (par[i] !== i) i = par[i] = par[par[i]]; return i; };
  for (let i = 0; i < S; i++) {
    sx[i] = (sigs[2 * i + 1] - lon0) * kx; sy[i] = (sigs[2 * i] - lat0) * M;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const j of sgrid.get(cell(sx[i] + a * 30, sy[i] + b * 30, 30)) || [])
      if (Math.hypot(sx[i] - sx[j], sy[i] - sy[j]) < 30) par[find(i)] = find(j);
    const c = cell(sx[i], sy[i], 30);
    (sgrid.get(c) || (sgrid.set(c, []), sgrid.get(c))).push(i);
  }
  const grid = new Map();   // nodes in 50 m cells, also used to snap taps to the network
  for (let i = 0; i < N; i++) { const c = cell(X[i], Y[i], 50); (grid.get(c) || (grid.set(c, []), grid.get(c))).push(i); }
  const zone = new Int32Array(N), groups = new Map();
  for (let i = 0; i < S; i++) { const r = find(i); (groups.get(r) || (groups.set(r, []), groups.get(r))).push(i); }
  let z = 0;
  for (const g of groups.values()) {
    z++;
    let cx = 0, cy = 0, rad = 0;
    for (const i of g) { cx += sx[i] / g.length; cy += sy[i] / g.length; }
    for (const i of g) rad = Math.max(rad, Math.hypot(sx[i] - cx, sy[i] - cy));
    rad += 12;
    for (let a = -rad; a <= rad + 50; a += 50) for (let b = -rad; b <= rad + 50; b += 50) for (const i of grid.get(cell(cx + a, cy + b, 50)) || [])
      if (!zone[i] && Math.hypot(X[i] - cx, Y[i] - cy) <= rad) zone[i] = z;
  }


  // Pack edges by start node.
  const off = new Int32Array(N + 1);
  for (let e = 0; e < n; e++) off[ea[e] + 1]++;
  for (let i = 0; i < N; i++) off[i + 1] += off[i];
  const pos = off.slice(0, N), G = { N, lat: Float64Array.from(lat), lon: Float64Array.from(lon), X, Y, off, deg, ways, cycle, no2, grid, lat0, lon0, kx, vmax: 0,
    from: new Int32Array(n), to: new Int32Array(n), len: new Float32Array(n), time: new Float32Array(n), stress: new Float32Array(n),
    poll: new Float32Array(n), no2v: new Uint8Array(n), no2e: new Float32Array(n), infra: new Float32Array(n), sig: new Uint8Array(n), way: new Int32Array(n), push: new Uint8Array(n) };
  for (let e = 0; e < n; e++) {
    const a = ea[e], b = eb[e], i = pos[a]++;
    G.from[i] = a; G.to[i] = b; G.len[i] = el[e]; G.time[i] = el[e] / ev[e]; G.stress[i] = es[e]; G.infra[i] = ei[e]; G.way[i] = ew[e]; G.push[i] = ep[e];
    G.no2v[i] = Math.min(255, eq[e]);                 // value from the air map, 0 = none
    G.no2e[i] = eq[e] || estNO2(ef[e], air);               // value used for routing
    G.poll[i] = fumesOf(G.no2e[i], air);
    G.sig[i] = zone[b] && zone[b] !== zone[a] ? 1 : 0;
    G.vmax = Math.max(G.vmax, ev[e]);
  }

  // Keep taps on the main connected network.
  const cp = Int32Array.from({ length: N }, (_, i) => i), size = new Int32Array(N).fill(1);
  const root = i => { while (cp[i] !== i) i = cp[i] = cp[cp[i]]; return i; };
  for (let e = 0; e < n; e++) { const a = root(ea[e]), b = root(eb[e]); if (a !== b) { cp[a] = b; size[b] += size[a]; } }
  let top = 0;
  for (let i = 0; i < N; i++) if (cp[i] === i && size[i] > size[top]) top = i;
  top = root(top);
  G.main = Uint8Array.from({ length: N }, (_, i) => root(i) === top ? 1 : 0);
  return G;
}

// Nearest node of the main network within about 400 m. Returns -1 when there is none.
function snap(G, p) {
  const x = (p[1] - G.lon0) * G.kx, y = (p[0] - G.lat0) * M;
  let best = -1, bd = Infinity;
  for (let r = 0; r <= 8 && bd > (r - 1) * 50; r++)
    for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) if (Math.max(Math.abs(i), Math.abs(j)) === r)
      for (const n of G.grid.get(cell(x + i * 50, y + j * 50, 50)) || []) {
        const d = Math.hypot(G.X[n] - x, G.Y[n] - y);
        if (G.main[n] && d < bd) { bd = d; best = n; }
      }
  return best;
}

function heap() {
  const k = [], v = [];
  return {
    get size() { return k.length; },
    push(key, val) {
      let i = k.length; k.push(key); v.push(val);
      while (i) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
      k[i] = key; v[i] = val;
    },
    pop() {
      const top = v[0], lk = k.pop(), lv = v.pop(), n = k.length;
      if (n) {
        let i = 0;
        for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && k[c + 1] < k[c]) c++; if (k[c] >= lk) break; k[i] = k[c]; v[i] = v[c]; i = c; }
        k[i] = lk; v[i] = lv;
      }
      return top;
    },
  };
}

// A* search. Returns the list of edges from the start to d, or null.
// starts: one node, or a list of [node, cost, walking] (several starts: the search picks the best one). path.start = the start node it used.
// A state is a node plus "riding" or "walking", so getting off the bike (DIS) counts once per walking section.
function search(G, starts, d, m) {
  if (typeof starts === 'number') starts = [[starts, 0, 0]];
  const N2 = G.N * 2, g = new Float64Array(N2).fill(Infinity), via = new Int32Array(N2).fill(-1), prev = new Int32Array(N2).fill(-1), done = new Uint8Array(N2), H = heap();
  const hf = (1 - m.I) / G.vmax * .98, dx = G.X[d], dy = G.Y[d];
  let end = -1;
  for (const [s, c, w] of starts) { const st = s * 2 + (w ? 1 : 0); if (c < g[st]) { g[st] = c; H.push(c + Math.hypot(G.X[s] - dx, G.Y[s] - dy) * hf, st); } }
  while (H.size) {
    const st = H.pop();
    if (done[st]) continue;
    done[st] = 1;
    const u = st >> 1, walking = st & 1;
    if (u === d) { end = st; break; }
    for (let e = G.off[u]; e < G.off[u + 1]; e++) {
      const v = G.to[e], w = G.push[e] ? 1 : 0, ns = v * 2 + w;
      if (done[ns]) continue;
      const c = g[st] + G.time[e] * (1 + m.S * G.stress[e] + m.P * G.poll[e] - m.I * G.infra[e]) * (w ? m.W : 1) + m.SIG * G.sig[e] + (w && !walking ? m.DIS : 0);
      if (c < g[ns]) { g[ns] = c; via[ns] = e; prev[ns] = st; H.push(c + Math.hypot(G.X[v] - dx, G.Y[v] - dy) * hf, ns); }
    }
  }
  if (end < 0) return null;
  const path = [];
  let st = end;
  for (; prev[st] >= 0; st = prev[st]) path.push(via[st]);
  path.reverse();
  path.start = st >> 1;
  return path;
}

// Street segment under a moving rider: the nearest edge within maxD metres that points the way the rider goes (heading in degrees).
// Returns -1 when there is none.
function snapEdge(G, p, head, maxD = 40) {
  const x = (p[1] - G.lon0) * G.kx, y = (p[0] - G.lat0) * M, hx = Math.sin(head * RAD), hy = Math.cos(head * RAD);
  let best = -1, bs = Infinity;
  for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++)
    for (const a of G.grid.get(cell(x + i * 50, y + j * 50, 50)) || []) {
      if (!G.main[a]) continue;
      for (let e = G.off[a]; e < G.off[a + 1]; e++) {
        const b = G.to[e], ex = G.X[b] - G.X[a], ey = G.Y[b] - G.Y[a], L = Math.hypot(ex, ey);
        if (!L) continue;
        const cos = (ex * hx + ey * hy) / L;
        if (cos < .3) continue;                              // more than about 70° from the heading
        const d = segDist(x, y, G.X[a], G.Y[a], G.X[b], G.Y[b]);
        if (d > maxD) continue;
        const score = d + 20 * (1 - cos);
        if (score < bs) { bs = score; best = e; }
      }
    }
  return best;
}

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];

// Turn a list of edges into geometry, totals and turn instructions.
// lead: how the first instruction starts. '' = "Head north", 'continue' = "Continue" (new route while riding), 'uturn' = "Turn around".
// cut: metres of the first edge that are already behind the rider (new route while riding). The route then starts at the rider.
function describe(G, path, s, lead = '', cut = 0) {
  const nodes = [s], coords = [[G.lat[s], G.lon[s]]], cumD = [0], cumT = [0];
  let dist = 0, time = 0, ride = 0, signals = 0, fum = 0, busy = 0, calm = 0, walk = 0, mapped = 0;
  for (const e of path) {
    const l = G.len[e], v = G.to[e];
    dist += l; ride += G.time[e]; time += G.time[e] + SIGNAL_WAIT * G.sig[e]; signals += G.sig[e]; fum += G.no2e[e] * G.time[e];
    if (G.stress[e] >= .45) busy += l;
    if (G.infra[e] >= .6) calm += l;
    if (G.push[e]) walk += l;
    if (G.no2v[e]) mapped += l;
    nodes.push(v); coords.push([G.lat[v], G.lon[v]]); cumD.push(Math.round(dist * 10) / 10); cumT.push(Math.round(time * 10) / 10);
  }
  if (cut > 0 && path.length) {
    const e = path[0], f = Math.min(.99, cut / G.len[e]), cd = f * G.len[e], ct = f * cumT[1];
    coords[0] = [G.lat[s] + f * (G.lat[nodes[1]] - G.lat[s]), G.lon[s] + f * (G.lon[nodes[1]] - G.lon[s])];
    for (let i = 1; i < cumD.length; i++) { cumD[i] = Math.round((cumD[i] - cd) * 10) / 10; cumT[i] = Math.round((cumT[i] - ct) * 10) / 10; }
    dist -= cd; time -= ct;
    if (G.push[e]) walk -= cd;
  }
  // Walking sections: [first edge, edge after the last, why]
  const walks = [];
  for (let k = 0; k < path.length; k++) if (G.push[path[k]] && (!k || !G.push[path[k - 1]])) {
    let j = k;
    while (j < path.length && G.push[path[j]]) j++;
    walks.push([k, j, G.push[path[k]]]);
  }
  time += DISMOUNT * walks.length;
  for (const [, j] of walks) for (let i = j; i < cumT.length; i++) cumT[i] += DISMOUNT;
  const n = nodes.length, steps = [];
  const brg = (i, j) => Math.atan2(G.X[nodes[j]] - G.X[nodes[i]], G.Y[nodes[j]] - G.Y[nodes[i]]) / RAD;
  const back = i => { let j = i; while (j > 0 && cumD[i] - cumD[j] < 20) j--; return j; };
  const ahead = i => { let j = i; while (j < n - 1 && cumD[j] - cumD[i] < 20) j++; return j; };
  const way = k => G.ways[G.way[path[k]]];
  const label = k => { for (let j = k; j < path.length && cumD[j] - cumD[k] < 40; j++) if (way(j).name) return way(j).name; return k < path.length ? way(k).kind : ''; };
  if (n > 1) {
    const name = label(0), head = COMPASS[Math.round(((brg(0, ahead(0)) + 360) % 360) / 45) % 8], on = name ? ' on ' + name : '';
    const text = lead === 'uturn' ? 'Turn around' + on : lead === 'continue' ? 'Continue' + on : `Head ${head}${on}`;
    steps.push({ i: 0, d: 0, dir: lead === 'uturn' ? 'uturn' : 'start', head, name, text });
  }
  let last = null;
  for (let i = 1; i < n - 1; i++) {
    if (G.deg[nodes[i]] < 3) continue;
    const a = ((brg(i, ahead(i)) - brg(back(i), i) + 540) % 360) - 180, abs = Math.abs(a);
    if (abs < 40) continue;
    const same = last && cumD[i] - last.d < 25 && a > 0 === last.a > 0;   // one turn drawn as two bends
    if (same && abs <= Math.abs(last.a)) continue;
    const side = a > 0 ? 'right' : 'left', name = label(i), before = label(i - 1);
    const step = { i, d: cumD[i], a, dir: (abs > 135 ? 'sharp-' : abs < 60 ? 'bear-' : '') + side,
      text: (abs > 135 ? 'Sharp ' + side : abs < 60 ? 'Bear ' + side : 'Turn ' + side) + (name && name !== before ? ' onto ' + name : '') };
    if (same) Object.assign(last, step); else steps.push(last = step);
  }
  // Add the walking sections to the instructions. Where a turn is at the same place, join the two.
  const lower = s => s.charAt(0).toLowerCase() + s.slice(1);
  for (const [k, j, why] of walks) {
    const len = Math.max(10, Math.round((cumD[j] - cumD[k]) / 10) * 10), name = way(k).name, at = steps.find(s => s.i === k);
    const walk = (on, head = '') => `walk your bike${head} for ${len} m${on && name ? ' on ' + name : ''} (${WALK_WHY[why]})`;
    if (at && at.i === 0) at.text = lead === 'uturn' ? 'Turn around and ' + walk(true) : lead ? 'W' + walk(true).slice(1) : 'W' + walk(true, ' ' + at.head).slice(1);
    else if (at) at.text += ', then ' + walk(!at.text.endsWith(name));
    else steps.push({ i: k, d: cumD[k], dir: 'walk', text: 'Get off and ' + walk(true) });
    if (j < n - 1) {
      const next = steps.find(s => s.i === j);
      if (next) next.text = 'Get back on your bike and ' + lower(next.text);
      else steps.push({ i: j, d: cumD[j], dir: 'ride', text: 'Get back on your bike' + (label(j) ? ' on ' + label(j) : '') });
    }
  }
  steps.sort((a, b) => a.i - b.i);
  steps.push({ i: n - 1, d: dist, dir: 'arrive', text: 'Arrive at your destination' });
  return { coords, cumD, cumT, steps, walks: walks.map(([k, j]) => [k, j]), dist, time, signals, walk, no2: ride ? fum / ride : 0, busy: dist ? busy / dist : 0, calm: dist ? calm / dist : 0, mapped: dist ? mapped / dist : 0 };
}

// One route per mode between two graph nodes. null when the nodes are not connected.
function route(G, s, d) {
  const out = {};
  for (const k in MODES) {
    const p = s === d ? [] : search(G, s, d, MODES[k]);
    if (!p) return null;
    out[k] = describe(G, p, s);
  }
  return out;
}

// New route for a rider who is moving along edge e (see snapEdge): go on to the end of the edge, or turn round
// (UTURN seconds extra; on a one-way street, turn round and walk the bike). The route starts with the edge, so it starts under the rider.
const UTURN = 20;
function routeMoving(G, e, d, p) {
  const a = G.from[e], b = G.to[e], walking = G.push[e] ? 1 : 0;
  // t: how far along the edge the rider is (0 at a, 1 at b)
  let t = .5;
  if (p) {
    const x = (p[1] - G.lon0) * G.kx, y = (p[0] - G.lat0) * M, ex = G.X[b] - G.X[a], ey = G.Y[b] - G.Y[a], L = ex * ex + ey * ey;
    t = L ? Math.min(1, Math.max(0, ((x - G.X[a]) * ex + (y - G.Y[a]) * ey) / L)) : 0;
  }
  let back = -1;
  for (let k = G.off[b]; k < G.off[b + 1]; k++) if (G.to[k] === a && (back < 0 || G.push[back] > G.push[k])) back = k;
  const out = {};
  for (const k in MODES) {
    const starts = [[b, (1 - t) * G.time[e], walking]], bw = back >= 0 && G.push[back] ? 1 : 0;
    if (back >= 0) starts.push([a, UTURN + t * G.time[back] + (bw ? MODES[k].DIS : 0), bw]);
    const path = search(G, starts, d, MODES[k]);
    if (!path) return null;
    const turn = path.start === a && back >= 0;
    const first = turn ? back : e;
    out[k] = describe(G, [first, ...path], turn ? b : a, turn ? 'uturn' : 'continue', (turn ? 1 - t : t) * G.len[first]);
  }
  return out;
}

const api = { MODES, SIGNAL_WAIT, fumesOf, classify, parts, build, snap, snapEdge, search, describe, route, routeMoving };
root.Tranqui = api;
if (typeof module === 'object') module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
