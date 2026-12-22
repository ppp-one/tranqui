/* Tranqui cities: everything that differs from one city to another. Used by the app, the worker and the build.
   To add a city: add an entry here, and its data sources to SOURCES in build/build.mjs.
     bbox    [minLon, minLat, maxLon, maxLat] of the offline data
     no2     clean, span: fumes factor = (NO2 - clean) / span. base, road: estimate where the air map has no value, base + road * fumes class.
             bands: limits of the Air colours, green | amber | red (µg/m³). map, date: name and date of the air map, shown in the app
     search  words are written as search.js compares them: no accents, lower case, æ = ae, ø = o, å = a
             optional: words that need not match (street types, linking words). region: words for the city and country
             postcode, number: what a postcode and a house number look like. firstNumber: the house number is the first number, not the last
             fold: spellings that count as the same. short: short forms. drop: text to ignore (floor, door)                              */
(function (root) {
'use strict';
const set = s => new Set(s.split(' '));
const CITIES = {
  barcelona: {
    name: 'Barcelona', centre: [41.3925, 2.165], bbox: [2.04, 41.31, 2.26, 41.48],
    no2: { clean: 20, span: 20, base: 25, road: 25, bands: [30, 40], map: 'Barcelona air map', date: 'yearly mean' },
    search: {
      optional: set('de del dels la les el els l d i y the of a c cl carrer calle street st av avda avinguda avenida avenue ' +
        'pg passeig paseo pl placa plaza pza square ptge pje passatge pasaje rda ronda trav travessera travessia gran via rambla rbla ' +
        'cami ctra carretera bda baixada'),
      region: set('barcelona bcn spain espana catalunya catalonia cataluna'),
      postcode: /^\d{5}$/, number: /^\d{1,4}[a-z]?$/, firstNumber: false, fold: [], short: {}, drop: null,
    },
  },
  copenhagen: {
    name: 'Copenhagen', centre: [55.6785, 12.5715], bbox: [12.44, 55.59, 12.68, 55.75],
    no2: { clean: 10, span: 20, base: 11, road: 19, bands: [20, 30], map: 'Copenhagen Air View map', date: 'long-term mean' },
    search: {
      optional: set('den det de og i af ved the of a st street road square avenue vej gade alle plads torv straede boulevard'),
      region: set('kobenhavn copenhagen kbh cph denmark danmark dk n o s v k c nv sv'),
      postcode: /^\d{4}$/, number: /^\d{1,3}[a-z]?$/, firstNumber: true,
      fold: [[/aa/g, 'a'], [/oe/g, 'o']],                                  // "Noerrebro" and "Aaboulevard", typed with no Danish keyboard
      short: { gl: 'gammel', gml: 'gammel', ndr: 'nordre', sdr: 'sondre', kgs: 'kongens', skt: 'sankt', chr: 'christian', blvd: 'boulevard', pl: 'plads' },
      drop: /\b(?:(?:\d{1,2}|st|kl) (?:sal )?(?:tv|th|mf)|\d{1,2} sal)\b/g,  // "2. tv", "st. th", "3. sal"
    },
  },
};
// The city whose area contains a position, or null.
CITIES.at = p => Object.keys(CITIES).find(k => { const b = CITIES[k].bbox; return b && p.lon >= b[0] && p.lon <= b[2] && p.lat >= b[1] && p.lat <= b[3]; }) || null;
Object.defineProperty(CITIES, 'at', { enumerable: false });
root.TranquiCities = CITIES;
if (typeof module === 'object') module.exports = CITIES;
})(typeof self !== 'undefined' ? self : globalThis);
