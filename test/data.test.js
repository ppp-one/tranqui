// Checks a test build: node test/data.test.js SITE/data/barcelona
// Make it with: node test/make-sources.mjs SRC MAP.pmtiles; python3 test/make-pbf.py SRC; delete SRC/streets.json and SRC/places.json;
// node build/build.mjs --city barcelona --from SRC --bbox 2.145,41.38,2.17,41.395 --out SITE/data
const assert = require('assert');
const fs = require('fs'), path = require('path');
const T = require('../router.js'), D = require('../data.js'), S = require('../search.js'), C = require('../cities.js'), fixture = require('./fixture.js');
const dir = process.argv[2], m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json')));
const streets = JSON.parse(fs.readFileSync(path.join(dir, m.files.streets))), places = JSON.parse(fs.readFileSync(path.join(dir, m.files.places)));
const fx = fixture(), ll = (r, c, dn = 0) => { const p = fx.at(c * fx.STEP, r * fx.STEP + dn); return [p.lat, p.lon]; };

// The decoded network routes like the original OSM data
const G0 = T.build([T.parts(fx, () => 'a').get('a')]), G = T.build([D.decodeStreets(streets)]);
assert.strictEqual(G.to.length, G0.to.length, 'same number of edges');
const r0 = T.route(G0, T.snap(G0, ll(4, 0)), T.snap(G0, ll(4, 7))), r1 = T.route(G, T.snap(G, ll(4, 0)), T.snap(G, ll(4, 7)));
for (const k in r0) assert.ok(Math.abs(r0[k].dist - r1[k].dist) < 1 && r0[k].signals === r1[k].signals, 'same route: ' + k);

// NO2 values from the city map landed on the right streets
const vals = name => new Set([...G.way.keys()].filter(e => G.ways[G.way[e]].name === name).map(e => G.no2v[e]));
assert.deepStrictEqual([...vals('Gran Via')], [48], 'Gran Via 45-50 -> 47.5 (rounded 48), not the 55+ of the cross street');
assert.deepStrictEqual([...vals('Carrer Verd')], [18], 'Carrer Verd < 20 -> 17.5');
assert.deepStrictEqual([...vals('Carrer Fila 2')], [38], 'Carrer Fila 2 35-40 -> 37.5');
assert.deepStrictEqual([...vals('Carril bici Gran Via')], [48], 'cycle path beside Gran Via shares its air');
assert.ok(vals('Carrer Columna 3').has(58) && vals('Carrer Columna 3').has(0), 'cross street: value only on the short mapped section');
assert.deepStrictEqual([...vals('Carrer Fila 1')], [0], 'unmapped street');
const calm = T.route(G, T.snap(G, ll(4, 0)), T.snap(G, ll(4, 7))).calm;
assert.ok(calm.no2 < 30 && calm.mapped > .3, `calm route uses the low-NO2 street: ${calm.no2.toFixed(1)} µg/m³, ${(calm.mapped * 100).toFixed(0)} % mapped`);

// Search on the device
const P = S.index(D.decodePlaces(places), C.barcelona.search), [la, lo] = ll(4, 4);
const first = q => (S.search(P, q, la, lo)[0] || {});
assert.strictEqual(first('sagrada').label, 'Basílica de la Sagrada Família');
assert.strictEqual(first('sagrada').sub, 'Place of worship');
assert.strictEqual(first('basilica familia').label, 'Basílica de la Sagrada Família', 'word order and accents do not matter');
assert.strictEqual(first('forn').sub, 'Bakery');
assert.deepStrictEqual([first('fila 1 7').label, first('fila 1 7').sub], ['Carrer Fila 1 7', 'Address'], 'street and house number');
assert.deepStrictEqual([first('carrer de la fila 1, 7').label], ['Carrer Fila 1 7'], 'street type words are optional');
assert.strictEqual(first('gran via').label, 'Gran Via');
assert.strictEqual(S.search(P, 'linia r2', la, lo).length, 0, 'railway lines are not places');
assert.strictEqual(S.search(P, 'zzzz', la, lo).length, 0);
assert.deepStrictEqual([first('linguaschools').label, first('linguaschools').sub], ['Linguaschools', 'Place'], 'named point with no category');
assert.deepStrictEqual([first('escola relacio').label, first('escola relacio').sub], ['Escola Relació', 'School · Carrer Fila 2 40'], 'place drawn as a relation, with its address');
assert.ok(Math.abs(first('escola relacio').lat - 41.3884) < 1e-4 && Math.abs(first('escola relacio').lon - 2.1565) < 1e-4, 'relation position: centre of its ways');
assert.strictEqual(S.search(P, 'parada fila', la, lo).filter(r => r.label === 'Parada Fila 2').length, 0, 'bus stops are not places');
assert.strictEqual(S.search(P, 'far cafe', la, lo).length, 0, 'nothing from outside the area');
assert.deepStrictEqual([first('Carrer Fila 1, 7, 08009 Barcelona').label], ['Carrer Fila 1 7'], 'address with postcode and city');

// Naming a tapped point
const [al, ao] = ll(1, 3, 8);
assert.strictEqual(S.reverse(P, G, T, al, ao), 'Carrer Fila 1 7', 'address within 35 m');
const [vl, vo] = ll(5, 6, 5);
assert.strictEqual(S.reverse(P, G, T, vl, vo), 'Carrer Verd', 'else the nearest named street');
console.log('data build and search: all tests passed');
