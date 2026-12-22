// A model Eixample: 9 x 9 streets, 133 m blocks, in Overpass JSON form. Used by the tests only.
const LAT0 = 41.385, LON0 = 2.150, STEP = 133, KX = Math.cos(LAT0 * Math.PI / 180) * 111320;
const at = (east, north) => ({ lat: LAT0 + north / 111320, lon: LON0 + east / KX });
const id = (r, c) => 1000 + r * 100 + c;

module.exports = function fixture() {
  const el = [];
  for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) {
    const lights = r !== 5 || c === 4;   // row 5 is a green street with one signalled crossing
    el.push({ type: 'node', id: id(r, c), ...at(c * STEP, r * STEP), ...(lights ? { tags: { highway: 'traffic_signals' } } : {}) });
  }
  for (let c = 0; c < 9; c++) el.push({ type: 'node', id: 5000 + c, ...at(c * STEP, 4 * STEP + 8) });   // cycle path 8 m north of row 4
  for (let r = 0; r < 9; r++) {
    const nodes = [...Array(9)].map((_, c) => id(r, c));
    const tags = r === 4 ? { highway: 'primary', name: 'Gran Via', lanes: '4', maxspeed: '50' }
      : r === 5 ? { highway: 'living_street', name: 'Carrer Verd' }
      : { highway: 'residential', name: 'Carrer Fila ' + r, oneway: 'yes', lanes: '2', maxspeed: '30' };
    el.push({ type: 'way', id: 100 + r, nodes: r % 2 || r === 4 ? nodes : nodes.reverse(), tags });
  }
  for (let c = 0; c < 9; c++) {
    const nodes = [0, 1, 2, 3, 4].map(r => id(r, c)).concat(5000 + c, [5, 6, 7, 8].map(r => id(r, c)));
    const tags = c === 4 ? { highway: 'secondary', name: 'Passeig Central', lanes: '2' }
      : { highway: 'residential', name: 'Carrer Columna ' + c, oneway: 'yes', maxspeed: '30' };
    el.push({ type: 'way', id: 200 + c, nodes: c % 2 ? nodes.reverse() : nodes, tags });
  }
  el.push({ type: 'way', id: 300, nodes: [...Array(9)].map((_, c) => 5000 + c), tags: { highway: 'cycleway', name: 'Carril bici Gran Via' } });
  return { elements: el, at, id, STEP };
};
