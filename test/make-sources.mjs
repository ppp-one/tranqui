// Writes stand-in source files for a test build: node test/make-sources.mjs OUT_DIR MAP.pmtiles
// Then: node build/build.mjs --city barcelona --from OUT_DIR --bbox 2.145,41.38,2.17,41.395 --out SITE/data
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const fixture = require('./fixture.js');
const [out, mapFile] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const fx = fixture(), at = (r, c) => fx.at(c * fx.STEP, r * fx.STEP);

// Latitude, longitude to ETRS89 / UTM 31N, as the Barcelona NO2 file stores them.
function toUtm31(lat, lon) {
  const a = 6378137, f = 1 / 298.257222101, k0 = .9996, e2 = f * (2 - f), ep2 = e2 / (1 - e2), R = Math.PI / 180;
  const p = lat * R, l = (lon - 3) * R, s = Math.sin(p), c = Math.cos(p), t = Math.tan(p), N = a / Math.sqrt(1 - e2 * s * s), T = t * t, C = ep2 * c * c, A = c * l;
  const M = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * p - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * Math.sin(2 * p) + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * Math.sin(4 * p) - 35 * e2 ** 3 / 3072 * Math.sin(6 * p));
  const x = k0 * N * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5 / 120) + 5e5;
  const y = k0 * (M + N * t * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * A ** 4 / 24 + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6 / 720));
  return [x, y];
}
const wkt = pts => 'LINESTRING (' + pts.map(([r, c, dn = 0]) => { const p = fx.at(c * fx.STEP, r * fx.STEP + dn); return toUtm31(p.lat, p.lon).map(v => v.toFixed(2)).join(' '); }).join(', ') + ')';

fs.writeFileSync(path.join(out, 'streets.json'), JSON.stringify({ elements: fx.elements, osm3s: { timestamp_osm_base: '2026-12-14T21:00:00Z' } }));

// Addresses along Carrer Fila 1 and named places
const el = [];
for (let c = 0; c < 9; c++) { const p = fx.at(c * fx.STEP, fx.STEP + 6); el.push({ type: 'node', id: 7000 + c, lat: p.lat, lon: p.lon, tags: { 'addr:street': 'Carrer Fila 1', 'addr:housenumber': String(2 * c + 1) } }); }
const sf = at(4, 7), forn = at(2, 3);
el.push({ type: 'way', id: 8000, center: { lat: sf.lat + .0003, lon: sf.lon }, tags: { name: 'Basílica de la Sagrada Família', amenity: 'place_of_worship', building: 'church' } });
el.push({ type: 'node', id: 8001, lat: forn.lat + .00005, lon: forn.lon, tags: { name: 'Forn Baluard', shop: 'bakery' } });
el.push({ type: 'node', id: 8002, lat: forn.lat, lon: forn.lon, tags: { name: 'Línia R2', railway: 'rail' } });   // must not appear
fs.writeFileSync(path.join(out, 'places.json'), JSON.stringify({ elements: el }));

// NO2 map: semicolon CSV, WKT in UTM, value ranges as in the city file
const rows = [['TRAM', 'Rang', 'GEOM_WKT'],
  ['T1', '45 - 50', wkt([[4, 0], [4, 4], [4, 8]])],                 // Gran Via
  ['T2', '< 20', wkt([[5, 0], [5, 8]])],                             // Carrer Verd
  ['T3', '35-40', wkt([[2, 0], [2, 8]])],                            // Carrer Fila 2
  ['T4', '> 55', wkt([[3.9, 3], [4.1, 3]])]];                        // short cross street at Gran Via: must not leak onto Gran Via
fs.writeFileSync(path.join(out, 'no2.csv'), '\uFEFF' + rows.map(r => r.map(v => /[;"]/.test(v) || v.includes(',') ? `"${v}"` : v).join(';')).join('\r\n'));
fs.copyFileSync(mapFile, path.join(out, 'map.pmtiles'));
console.log('sources written to', out);
