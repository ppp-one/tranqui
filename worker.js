/* Tranqui worker: loads the offline street network and search index, then answers route, search and naming requests. */
importScripts('cities.js', 'router.js', 'data.js', 'search.js');
const T = self.Tranqui, D = self.TranquiData, S = self.TranquiSearch, C = self.TranquiCities;
let G = null, P = null, loading = null;

async function load(city, files) {
  const get = async f => {
    const r = await fetch(`data/${city}/${f}`);
    if (!r.ok) throw Error('HTTP ' + r.status);
    return r.json();
  };
  try {
    const [streets, places] = await Promise.all([get(files.streets), get(files.places)]);
    G = T.build([D.decodeStreets(streets)], C[city].no2);
    P = S.index(D.decodePlaces(places), C[city].search);
  } catch (e) {
    throw Error('The street data did not load. Connect to the internet once and reload the app.');
  }
  postMessage({ type: 'layers', lanes: G.cycle, no2: G.no2 });
}

function route(q) {
  // A moving rider (heading known): start on the street segment under the rider, in the direction of travel.
  if (q.head != null) {
    const m = T.snapEdge(G, q.from, q.head), d = T.snap(G, q.to), r = m >= 0 && d >= 0 && T.routeMoving(G, m, d, q.from);
    if (r) return r;
  }
  const s = T.snap(G, q.from), e = T.snap(G, q.to);
  if (s < 0 || e < 0) throw Error(`The ${s < 0 ? 'start' : 'destination'} is outside the area of the offline data, or more than 400 m from a street you can ride.`);
  const r = T.route(G, s, e);
  if (!r) throw Error('No bike route connects these two points.');
  return r;
}

onmessage = async ({ data: q }) => {
  if (q.type === 'init') { loading = load(q.city, q.files); loading.catch(() => {}); return; }
  try {
    await loading;
    const out = q.type === 'route' ? route(q)
      : q.type === 'search' ? S.search(P, q.text, q.lat, q.lon)
      : S.reverse(P, G, T, q.lat, q.lon);
    postMessage({ id: q.id, type: 'result', out });
  } catch (e) { postMessage({ id: q.id, type: 'error', message: e.message || String(e) }); }
};
