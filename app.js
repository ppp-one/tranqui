/* Tranqui screen logic: map, search, route comparison, turn-by-turn navigation.
   All data is local: the files in data/<city>/ (see build/build.mjs). One city is open at a time. The route engine and search run in worker.js. */
'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const store = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem('tranqui.' + k)); return v == null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('tranqui.' + k, JSON.stringify(v)); } catch {} },
};
const C = self.TranquiCities;
const MODES = { calm: 'Calm', balanced: 'Balanced', fast: 'Fast' };
const TURN = { start: 0, walk: 0, ride: 0, uturn: 180, 'bear-left': -45, left: -90, 'sharp-left': -135, 'bear-right': 45, right: 90, 'sharp-right': 135, arrive: 180 };
const Nav = self.TranquiNav;
// Test mode (?sim in the address): a simulated GPS rides the route. Press and hold the map to put the rider somewhere else.
// ?sim=3: one fix each 3 s, to test the position between fixes.
const SIM = new URLSearchParams(location.search).has('sim'), SIM_EVERY = Math.max(1, +new URLSearchParams(location.search).get('sim') || 1);
const S = { city: null, from: null, to: null, me: null, routes: null, data: null, save: '', nav: null, busy: '', error: '', follow: true, open: store.get('open', false),
  mode: store.get('mode', 'balanced'), voice: store.get('voice', true) };
const recentKey = () => S.city === 'barcelona' ? 'recent' : 'recent.' + S.city;   // each city has its own recent destinations
let recents = [], hits = [], rid = 0;

const metres = (a, b) => Math.hypot((a.lat - b.lat) * 111320, (a.lon - b.lon) * 111320 * Math.cos(a.lat * Math.PI / 180));
const bearing = (a, b) => (Math.atan2((b.lon - a.lon) * Math.cos(a.lat * Math.PI / 180), b.lat - a.lat) * 180 / Math.PI + 360) % 360;
const fmtD = d => d < 950 ? Math.max(10, Math.round(d / 10) * 10) + ' m' : (d / 1000).toFixed(1) + ' km';
const fmtT = t => Math.max(1, Math.round(t / 60));
const clock = t => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

/* ---------- Map ---------- */
const dark = matchMedia('(prefers-color-scheme: dark)');
const map = L.map('map', { zoomControl: false }).setView(C.barcelona.centre, 13);
map.attributionControl.setPrefix(false).setPosition('bottomleft');
// Base map: vector map file data/<city>/map.*.pmtiles, drawn on the device by protomaps-leaflet.
let base = null;
function baseMap() {
  if (!S.data) return;
  if (base) base.remove();
  base = protomapsL.leafletLayer({ url: `data/${S.city}/${S.data.files.map}`, flavor: dark.matches ? 'dark' : 'light', lang: 'en', maxDataZoom: S.data.maxzoom || 15, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · Protomaps' });
  base.addTo(map).bringToBack();
}
map.createPane('lanes').style.zIndex = 350;
const overlay = L.canvas({ pane: 'lanes' }), line = w => L.polyline([], { renderer: overlay, weight: w, opacity: .75, interactive: false });
const lanesLayer = line(2.5), no2Lines = [line(3), line(3), line(3)], airLayer = L.layerGroup(no2Lines), routeLayer = L.layerGroup().addTo(map);
const pairs = l => { const o = []; for (let i = 0; i < l.length; i += 2) o.push([l[i], l[i + 1]]); return o; };
const meRing = L.circle([0, 0], { radius: 1, stroke: false, fillOpacity: .12, interactive: false });
const meDot = L.marker([0, 0], { icon: L.divIcon({ className: 'me', iconSize: [20, 20] }), interactive: false, zIndexOffset: 1000 });
const theme = () => {
  lanesLayer.setStyle({ color: css('--calm') }); meRing.setStyle({ fillColor: css('--balanced') });
  ['--ok', '--warn', '--bad'].forEach((v, i) => no2Lines[i].setStyle({ color: css(v) }));
  baseMap();
};
theme(); dark.addEventListener('change', theme);
new ResizeObserver(() => document.documentElement.style.setProperty('--sheet', $('#bottom').offsetHeight + 'px')).observe($('#bottom'));

for (const [id, layer] of [['lanes', lanesLayer], ['air', airLayer]]) {
  const b = $('#' + id), show = on => { b.setAttribute('aria-pressed', on); on ? layer.addTo(map) : layer.remove(); store.set(id, on); };
  show(store.get(id, false));
  b.onclick = () => show(b.getAttribute('aria-pressed') !== 'true');
}

function drawRoutes() {
  routeLayer.clearLayers();
  if (!S.routes) return;
  for (const k of Object.keys(MODES).filter(k => k !== S.mode).concat(S.mode)) {
    const on = k === S.mode, co = S.routes[k].coords;
    if (S.nav && !on) continue;
    if (on) L.polyline(co, { className: 'casing', interactive: false }).addTo(routeLayer);
    L.polyline(co, { className: `route ${k}${on ? ' on' : ''}` }).on('click', e => { L.DomEvent.stopPropagation(e); pick(k); }).addTo(routeLayer);
    if (on) for (const [a, b] of S.routes[k].walks || []) L.polyline(co.slice(a, b + 1), { className: 'walkseg', interactive: false }).addTo(routeLayer);   // walking: dotted
  }
  const co = S.routes[S.mode].coords;
  L.marker(co[0], { icon: L.divIcon({ className: 'end a', iconSize: [18, 18] }), interactive: false }).addTo(routeLayer);
  L.marker(co[co.length - 1], { icon: L.divIcon({ className: 'end', iconSize: [18, 18] }), interactive: false }).addTo(routeLayer);
}
const fit = () => S.routes && map.fitBounds(L.latLngBounds(Object.values(S.routes).flatMap(r => r.coords)),
  { paddingTopLeft: [30, $('#top').offsetHeight + 40], paddingBottomRight: [30, $('#bottom').offsetHeight + 30] });

/* ---------- Routes ---------- */
const pending = new Map();
let seq = 0, worker = null;
const ask = (type, q) => new Promise((res, rej) => { const id = ++seq; pending.set(id, [res, rej]); worker.postMessage({ ...q, type, id }); });
// A new worker for each city: it holds the street network and the search index of that city.
function startWorker() {
  if (worker) worker.terminate();
  pending.clear();
  worker = new Worker('worker.js');
  worker.onerror = () => { S.busy = ''; S.error = 'The route engine did not start. Reload the app.'; render(); };
  worker.onmessage = ({ data: m }) => {
    if (m.type === 'layers') { lanesLayer.setLatLngs(m.lanes.map(pairs)); m.no2.forEach((b, i) => no2Lines[i].setLatLngs(b.map(pairs))); return; }
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    m.type === 'error' ? p[1](Error(m.message)) : p[0](m.out);
  };
}
const inArea = p => { if (!S.data) return true; const [x0, y0, x1, y1] = S.data.bbox; return p.lon >= x0 && p.lon <= x1 && p.lat >= y0 && p.lat <= y1; };

async function plan() {
  if (!S.to) return;
  const from = S.nav ? S.me : S.from || S.me;
  S.error = '';
  if (!from || (!S.from && !S.nav && !inArea(from))) {
    S.routes = null; drawRoutes();
    const here = from && C.at(from);
    S.error = here && here !== S.city ? `You are in ${C[here].name}, and the map shows ${C[S.city].name}. Open ${C[here].name}, or tap the map and choose “Start here”.`
      : from ? 'You are outside the area of the offline map. Tap the map and choose “Start here”.' : 'Your location is not known. Tap the map and choose “Start here”.';
    return render();
  }
  S.busy = 'Finding routes…'; render();
  const id = ++rid;
  try {
    // While riding, the heading lets the engine start on the street under the rider, in the direction of travel.
    const routes = await ask('route', { from: [from.lat, from.lon], to: [S.to.lat, S.to.lon], head: S.nav && from.head != null ? from.head : null });
    if (id !== rid) return;
    S.busy = ''; S.routes = routes;
    if (S.nav) { S.nav = Nav.create(routes[S.mode]); say(routes[S.mode].steps[0].text, true); tick(); } else remember(S.to);
    drawRoutes(); render();
    if (!S.nav) fit();
  } catch (e) {
    if (id !== rid) return;
    S.busy = ''; S.error = e.message; render();
  }
}
function set(k, p) { S[k] = p; if (S.to) plan(); else render(); }
function pick(k) { S.mode = k; store.set('mode', k); drawRoutes(); render(); }
function clear() { S.to = null; S.routes = null; S.error = ''; rid++; S.busy = ''; drawRoutes(); render(); }
function remember(p) {
  if (!p || p.label === 'Dropped pin' || p.label === 'My location') return;
  recents = [p, ...recents.filter(r => r.label !== p.label)].slice(0, 5).map(({ label, lat, lon }) => ({ label, lat, lon }));
  store.set(recentKey(), recents);
}

/* ---------- Search: on the device, from data/places.*.json ---------- */
async function nameOf(p) {
  const label = await ask('reverse', { lat: p.lat, lon: p.lon }).catch(() => '');
  if (!label) return;
  p.label = label;
  if (S.to === p && S.routes) remember(p);
  render();
}
// Icons for the result list: street, address, place, recent, my location
const ICON = {
  Street: '<path d="M8 3 6 21M16 3l2 18M12 4v3m0 4v3m0 4v3"/>',
  Address: '<path d="M4 11 12 4l8 7v9H4zM10 20v-6h4v6"/>',
  recent: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
  me: '<circle cx="12" cy="12" r="4"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4"/>',
  place: '<path d="M12 21s-6-6.2-6-11a6 6 0 0 1 12 0c0 4.8-6 11-6 11z"/><circle cx="12" cy="10" r="2"/>',
};
const icon = h => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[h.icon] || ICON[h.sub] || (/^Address/.test(h.sub) ? ICON.Address : /^Street/.test(h.sub) ? ICON.Street : ICON.place)}</svg>`;
function showHits(k, list, empty) {
  hits = list;
  $('#hits').innerHTML = list.map((h, i) => `<li><button type="button" data-i="${i}" data-k="${k}">${icon(h)}<span><b>${esc(h.label)}</b>${h.sub ? `<small>${esc(h.sub)}</small>` : ''}</span></button></li>`).join('') ||
    (empty ? `<li class="none">${esc(empty)}</li>` : '');
  $('#hits').hidden = !$('#hits').innerHTML;
  typing();
}
// Shown when a field is empty: my location (start field) and recent destinations
function suggest(k) {
  const list = [];
  if (k === 'from' && S.me) list.push({ me: true, icon: 'me', label: 'My location', sub: '' });
  for (const p of recents) list.push({ ...p, icon: 'recent', sub: 'Recent' });
  showHits(k, list);
}
// While typing, the search panel gets the screen: the sheet and map buttons step aside.
const typing = () => document.body.classList.toggle('typing', ['from', 'to'].includes(document.activeElement && document.activeElement.id) || !$('#hits').hidden);
const vv = window.visualViewport;
if (vv) { const fit = () => document.documentElement.style.setProperty('--vvh', vv.height + 'px'); vv.addEventListener('resize', fit); fit(); }
const closeHits = () => { $('#hits').hidden = true; typing(); };

let timer;
for (const k of ['from', 'to']) {
  const inp = $('#' + k), clr = $(`[data-clear=${k}]`);
  inp.addEventListener('focus', () => { if (!inp.value.trim() || inp.value === (S[k] && S[k].label)) { inp.select(); suggest(k); } typing(); });
  inp.addEventListener('blur', () => setTimeout(typing, 200));
  inp.addEventListener('keydown', e => { if (e.key === 'Escape') { inp.blur(); closeHits(); } });
  inp.addEventListener('input', () => {
    clearTimeout(timer);
    clr.hidden = !inp.value;
    const q = inp.value.trim();
    if (!q) {
      if (S[k]) { S[k] = null; S.routes = null; S.error = ''; drawRoutes(); k === 'from' && S.to ? plan() : render(); }
      return suggest(k);
    }
    timer = setTimeout(async () => {
      try {
        const c = map.getCenter(), found = await ask('search', { text: q, lat: c.lat, lon: c.lng });
        if (inp.value.trim() === q) showHits(k, found, 'No place with this name in the area of the offline map. Try a street and number.');
      } catch (e) { showHits(k, [], e.message); }
    }, 120);
  });
  clr.addEventListener('click', () => { inp.value = ''; inp.dispatchEvent(new Event('input')); inp.focus(); });
}
$('#hits').addEventListener('click', e => {
  const b = e.target.closest('button[data-i]');
  if (!b) return;
  const k = b.dataset.k, p = hits[+b.dataset.i];
  $('#' + k).blur(); closeHits();
  if (p.me) return set('from', null);
  const place = { label: p.label, lat: p.lat, lon: p.lon };
  if (k === 'from' && !S.to) map.setView([p.lat, p.lon], 15);
  set(k, place);
});
$('#search').addEventListener('submit', e => { e.preventDefault(); const b = $('#hits button[data-i]'); if (b && !$('#hits').hidden) b.click(); });
$('#swap').onclick = () => { const a = S.from || (S.me ? { ...S.me } : null); S.from = S.to; S.to = a; S.routes = null; drawRoutes(); S.to ? plan() : render(); };

// Long press on the map: go there at once
map.on('contextmenu', e => {
  if (S.nav) { if (SIM) simMove(e.latlng); return; }
  closeHits();
  if (navigator.vibrate) navigator.vibrate(15);
  const p = { lat: e.latlng.lat, lon: e.latlng.lng, label: 'Dropped pin' };
  set('to', p); nameOf(p);
});
map.on('click', e => {
  if (S.nav) return;
  if (!$('#hits').hidden) { closeHits(); return; }   // first tap closes the result list
  const p = { lat: e.latlng.lat, lon: e.latlng.lng, label: 'Dropped pin' }, el = document.createElement('div');
  el.innerHTML = '<button type="button" data-k="from">Start here</button><button type="button" data-k="to">Go here</button>';
  el.onclick = ev => { const k = ev.target.dataset.k; if (!k) return; map.closePopup(); set(k, p); nameOf(p); };
  L.popup({ className: 'pick', closeButton: false, minWidth: 0 }).setLatLng(e.latlng).setContent(el).openOn(map);
});
const stopFollow = () => { S.follow = false; S.dragT = Date.now(); $('#locate').classList.remove('on'); };
map.on('dragstart', stopFollow);
map.on('zoomstart', () => { if (S.nav && !S.zoomSelf) stopFollow(); });   // a pinch zoom during navigation
// Zoom by the app: not a reason to stop following the rider
function zoomTo(ll, z) {
  if (map.getZoom() !== z) { S.zoomSelf = true; map.once('zoomend', () => { S.zoomSelf = false; }); }
  map.setView(ll, z);
}

/* ---------- Location ---------- */
// Browsers can stop a position watch without an error: on iOS after the app was in the background, after a timeout, or after
// a lost signal. So the app restarts the watch when the page comes back, and when no fix came for a while.
const GPS = { id: null, start: 0, last: 0, t: 0, denied: false, anchor: null, head: null, headT: 0 };
function watchGPS() {
  if (SIM || !navigator.geolocation) return;
  if (GPS.id != null) navigator.geolocation.clearWatch(GPS.id);
  GPS.start = Date.now();
  GPS.id = navigator.geolocation.watchPosition(g => onFix(g.coords, g.timestamp), e => {
    if (e.code === 1) { GPS.denied = true; navigator.geolocation.clearWatch(GPS.id); GPS.id = null; render(); }
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
}
setInterval(() => {
  if (SIM || document.hidden || GPS.denied) return;
  if (Date.now() - Math.max(GPS.last, GPS.start) > (S.nav ? 8000 : 30000)) watchGPS();
  if (S.nav) render();   // shows "Waiting for GPS" when the last fix is old
}, 4000);
const gpsAge = () => Date.now() - GPS.last;

function onFix(c, t = Date.now()) {
  if (t < GPS.t) return;                      // an older fix that came late
  GPS.t = t; GPS.last = Date.now(); GPS.denied = false;
  const first = !S.me, me = { lat: c.latitude, lon: c.longitude, acc: c.accuracy || 50, label: 'My location', t,
    speed: typeof c.speed === 'number' && c.speed >= 0 ? c.speed : null, head: null };
  // Direction of travel: the GPS course when moving, else from the last 10 m or more of movement. It is kept for 10 s.
  if (typeof c.heading === 'number' && !isNaN(c.heading) && me.speed > 1) me.head = c.heading;
  const a = GPS.anchor;
  if (!a) GPS.anchor = me;
  else if (metres(a, me) >= Math.max(10, me.acc / 2)) {
    const dt = (t - a.t) / 1000;
    if (me.head == null && dt < 20) me.head = bearing(a, me);
    if (me.speed == null && dt >= 2) me.speed = metres(a, me) / dt;
    GPS.anchor = me;
  }
  if (me.head != null) { GPS.head = me.head; GPS.headT = t; } else if (t - GPS.headT < 10000) me.head = GPS.head;
  S.me = me;
  if (first) {
    const here = S.city ? null : C.at(me);
    if (here) openCity(here);                 // first use: open the city you are in
    if (!S.to && inArea(me)) map.setView([me.lat, me.lon], 15);
    if (S.to && !S.from && !S.routes) plan(); else render();
  }
  tick();
  // On the route during navigation, the frame loop draws the dot on the route. Else the dot is at the fix.
  meRing.setRadius(me.acc);
  if (!(S.nav && S.nav.off === 0)) { meRing.setLatLng([me.lat, me.lon]); meDot.setLatLng([me.lat, me.lon]); }
  meRing.addTo(map); meDot.addTo(map);
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  watchGPS();
  if (S.nav) lock();
  if (S.reg) S.reg.update().catch(() => {});   // look for a new app version
});
watchGPS();

$('#locate').onclick = () => {
  if (GPS.denied || (!SIM && !navigator.geolocation)) { S.error = 'Location is off. Allow location for this site in the browser settings.'; return render(); }
  if (!S.me || gpsAge() > 8000) watchGPS();
  if (!S.me) { S.error = 'Waiting for your location…'; return render(); }
  S.follow = true; $('#locate').classList.add('on');
  zoomTo(S.nav && S.nav.off === 0 ? meDot.getLatLng() : [S.me.lat, S.me.lon], Math.max(map.getZoom(), 16));
};

/* ---------- Simulated GPS (test mode, ?sim) ---------- */
// Rides the current route at 18 km/h with a fix each second (or each SIM_EVERY seconds) and about 4 m of GPS noise.
const sim = { pos: null, d: 0, r: null, free: false, head: 0 };
function simMove(ll) { sim.pos = { lat: ll.lat, lon: ll.lng }; sim.free = true; }   // leave the route; ride on when a new route comes
if (SIM) setInterval(() => {
  const n = S.nav;
  if (!S.city) return;
  if (n && n.r !== sim.r) { sim.r = n.r; sim.free = false; sim.d = sim.pos ? Nav.locate(n, sim.pos).d : 0; }
  if (n && !sim.free) { sim.d = Math.min(n.r.dist, sim.d + 5 * SIM_EVERY); sim.pos = Nav.pointAt(n.r, sim.d); sim.head = sim.pos.head; }
  const p = sim.pos || S.from || { lat: C[S.city].centre[0], lon: C[S.city].centre[1] }, j = () => (Math.random() - .5) * 8 / 111320;
  onFix({ latitude: p.lat + j(), longitude: p.lon + j() / Math.cos(p.lat * Math.PI / 180), accuracy: 8, speed: n ? 5 : 0, heading: sim.head });
}, 1000 * SIM_EVERY);

/* ---------- Navigation ---------- */
// urgent: stop what is being said (the turn is now). Else wait in the queue.
function say(text, urgent) {
  if (!S.voice || !window.speechSynthesis || !text) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'en-GB';
  if (urgent) speechSynthesis.cancel();
  speechSynthesis.speak(u);
}
const buzz = p => { if (navigator.vibrate) navigator.vibrate(p); };
const lock = () => navigator.wakeLock && navigator.wakeLock.request('screen').then(l => { S.lock = l; }, () => {});

function startNav() {
  const r = S.routes[S.mode], a = r.coords[0];
  if (SIM) { sim.pos = { lat: a[0], lon: a[1] }; sim.r = null; GPS.anchor = null; onFix({ latitude: a[0], longitude: a[1], accuracy: 8 }); }
  if (!S.me) S.error = GPS.denied ? 'Location is off. Allow location to start navigation.' : 'Waiting for your location…';
  else if (r.dist < 30) S.error = 'You are already there.';
  else if (metres(S.me, { lat: a[0], lon: a[1] }) > 500) S.error = `You are ${fmtD(metres(S.me, { lat: a[0], lon: a[1] }))} from the start. Navigation works when you are on the route.`;
  else {
    S.error = ''; S.nav = Nav.create(r); S.follow = true; lock();
    say(r.steps[0].text, true);
    zoomTo([S.me.lat, S.me.lon], Math.max(map.getZoom(), 17));
    drawRoutes(); tick();
  }
  render();
}
function endNav() {
  S.nav = null; cancelAnimationFrame(raf); raf = 0;
  if (S.me) { meDot.setLatLng([S.me.lat, S.me.lon]); meRing.setLatLng([S.me.lat, S.me.lon]); }
  if (S.lock) S.lock.release().catch(() => {});
  drawRoutes(); render(); fit();
}
const speak = u => { if (u.say) { buzz(u.buzz === 2 ? [80, 60, 80] : 60); say(u.say, u.urgent); } };
// Each GPS fix during navigation
function tick() {
  const n = S.nav, me = S.me;
  if (!n || !me) return;
  if (me.acc <= 100) {                         // a fix from wifi or the cell network can be hundreds of metres off: show it, do not use it
    const u = Nav.update(n, me);
    if (u.arrived) { say('You have arrived', true); buzz([80, 60, 80]); return endNav(); }
    if (u.reroute && !S.busy) plan();
    speak(u);
  }
  if (!raf) raf = requestAnimationFrame(frame);
  render();
}
// Each screen frame during navigation: the position between fixes moves the dot, the map, the banner, and the announcements.
let raf = 0, panT = 0, last = '';
function frame() {
  raf = 0;
  const n = S.nav;
  if (!n) return;
  const now = Date.now(), u = Nav.advance(n, now);
  speak(u);
  const ll = u.pos ? [u.pos.lat, u.pos.lon] : S.me && [S.me.lat, S.me.lon];
  if (ll) { meDot.setLatLng(ll); meRing.setLatLng(ll); }
  const lost = n.off >= 2, text = lost ? '|' + (S.busy ? 'Finding a new route…' : 'Off the route') + '|0' : `${fmtD(n.next)}|${n.step.text}|${TURN[n.step.dir] || 0}`;
  if (text !== last) {                         // change the banner only when its text changes
    const [d, t, a] = (last = text).split('|');
    $('#next-d').textContent = d; $('#next-t').textContent = t; $('#arrow').style.transform = `rotate(${a}deg)`;
  }
  if (!S.follow && now - (S.dragT || 0) > 15000) { S.follow = true; $('#locate').classList.add('on'); }   // follow again 15 s after you moved the map
  // Move the map 4 times a second, each move a 0.25 s glide: smooth, and the map layers redraw only after each move.
  if (S.follow && ll && now - panT >= 250) { panT = now; map.panTo(ll, { animate: true, duration: .25, easeLinearity: 1, noMoveStart: true }); }
  raf = requestAnimationFrame(frame);
}

/* ---------- Bottom sheet ---------- */
function dataLine() {
  if (!S.data) return '';
  const { map: air, date: mean, bands: [a, b] } = C[S.city].no2, date = new Date(S.data.osm).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return `<p class="note">${esc(S.data.attribution)}.</p><p class="note">App version ${self.TRANQUI_VERSION}. Streets: OpenStreetMap, ${date}. NO₂: ${air}, ${esc(S.data.no2.year)} ${mean}. Air button: <b class="ok">≤ ${a}</b> · <b class="warn">${a}–${b}</b> · <b class="bad">&gt; ${b}</b> µg/m³.${S.save ? '<br>' + esc(S.save) : ''}</p>`;
}
function render() {
  const nav = S.nav, r = S.routes && S.routes[S.mode], err = S.error ? `<p class="err">${esc(S.error)}</p>` : '';
  $('#search').hidden = !!nav; $('#banner').hidden = !nav;
  document.body.classList.toggle('navigating', !!nav);
  document.body.classList.toggle('nocity', !S.city);
  $('#from').placeholder = S.me ? 'My location' : 'Tap the map to set a start';
  for (const k of ['from', 'to']) {
    if (document.activeElement !== $('#' + k)) $('#' + k).value = S[k] ? S[k].label : '';
    $(`[data-clear=${k}]`).hidden = !$('#' + k).value;
  }
  // The sheet shows the main actions; the handle opens the details (more).
  let h, more = '';
  if (nav) {
    const gps = SIM ? 'Test mode: simulated GPS. Press and hold the map to leave the route.'
      : gpsAge() > 8000 ? 'Waiting for GPS…' : S.me && S.me.acc > 50 ? `Weak GPS signal (± ${Math.round(S.me.acc)} m)` : '';
    h = `<div class="trip"><b>${fmtT(nav.tl)} min</b><span>${fmtD(nav.left)}</span><span>arrive ${clock(Date.now() + nav.tl * 1000)}</span></div>${err}${S.busy ? `<p>${esc(S.busy)}</p>` : ''}${gps ? `<p class="note">${esc(gps)}</p>` : ''}
      <div class="go three"><button class="main x" data-act="end">End</button><button class="x" data-act="voice">Voice ${S.voice ? 'on' : 'off'}</button><button class="x" data-act="centre">Centre</button></div>`;
  } else if (S.busy) h = `<p>${esc(S.busy)}</p>`;
  else if (r) {
    const pct = v => Math.round(v * 100) + '%';
    const card = k => { const x = S.routes[k]; return `<button class="mode x ${k}" role="radio" aria-checked="${k === S.mode}" data-mode="${k}"><span class="k">${MODES[k]}</span><b>${fmtT(x.time)}<small> min</small></b><span class="s">${fmtD(x.dist)} · ${x.signals} light${x.signals === 1 ? '' : 's'}</span></button>`; };
    const fact = (label, share, text) => `<div><dt>${label}</dt><dd><i style="--v:${Math.round(Math.min(1, share) * 100)}%"></i><b>${text}</b></dd></div>`;
    h = `<div class="modes" role="radiogroup" aria-label="Route style">${Object.keys(MODES).map(card).join('')}</div>
      ${r.walk > 20 ? `<p class="note">Includes ${fmtD(r.walk)} walking with the bike on the pavement (dotted on the map).</p>` : ''}${err}
      <div class="go"><button class="main x ${S.mode}" data-act="start">Start</button><button class="x" data-act="clear">Clear</button></div>`;
    more = `<dl class="facts">${fact('Cycle lanes and calm streets', r.calm, pct(r.calm))}${fact('Busy roads with no cycle lane', r.busy, pct(r.busy))}${fact(`NO₂ along the route (${C[S.city].no2.date})`, r.no2 / 60, Math.round(r.no2) + ' µg/m³')}</dl>
      <p class="note">${r.mapped > .95 ? `NO₂ from the ${C[S.city].no2.map}.` : `NO₂ from the ${C[S.city].no2.map} for ${pct(r.mapped)} of the route. For the rest, an estimate from the road type.`}</p>`;
  } else {
    const cities = `<div class="home"><h1>Tranqui</h1><div class="cities" role="radiogroup" aria-label="City">${Object.keys(C).map(k => `<button class="x" role="radio" aria-checked="${k === S.city}" data-city="${k}">${C[k].name}</button>`).join('')}</div></div>`;
    h = !S.city ? cities + '<p>Choose your city. The app then saves its map on this phone (25 to 40 MB).</p>' : `${cities}${err || '<p>Search, tap the map, or press and hold the map to go there.</p>'}${SIM ? '<p class="note">Test mode: simulated GPS.</p>' : ''}` +
      (recents.length ? `<div class="chips">${recents.map((p, i) => `<button class="x" data-recent="${i}">${esc(p.label)}</button>`).join('')}</div>` : '') +
      (S.save && !/^Saved/.test(S.save) ? `<p class="note">${esc(S.save)}</p>` : '');
    more = dataLine();
  }
  $('#sheet-body').innerHTML = `<div class="peek">${h}</div>` + (more ? `<div class="more"${S.open ? '' : ' hidden'}>${more}</div>` : '');
  $('#grip').hidden = !more;
  $('#grip').setAttribute('aria-expanded', !!(more && S.open));
  $('#grip').setAttribute('aria-label', S.open ? 'Hide details' : 'Show details');
}
// Sheet handle: tap, or swipe up and down
function openSheet(v) { S.open = v; store.set('open', v); render(); }
let swipe = null, swiped = false;
$('#bottom').addEventListener('pointerdown', e => {
  if (e.target.closest('#grip') || (!e.target.closest('button, input') && $('#sheet').scrollTop === 0)) swipe = e.clientY;
});
addEventListener('pointerup', e => {
  if (swipe === null) return;
  const dy = e.clientY - swipe;
  swipe = null;
  if (Math.abs(dy) > 30 && !$('#grip').hidden) { swiped = true; openSheet(dy < 0); setTimeout(() => { swiped = false; }, 300); }
});
$('#grip').addEventListener('click', () => { if (!swiped) openSheet(!S.open); });
$('#sheet-body').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.mode) return pick(b.dataset.mode);
  if (b.dataset.city) return openCity(b.dataset.city);
  if (b.dataset.recent) return set('to', recents[+b.dataset.recent]);
  ({ start: startNav, end: endNav, clear,
    voice() { S.voice = !S.voice; store.set('voice', S.voice); if (!S.voice && window.speechSynthesis) speechSynthesis.cancel(); render(); },
    centre() { S.follow = true; S.dragT = 0; $('#locate').classList.add('on'); if (S.me) zoomTo(meDot.getLatLng(), Math.max(map.getZoom(), 17)); } })[b.dataset.act]();
});

/* ---------- Start: read the data manifest, then keep a full copy of the data for offline use ---------- */
// Each city you open stays on the phone.
async function saveOffline(m, city) {
  if (!('serviceWorker' in navigator) || !window.caches) return;
  try {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise(r => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
    await fetch(`data/${city}/manifest.json`, { cache: 'no-cache' });   // now through the service worker, which keeps a copy
    const c = await caches.open('tranqui-data'), dir = new URL(`data/${city}/`, location.href).href, urls = Object.values(m.files).map(f => dir + f);
    const old = u => u.startsWith(dir) ? !u.endsWith('/manifest.json') && !urls.includes(u) : !Object.keys(C).some(k => u.includes(`/data/${k}/`));   // second case: files from before version 13
    for (const k of await c.keys()) if (old(k.url)) await c.delete(k);
    const total = Object.values(m.sizes).reduce((a, b) => a + b, 0), mb = n => (n / 1048576).toFixed(0);
    let done = 0, shown = -1;
    for (const [k, f] of Object.entries(m.files)) {
      const u = dir + f;
      if (await c.match(u)) { done += m.sizes[k]; continue; }
      const rd = (await fetch(u)).body.getReader();
      for (;;) {
        const { done: end, value } = await rd.read();
        if (end) break;
        if (S.city !== city) return rd.cancel();   // another city was opened
        done += value.length;
        if (Math.round(done / total * 50) !== shown) { shown = Math.round(done / total * 50); S.save = `Saving the map for offline use: ${mb(done)} of ${mb(total)} MB`; render(); }
      }
    }
    if (S.city === city) { S.save = 'Saved for offline use.'; render(); }
  } catch { if (S.city !== city) return; S.save = 'Not saved for offline use yet. The app tries again next time.'; render(); }
}
async function start() {
  render();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => { S.reg = r; }, () => {});
    // A new version took over: reload once to use it (not during navigation; it applies on the next start then).
    let had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !S.nav) location.reload(); had = true; });
  }
  // The city from last time. Before version 13 there was only Barcelona.
  const k = store.get('city', store.get('recent', []).length ? 'barcelona' : null);
  if (C[k]) openCity(k);
}
async function openCity(k) {
  if (S.nav || (k === S.city && S.data)) return;
  rid++;                                      // drop a route that is still being calculated
  Object.assign(S, { city: k, from: null, to: null, routes: null, data: null, error: '', busy: '', save: '' });
  store.set('city', k);
  recents = store.get(recentKey(), []); sim.pos = null;
  closeHits(); map.closePopup(); drawRoutes();
  if (base) { base.remove(); base = null; }
  for (const l of [lanesLayer, ...no2Lines]) l.setLatLngs([]);
  startWorker();
  map.setMaxBounds(null).setMinZoom(11).setView(C[k].centre, 14, { animate: false });
  render();
  let data;
  try {
    const r = await fetch(`data/${k}/manifest.json`, { cache: 'no-cache' });
    if (!r.ok) throw Error();
    data = await r.json();
  } catch {
    if (S.city !== k) return;
    S.error = `The map of ${C[k].name} is not on this phone yet. Connect to the internet and tap ${C[k].name} again.`;
    return render();
  }
  if (S.city !== k) return;
  S.data = data;
  const [x0, y0, x1, y1] = data.bbox;
  if (S.me && inArea(S.me)) map.setView([S.me.lat, S.me.lon], 15, { animate: false });
  else if (!inArea({ lat: C[k].centre[0], lon: C[k].centre[1] })) map.setView([(y0 + y1) / 2, (x0 + x1) / 2], 13, { animate: false });
  map.setMaxBounds([[y0 - .02, x0 - .03], [y1 + .02, x1 + .03]]);
  baseMap();
  worker.postMessage({ type: 'init', city: k, files: data.files });
  render();
  saveOffline(data, k);
}
start();
