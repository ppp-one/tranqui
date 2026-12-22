// Run: node test/router.test.js
const assert = require('assert');
const T = require('../router.js'), AIR = require('../cities.js').barcelona.no2;
const fixture = require('./fixture.js');

const fx = fixture(), one = T.parts(fx, () => 'all').get('all');
const G = T.build([one]);
const ll = (r, c) => { const p = fx.at(c * fx.STEP, r * fx.STEP); return [p.lat, p.lon]; };
const go = (a, b, g = G) => T.route(g, T.snap(g, ll(...a)), T.snap(g, ll(...b)));

// Tags
const res = { highway: 'residential', oneway: 'yes' };
assert.strictEqual(T.classify(res).b.push, 2, 'against a one-way street: walk the bike on the pavement');
assert.ok(T.classify(res).b.v < 1.5, 'at walking speed');
assert.strictEqual(T.classify({ ...res, sidewalk: 'no' }).b, null, 'no pavement: no walking either');
assert.strictEqual(T.classify({ ...res, foot: 'no' }).b, null, 'no pedestrians: no walking either');
assert.strictEqual(T.classify({ highway: 'trunk', oneway: 'yes' }).b, null, 'no walking along a trunk road');
assert.strictEqual(T.classify({ ...res, 'oneway:bicycle': 'no' }).b.push, 0, 'contraflow for bikes: ride');
assert.strictEqual(T.classify({ ...res, 'cycleway:left': 'opposite_lane' }).b.push, 0, 'opposite lane: ride');
assert.strictEqual(T.classify({ ...res, oneway: '-1' }).f.push, 2, 'oneway=-1 reverses the way');
assert.strictEqual(T.classify({ ...res, oneway: '-1' }).b.push, 0);
assert.strictEqual(T.classify({ highway: 'motorway' }), null);
assert.strictEqual(T.classify({ highway: 'primary', bicycle: 'no' }), null, 'roads closed to bikes are dropped');
assert.strictEqual(T.classify({ highway: 'pedestrian', bicycle: 'no' }).f.push, 1, 'walk the bike where riding is banned');
const pri = T.classify({ highway: 'primary', lanes: '4' }).f, trk = T.classify({ highway: 'primary', lanes: '4', 'cycleway:right': 'track' }).f;
assert.ok(trk.stress < pri.stress / 3 && trk.infra === 1, 'a protected track cuts stress');
assert.ok(T.classify({ highway: 'primary', hgv: 'designated' }).f.stress > T.classify({ highway: 'primary' }).f.stress, 'truck routes are worse');
assert.ok(T.classify({ highway: 'residential', maxspeed: '30' }).f.stress < T.classify({ highway: 'residential', maxspeed: '50' }).f.stress);

// A road where bikes must use the path beside it: open, but slower than the path, so a route takes the path
const must = T.classify({ highway: 'tertiary', bicycle: 'use_sidepath' }).f, track = T.classify({ highway: 'cycleway' }).f;
assert.ok(must && must.push === 0 && must.v < track.v * .6, 'use_sidepath: the path is much faster');

// Air values of each city
const DK = require('../cities.js').copenhagen.no2;
assert.strictEqual(T.fumesOf(10, DK), 0); assert.strictEqual(T.fumesOf(30, DK), 1);
{ const w = { ...one, ways: one.ways.map(x => ({ ...x, q: x.n.slice(1).map(() => 25) })) }, bcn = T.build([w], AIR), cph = T.build([w], DK);
  assert.ok(bcn.no2[0].length && !bcn.no2[1].length, '25 µg/m³ is green in Barcelona');
  assert.ok(cph.no2[1].length && !cph.no2[0].length, '25 µg/m³ is amber in Copenhagen');
  const none = T.build([one], DK).no2e;
  assert.ok(Math.min(...none) >= DK.base && Math.max(...none) < 40, 'estimates use the Copenhagen background: ' + Math.max(...none)); }

// Along the main road: west end to east end of Gran Via
const r = go([4, 0], [4, 7]);
for (const k in r) console.log(k.padEnd(9), Math.round(r[k].time) + ' s', Math.round(r[k].dist) + ' m', r[k].signals + ' lights',
  'busy ' + r[k].busy.toFixed(2), 'calm ' + r[k].calm.toFixed(2), 'NO2 ' + r[k].no2.toFixed(1), '|', r[k].steps.map(s => s.text).join(' > '));
assert.ok(r.fast.time <= r.balanced.time + 1 && r.balanced.time <= r.calm.time + 1, 'fast <= balanced <= calm in time');
assert.ok(r.calm.signals <= r.fast.signals && r.calm.no2 <= r.fast.no2 && r.calm.busy <= r.fast.busy, 'calm is no worse on lights, fumes, busy roads');
assert.strictEqual(r.calm.busy, 0, 'calm keeps off the 4-lane road');
assert.ok(r.calm.signals < 5, 'calm uses the street with few lights');
for (const k in r) {
  const x = r[k];
  assert.strictEqual(x.coords.length, x.cumD.length);
  assert.ok(Math.abs(x.cumD.at(-1) - x.dist) < 1 && Math.abs(x.cumT.at(-1) - x.time) < 1);
  assert.strictEqual(x.steps[0].dir, 'start');
  assert.strictEqual(x.steps.at(-1).dir, 'arrive');
}
assert.ok(r.calm.steps.some(s => /^Turn (left|right) onto Carrer Verd$/.test(s.text)), 'turn instruction names the street');

// One-way streets: row 1 runs east only. A long trip west rides on another street; it does not walk 1 km.
for (const [k, x] of Object.entries(go([1, 8], [1, 0]))) {
  assert.ok(x.dist > 8 * fx.STEP + 100, 'long trip: does not go against the one-way street: ' + k);
  assert.ok(x.walk <= fx.STEP + 5, 'long trip: walks one block at most: ' + k);
}
// Destination one block back on the one-way street: walk one block, no loop around three blocks
const u = go([1, 3], [1, 2]);
console.log('u-turn fast', Math.round(u.fast.time) + ' s', Math.round(u.fast.dist) + ' m, walk ' + Math.round(u.fast.walk) + ' m');
assert.ok(u.fast.time <= u.balanced.time + 1, 'fast: walks only if that is quicker');
for (const [k, x] of Object.entries(u).filter(([k]) => k !== 'fast')) {
  console.log('u-turn', k.padEnd(9), Math.round(x.time) + ' s', Math.round(x.dist) + ' m, walk ' + Math.round(x.walk) + ' m |', x.steps.map(s => s.text).join(' > '));
  assert.ok(Math.abs(x.walk - fx.STEP) < 2 && Math.abs(x.dist - fx.STEP) < 2, 'one block on foot: ' + k);
  assert.deepStrictEqual(x.walks, [[0, x.coords.length - 1]], 'walking section for the map: ' + k);
  assert.strictEqual(x.steps[0].text, 'Walk your bike west for 130 m on Carrer Fila 1 (one-way street)');
  assert.ok(Math.abs(x.time - (fx.STEP / (4.5 / 3.6) + 10)) < 15, 'time at walking speed plus getting off: ' + k);
}
// Walk one block against the one-way street, get back on the bike, ride on
const u2 = go([0, 1], [0, 4]).balanced;
console.log('u-turn 2', Math.round(u2.time) + ' s', Math.round(u2.dist) + ' m, walk ' + Math.round(u2.walk) + ' m |', u2.steps.map(s => s.text).join(' > '));
assert.ok(u2.walk > 0 && u2.walk < u2.dist, 'part walking, part riding');
assert.strictEqual(u2.steps[1].text, 'Get back on your bike and turn left onto Carrer Columna 2', 'tells you to ride again');
assert.ok(u2.dist < 700, 'shorter than the loop without walking (931 m)');
assert.ok(Math.abs(u2.cumT.at(-1) - u2.time) < 1, 'times add up with the stop to get off');
// Walking happens only where it saves a long loop: the default trip has no walking
for (const k in r) assert.strictEqual(r[k].walk, 0, 'no walking on the Gran Via trip: ' + k);

// A cycle path beside a main road shares its fumes
const cyc = [...G.way].findIndex(i => G.ways[i].name === 'Carril bici Gran Via');
assert.ok(G.poll[cyc] > .5 && G.infra[cyc] === 1, 'cycle path near primary road has raised fumes');

// Yearly NO2 per segment from the air map sets fumes; without a value, fumes follow the road class
const mapped = structuredClone(one);
for (const w of mapped.ways) if (w.t.name === 'Carrer Fila 2') w.q = w.n.slice(1).map((_, i) => i < 4 ? 52 : 18);
const M2 = T.build([mapped]);
const fila2 = [...Array(M2.to.length).keys()].filter(e => M2.ways[M2.way[e]].name === 'Carrer Fila 2');
const vals = new Set(fila2.map(e => M2.no2v[e]));
assert.ok(vals.has(52) && vals.has(18) && vals.size === 2, 'segment values kept: ' + [...vals]);
assert.ok(fila2.every(e => Math.abs(M2.poll[e] - T.fumesOf(M2.no2v[e], AIR)) < 1e-6 && M2.no2e[e] === M2.no2v[e]), 'fumes follow the map value');
assert.strictEqual(T.fumesOf(40, AIR), 1); assert.strictEqual(T.fumesOf(15, AIR), 0);
assert.strictEqual(M2.no2[2].length, 1, 'one high-NO2 line for the overlay');
assert.strictEqual(M2.no2[0].length, 1, 'one low-NO2 line for the overlay');
const gv = [...G.way].findIndex(i => G.ways[i].name === 'Gran Via'), res2 = [...G.way].findIndex(i => G.ways[i].name === 'Carrer Fila 2');
assert.ok(G.poll[gv] > G.poll[res2] && G.no2v[gv] === 0 && G.no2e[gv] > 45, 'estimate: main road worse than side street');
const rr = go([2, 7], [2, 0], M2);   // row 2 is one-way westbound
assert.ok(rr.fast.mapped > .3 && rr.fast.mapped <= 1, 'route reports its share with map values');

// Several signal nodes at one junction count once
const extra = JSON.parse(JSON.stringify(fx));
for (const [i, dx, dy] of [[1, 9, 0], [2, -9, 0], [3, 0, 9]]) { const q = fx.at(3 * fx.STEP + dx, 2 * fx.STEP + dy); extra.elements.push({ type: 'node', id: 9000 + i, lat: q.lat, lon: q.lon, tags: { crossing: 'traffic_signals' } }); }
const G2 = T.build([T.parts(extra, () => "all").get("all")]);
assert.strictEqual(go([2, 0], [2, 8], G2).fast.signals, go([2, 0], [2, 8]).fast.signals, 'junction with 4 signal nodes counts once');

// Data split into tiles gives the same routes
const tiles = T.parts(fx, (lat, lon) => (lon > 2.156 ? 'e' : 'w') + (lat > 41.39 ? 'n' : 's'));
assert.strictEqual(tiles.size, 4);
const r4 = go([4, 0], [4, 7], T.build([...tiles.values()]));
for (const k in r) assert.ok(Math.abs(r4[k].time - r[k].time) < .5 && r4[k].signals === r[k].signals, 'tiled graph matches: ' + k);

// Far from any street
assert.strictEqual(T.snap(G, [41.6, 2.5]), -1);
console.log('router: all tests passed');
