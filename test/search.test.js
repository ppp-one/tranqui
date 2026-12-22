// Run: node test/search.test.js
const assert = require('assert');
const S = require('../search.js'), C = require('../cities.js');
const index = (places, city = 'barcelona') => S.index(places, C[city].search);

const places = {
  streets: [
    { name: 'Passatge de Permanyer', lat: 41.3906, lon: 2.1656 },
    { name: 'Carrer de Mallorca', lat: 41.3990, lon: 2.1700 },
    { name: 'Plaça de Catalunya', lat: 41.3870, lon: 2.1700 },
    { name: 'Carrer Major', lat: 41.3800, lon: 2.1500 },        // in Barcelona
    { name: 'Carrer Major', lat: 41.4500, lon: 2.2470 },        // in Badalona
    { name: 'Avinguda Diagonal', lat: 41.3950, lon: 2.1600 },
  ],
  addrs: [
    { street: 'Passatge de Permanyer', hn: '15', lat: 41.39050, lon: 2.16550 },
    { street: 'Passatge de Permanyer', hn: '17', lat: 41.39058, lon: 2.16560 },
    { street: 'Passatge de Permanyer', hn: '19', lat: 41.39066, lon: 2.16570 },
    { street: 'Carrer de Mallorca', hn: '401', lat: 41.4036, lon: 2.1744 },
    { street: 'Carrer Major', hn: '17', lat: 41.3801, lon: 2.1501 },
    { street: 'Carrer Major', hn: '17', lat: 41.4501, lon: 2.2471 },
  ],
  pois: [
    { name: 'Lingua Schools', kind: 'Language school', lat: 41.3880, lon: 2.1650, alt: '', addr: 'Carrer de Pau Claris 82' },
    { name: 'Basílica de la Sagrada Família', kind: 'Place of worship', lat: 41.4036, lon: 2.1744, alt: 'Temple Expiatori de la Sagrada Família', addr: '' },
    { name: 'Eixample', kind: 'Suburb', lat: 41.3900, lon: 2.1650, alt: '', addr: '' },
    { name: 'Forn Baluard', kind: 'Bakery', lat: 41.3810, lon: 2.1890, alt: '', addr: '' },
    { name: 'el Bon Pastor', kind: 'Neighbourhood', lat: 41.4360, lon: 2.2050, alt: '', addr: '' },
    { name: 'La Llosa', kind: 'Sports centre', lat: 41.4352, lon: 2.2062, alt: 'tennis|padel', addr: '' },
    { name: 'Club Tennis Pàdel Sant Gervasi', kind: 'Sports centre', lat: 41.4050, lon: 2.1300, alt: 'tennis|padel', addr: '' },
    { name: 'Club Pàdel Indoor', kind: 'Sports centre', lat: 41.3800, lon: 2.1200, alt: 'padel', addr: '' },
    { name: 'Bon Pastor. Valentí Chavarria. Centre Esportiu Municipal', kind: 'Sports centre', lat: 41.4365, lon: 2.2030, alt: '', addr: '' },
    { name: 'Parc Esportiu Urbà Varó de Viver. Skate Bon Pastor', kind: 'Pitch', lat: 41.4370, lon: 2.2040, alt: 'skateboard', addr: '' },
    { name: 'La Llosa de Baró de Viver', kind: 'Pedestrian', lat: 41.4390, lon: 2.2010, alt: '', addr: '' },
  ],
};
const P = index(places), at = [41.39, 2.165];
const top = q => S.search(P, q, ...at)[0] || {};
const eq = (q, label, sub) => {
  const r = top(q);
  assert.strictEqual(r.label, label, `"${q}" -> ${JSON.stringify(r)}`);
  if (sub) assert.strictEqual(r.sub, sub, `"${q}" sub -> ${r.sub}`);
};

// Full addresses as people write them
eq('Ptge. de Permanyer, 17, Eixample, 08009 Barcelona', 'Passatge de Permanyer 17', 'Address');
eq('Ptge de Permanyer 17 Barcelona', 'Passatge de Permanyer 17', 'Address');
eq('passatge permanyer, 17', 'Passatge de Permanyer 17', 'Address');
eq('c/ Mallorca 401, 08013 Barcelona', 'Carrer de Mallorca 401', 'Address');
eq('Carrer de Mallorca, 401', 'Carrer de Mallorca 401', 'Address');
eq('permanyer 18', 'Passatge de Permanyer 18', 'Address (near number 17)');
eq('mallorca 999', 'Carrer de Mallorca', 'Street (no number 999 found)');
eq('17 permanyer', 'Passatge de Permanyer 17', 'Address');   // number first
assert.ok(S.search(P, 'Carrer Major 17', ...at).every(r => !/no number/.test(r.sub)), 'no streets without the number when the address is found');
{ const Q = index({ streets: [{ name: 'Carrer Fila 1', lat: 41.39, lon: 2.16 }, { name: 'Carrer Fila 3', lat: 41.39, lon: 2.161 }], addrs: [], pois: [] });
  assert.deepStrictEqual(S.search(Q, 'fila 1', ...at).map(r => r.label + ' / ' + r.sub)[0], 'Carrer Fila 1 / Street', 'a number in a street name'); }
assert.ok(Math.abs(top('Ptge. de Permanyer, 17, Eixample, 08009 Barcelona').lat - 41.39058) < 1e-6, 'position of number 17');
// Same street name in two towns: the one nearer the map centre
assert.ok(S.search(P, 'carrer major 17', 41.45, 2.247)[0].lat > 41.44, 'Badalona when the map is there');
assert.ok(S.search(P, 'carrer major 17', 41.38, 2.15)[0].lat < 41.39, 'Barcelona when the map is there');

// Names
eq('linguaschools', 'Lingua Schools', 'Language school · Carrer de Pau Claris 82');
eq('lingua school', 'Lingua Schools');
eq('linguaschol', 'Lingua Schools');                         // still typing, one letter wrong
eq('Plaza Cataluña', 'Plaça de Catalunya');                  // Spanish spelling
eq('placa catalunya', 'Plaça de Catalunya');
eq('temple expiatori', 'Basílica de la Sagrada Família');    // alternative name
eq('sagrada familia', 'Basílica de la Sagrada Família');
eq('eixample', 'Eixample');                                  // a district on its own
eq('diagonal', 'Avinguda Diagonal');
eq('forn', 'Forn Baluard');
eq('bakery', 'Forn Baluard', 'Bakery');                        // by kind
eq('La Llosa de Bon Pastor Tennis I Padel', 'La Llosa', 'Sports centre');   // long name, shorter in the data
eq('llosa', 'La Llosa');
eq('cem bon pastor', 'Bon Pastor. Valentí Chavarria. Centre Esportiu Municipal');   // CEM = Centre Esportiu Municipal
eq('bon pastor centre esportiu', 'Bon Pastor. Valentí Chavarria. Centre Esportiu Municipal');
// Your real case: no place called "La Llosa" with tennis; the sports centre has no sport tags
const real = index({ ...places, pois: places.pois.filter(p => p.name !== 'La Llosa') });
const r1 = S.search(real, 'La Llosa de Bon Pastor Tennis I Padel', ...at);
console.log('real case:', r1.slice(0, 4).map(r => r.label).join(' | '));
assert.strictEqual(r1[0].label, 'Bon Pastor. Valentí Chavarria. Centre Esportiu Municipal', 'loose search: the sports centre in Bon Pastor first');
assert.strictEqual(S.search(real, 'padel bon pastor', ...at)[0].label, 'Bon Pastor. Valentí Chavarria. Centre Esportiu Municipal', 'sport near a named neighbourhood');
assert.strictEqual(S.search(P, 'padel', ...at)[0].label.includes('Pàdel') || S.search(P, 'padel', ...at)[0].label === 'La Llosa', true, 'an exact sport tag ranks before a sports centre without one');
eq('bon pastor', 'el Bon Pastor');                                 // the neighbourhood on its own
assert.ok(S.search(P, 'padel', 41.435, 2.206).slice(0, 2).map(r => r.label).includes('La Llosa'), 'by sport, nearest first');
assert.strictEqual(S.search(P, 'zzzzqq', ...at).length, 0, 'nothing for nonsense');
assert.strictEqual(S.search(P, 'zzzzqq yyyyxx', ...at).length, 0, 'nothing for two nonsense words');
assert.strictEqual(S.search(P, '08009', ...at).length, 0, 'a postcode alone finds nothing');
assert.ok(S.search(P, 'carrer', ...at).length > 0, 'a street-type word alone still finds streets');

// Copenhagen: Danish letters, short forms, floors, 4-digit postcodes
const DK = index({
  streets: [{ name: 'Nørrebrogade', lat: 55.6900, lon: 12.5530 }, { name: 'Gammel Kongevej', lat: 55.6740, lon: 12.5480 }, { name: 'Kongens Nytorv', lat: 55.6805, lon: 12.5860 },
    { name: 'Åboulevard', lat: 55.6830, lon: 12.5530 }, { name: 'Vesterbrogade', lat: 55.6720, lon: 12.5560 }, { name: 'Værnedamsvej', lat: 55.6725, lon: 12.5520 }],
  addrs: [['Nørrebrogade', '45', 55.6895], ['Nørrebrogade', '2', 55.6880], ['Nørrebrogade', '45A', 55.6896], ['Gammel Kongevej', '10', 55.6741], ['Åboulevard', '12', 55.6831], ['Vesterbrogade', '3', 55.6735]]
    .map(([street, hn, lat]) => ({ street, hn, lat, lon: 12.555 })),
  pois: [{ name: 'Rundetårn', kind: 'Attraction', lat: 55.6813, lon: 12.5757, alt: 'The Round Tower', addr: '' }, { name: 'Østerbro', kind: 'Suburb', lat: 55.7060, lon: 12.5770, alt: '', addr: '' },
    { name: 'Nørrebro', kind: 'Suburb', lat: 55.6950, lon: 12.5480, alt: '', addr: '' }],
}, 'copenhagen');
const dk = (q, label, sub) => { const r = S.search(DK, q, 55.68, 12.57)[0] || {}; assert.deepStrictEqual([r.label, r.sub], [label, sub], `"${q}" -> ${JSON.stringify(r)}`); };
for (const q of ['Nørrebrogade 45, 2200 København N', 'Nørrebrogade 45 2200 København N', 'Nørrebrogade 45, 2. tv, 2200 København N', 'Nørrebrogade 45, 2., 2200 Kbh N', 'nørrebrogade 45 st. th',
  'Nørrebrogade 45, 3. sal', 'norrebrogade 45', 'Noerrebrogade 45, Nørrebro, Copenhagen, Denmark']) dk(q, 'Nørrebrogade 45', 'Address');
dk('Nørrebrogade 45 A', 'Nørrebrogade 45A', 'Address');
dk('Gl. Kongevej 10', 'Gammel Kongevej 10', 'Address');
dk('Kgs. Nytorv', 'Kongens Nytorv', 'Street');
dk('aaboulevard 12', 'Åboulevard 12', 'Address');
dk('vaernedamsvej', 'Værnedamsvej', 'Street');
dk('Vesterbrogade 3, st. th, 1620 København V', 'Vesterbrogade 3', 'Address');
for (const q of ['rundetårn', 'rundetaarn', 'rundetarn', 'round tower']) dk(q, 'Rundetårn', 'Attraction');
for (const q of ['østerbro', 'osterbro', 'oesterbro']) dk(q, 'Østerbro', 'Suburb');
assert.strictEqual(S.search(DK, '2200', 55.68, 12.57).length, 0, 'a postcode alone finds nothing');

// Speed: 60 000 places, a search must be quick enough to run at every key press
const big = { streets: [], addrs: [], pois: [] };
for (let i = 0; i < 60000; i++) big.pois.push({ name: `Botiga ${i} del Barri`, kind: 'Shop', lat: 41.3 + i * 1e-6, lon: 2.1, alt: '', addr: '' });
const B = index(big), t = Date.now();
for (const q of ['botiga 123', 'linguaschools', 'barri gotic', 'Ptge. de Permanyer, 17, Eixample']) S.search(B, q, ...at);
const ms = (Date.now() - t) / 4;
assert.ok(ms < 150, `search takes ${ms} ms`);
console.log(`search: all tests passed (${ms.toFixed(0)} ms per search over 60 000 places)`);
