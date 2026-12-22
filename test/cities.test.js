// Run: node test/cities.test.js            checks cities.js, and that every app file is cached and published
//      node test/cities.test.js data       also checks the built data of each city
const assert = require('assert'), fs = require('fs'), path = require('path');
const C = require('../cities.js'), T = require('../router.js'), D = require('../data.js'), S = require('../search.js');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

assert.deepStrictEqual(Object.keys(C), ['barcelona', 'copenhagen']);
for (const [k, c] of Object.entries(C)) assert.strictEqual(C.at({ lat: c.centre[0], lon: c.centre[1] }), k, 'the centre is in the area: ' + k);
assert.strictEqual(C.at({ lat: 48.85, lon: 2.35 }), null, 'Paris is in no city');

// A script that is missing in the offline cache or on the published site stops the app
const scripts = [...read('index.html').matchAll(/<script src="([\w-]+\.js)"/g)].map(m => m[1])
  .concat([...read('worker.js').match(/importScripts\(([^)]*)\)/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]), 'worker.js');
assert.ok(scripts.includes('cities.js') && scripts.includes('router.js'));
for (const f of scripts) {
  assert.ok(read('sw.js').includes(`'${f}'`), 'in the offline cache (sw.js): ' + f);
  assert.ok(read('.github/workflows/pages.yml').match(/cp -r (.*) _site/)[1].split(' ').includes(f), 'published (pages.yml): ' + f);
}

// Built data: a ride across the centre, a well-known place, an address
const RIDES = {
  barcelona: { a: [41.3874, 2.1686], b: [41.4036, 2.1744], km: [1.5, 5], find: { 'sagrada familia': 'Sagrada Família', 'Carrer de Mallorca 401': 'Carrer de Mallorca 401' } },
  copenhagen: { a: [55.6833, 12.5716], b: [55.6634, 12.6012], km: [2.8, 6], find: { rundetaarn: 'Rundetårn', 'Nørrebrogade 45, 2200 København N': 'Nørrebrogade 45' } },
};
const dir = process.argv[2];
if (dir) for (const [k, t] of Object.entries(RIDES)) {
  const get = f => JSON.parse(fs.readFileSync(path.join(dir, k, f))), m = get('manifest.json');
  const G = T.build([D.decodeStreets(get(m.files.streets))], C[k].no2), P = S.index(D.decodePlaces(get(m.files.places)), C[k].search);
  const r = T.route(G, T.snap(G, t.a), T.snap(G, t.b));
  for (const x in r) {
    assert.ok(r[x].dist > t.km[0] * 1000 && r[x].dist < t.km[1] * 1000, `${k} ${x}: ${Math.round(r[x].dist)} m`);
    assert.ok(r[x].mapped > .4, `${k} ${x}: ${Math.round(r[x].mapped * 100)} % of the route has a value from the air map`);
  }
  assert.ok(r.calm.no2 <= r.fast.no2 + 3, k + ': calm has no dirtier air than fast');
  for (const [q, label] of Object.entries(t.find)) assert.ok(S.search(P, q, ...t.a)[0].label.includes(label), `${k}: "${q}" -> ${S.search(P, q, ...t.a)[0].label}`);
  assert.ok(fs.existsSync(path.join(dir, k, m.files.map)), k + ': map file');
  console.log(k, Object.keys(r).map(x => `${x} ${(r[x].dist / 1000).toFixed(1)} km, NO2 ${r[x].no2.toFixed(0)}`).join(' | '));
}
console.log('cities: all tests passed');
