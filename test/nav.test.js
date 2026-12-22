// Run: node test/nav.test.js
// Simulated rides on the model Eixample (test/fixture.js): GPS noise, missed turns, wrong way, bad fixes, sparse fixes.
const assert = require('assert');
const T = require('../router.js'), Nav = require('../nav.js');
const fixture = require('./fixture.js');

const fx = fixture(), G = T.build([T.parts(fx, () => 'all').get('all')]);
const ll = (r, c) => { const p = fx.at(c * fx.STEP, r * fx.STEP); return [p.lat, p.lon]; };
const go = (a, b) => T.route(G, T.snap(G, ll(...a)), T.snap(G, ll(...b)));
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - .5;
const move = (p, east, north) => ({ lat: p.lat + north / 111320, lon: p.lon + east / (111320 * Math.cos(p.lat * Math.PI / 180)) });
const fix = (p, o = {}) => ({ ...move(p, rnd() * 10, rnd() * 10), acc: 10, speed: 5, head: p.head, ...o });

// Ride a route at 5 m/s with one fix each `every` seconds. Returns what navigation did.
function ride(r, every = 1, until = r.dist) {
  const n = Nav.create(r, 0), said = [], log = { n, said, reroute: 0, arrived: false };
  for (let t = 1; t * 5 * every <= until + 40; t++) {
    const u = Nav.update(n, fix(Nav.pointAt(r, Math.min(r.dist, t * 5 * every))), t * every * 1000);
    if (u.say) said.push(u.say);
    if (u.reroute) log.reroute++;
    if (u.arrived) { log.arrived = true; break; }
  }
  return log;
}
const turns = r => r.steps.filter(s => s.dir !== 'start' && s.dir !== 'arrive');

// 1. A normal ride with GPS noise: every turn is announced at the turn, no new route, arrival.
for (const k of ['calm', 'balanced', 'fast']) {
  const r = go([0, 0], [8, 7])[k], log = ride(r);
  assert.ok(turns(r).length >= 1, 'route has turns: ' + k);
  assert.strictEqual(log.reroute, 0, 'no new route on a normal ride: ' + k);
  assert.ok(log.arrived, 'arrives: ' + k);
  for (const s of turns(r)) assert.ok(log.said.includes(s.text), `"${s.text}" said at the turn (${k}); said: ${log.said.join(' | ')}`);
}

// 1b. A GPS jump reports 100 m/s: the early announcement still comes first, not the one at the turn.
{
  const r = go([0, 0], [8, 7]).balanced, n = Nav.create(r, 0), s = turns(r)[0];
  const u = Nav.update(n, fix(Nav.pointAt(r, s.d - 100), { speed: 100 }), 1000);
  assert.ok(/^In 100 metres/.test(u.say), 'speed from a GPS jump is ignored: ' + u.say);
}

// 2. Sparse GPS (a fix each 8 s, 40 m apart): each turn still gets an announcement, early or at the turn.
{
  const r = go([0, 0], [8, 7]).balanced, log = ride(r, 8);
  assert.strictEqual(log.reroute, 0, 'sparse fixes: no new route');
  for (const s of turns(r)) assert.ok(log.said.some(x => x.toLowerCase().includes(s.text.toLowerCase())), 'sparse fixes: announced: ' + s.text);
}

// 3. Missed turn: the rider goes straight on. A new route comes within 75 m (well before the next block, 133 m).
{
  const r = go([0, 0], [8, 7]).balanced, s = turns(r)[0], n = Nav.create(r, 0);
  let t = 0, at = null, gone = 0;
  for (let d = 5; d <= s.d; d += 5) Nav.update(n, fix(Nav.pointAt(r, d)), ++t * 1000);
  const before = Nav.pointAt(r, s.d - 1), turnAt = Nav.pointAt(r, s.d);
  for (gone = 5; gone <= 133 && !at; gone += 5) {
    const h = before.head * Math.PI / 180, p = { ...move(turnAt, Math.sin(h) * gone, Math.cos(h) * gone), head: before.head };
    if (Nav.update(n, fix(p), ++t * 1000).reroute) at = p;
  }
  assert.ok(at, 'missed turn: new route');
  console.log(`missed turn: new route after ${gone - 5} m past the turn`);
  assert.ok(gone - 5 <= 75, 'missed turn: new route within 75 m');
  // The new route starts on the street under the rider, in the direction of travel.
  const e = T.snapEdge(G, [at.lat, at.lon], at.head);
  assert.ok(e >= 0, 'snapEdge finds the street under the rider');
  const nr = T.routeMoving(G, e, T.snap(G, ll(8, 7)), [at.lat, at.lon]);
  assert.ok(nr, 'routeMoving finds a route');
  const m = Nav.create(nr.balanced, 0), p0 = Nav.locate(m, at);
  assert.ok(p0.off < 15, 'new route passes under the rider: ' + p0.off.toFixed(1) + ' m');
  assert.ok(Nav.update(m, fix(at), 1000).on, 'on the new route at once');
  assert.ok(Math.abs(p0.d) < 15, 'new route starts at the rider: ' + p0.d.toFixed(1) + ' m');
  assert.ok(['start', 'uturn'].includes(nr.balanced.steps[0].dir), 'first instruction');
  console.log('new route:', nr.balanced.steps.map(s => s.text).join(' > '));
}

// 4. One bad fix 90 m away (GPS jump between buildings): no new route. Two in a row: new route.
{
  const r = go([0, 0], [8, 7]).balanced, n = Nav.create(r, 0);
  for (let t = 1; t <= 20; t++) Nav.update(n, fix(Nav.pointAt(r, t * 5)), t * 1000);
  const far = { ...move(Nav.pointAt(r, 105), 90, 0), head: 0 };
  assert.ok(!Nav.update(n, fix(far, { acc: 10 }), 21000).reroute, 'one jump: no new route');
  assert.ok(!Nav.update(n, fix(Nav.pointAt(r, 110)), 22000).reroute, 'back on the route');
  assert.strictEqual(n.off, 0);
  // Inaccurate fixes (± 120 m) never start a new route
  for (let t = 23; t < 33; t++) assert.ok(!Nav.update(n, fix(far, { acc: 120 }), t * 1000).reroute, 'inaccurate fix: no new route');
  Nav.update(n, fix(far), 40000);
  assert.ok(Nav.update(n, fix(far), 41000).reroute, 'two good fixes far off: new route');
  assert.ok(!Nav.update(n, fix(far), 42000).reroute && !Nav.update(n, fix(far), 45000).reroute, 'not again within 6 s');
  assert.ok(Nav.update(n, fix(far), 47500).reroute, 'again after 6 s while still off');
}

// 5. Wrong way along the route: new route.
{
  const r = go([0, 0], [8, 7]).balanced, n = Nav.create(r, 0);
  let t = 0, re = false;
  for (let d = 5; d <= 250; d += 5) Nav.update(n, fix(Nav.pointAt(r, d)), ++t * 1000);
  for (let d = 245; d > 150 && !re; d -= 5) { const p = Nav.pointAt(r, d); re = Nav.update(n, fix({ ...p, head: (p.head + 180) % 360 }), ++t * 1000).reroute; }
  assert.ok(re, 'wrong way: new route');
}

// 6. routeMoving: half-way along a two-way street, riding east, destination to the west: turn around (no loop round the block).
{
  const mid = fx.at(2.5 * fx.STEP, 4 * fx.STEP);   // Gran Via (two-way) between columns 2 and 3
  const e = T.snapEdge(G, [mid.lat, mid.lon], 90), r = T.routeMoving(G, e, T.snap(G, ll(4, 1)), [mid.lat, mid.lon]);
  assert.strictEqual(r.balanced.steps[0].dir, 'uturn', 'two-way street, destination behind: turn around');
  assert.ok(Math.abs(r.balanced.dist - 1.5 * fx.STEP) < 20, 'turn round, no loop round the block: ' + Math.round(r.balanced.dist) + ' m');
  // On a one-way street the rider cannot turn round: ride on (or walk)
  const ow = fx.at(2.5 * fx.STEP, 1 * fx.STEP), hd = 90;   // row 1 runs east
  const e2 = T.snapEdge(G, [ow.lat, ow.lon], hd), r2 = T.routeMoving(G, e2, T.snap(G, ll(1, 1)), [ow.lat, ow.lon]);
  assert.ok(r2.calm.steps[0].dir !== 'uturn' || /^Turn around and walk your bike/.test(r2.calm.steps[0].text), 'one-way street: turn round on foot only');
  console.log('one-way, destination behind:', r2.calm.steps.map(s => s.text).join(' > '));
}

// ---------- Position between fixes ----------
// Warm up: fixes each second at 5 m/s up to d metres. Returns the nav state and the time of the last fix.
function warm(r, d, o = {}) {
  const n = Nav.create(r, 0);
  let t = 0;
  for (let x = 5; x <= d; x += 5) { t += 1000; Nav.update(n, { ...Nav.pointAt(r, x), acc: 5, speed: 5, ...o, t }, t); }
  return { n, t };
}
const R = go([0, 0], [8, 7]).balanced;

// 7. Between fixes the position moves on at the measured speed, for at most MAX_AHEAD seconds.
{
  const { n, t } = warm(R, 100);
  assert.ok(Math.abs(n.v - 5) < .1, 'speed from the GPS: ' + n.v);
  Nav.advance(n, t + 500);  assert.ok(Math.abs(n.pd - 102.5) < .5, 'half a second later: ' + n.pd);
  Nav.advance(n, t + 1000); assert.ok(Math.abs(n.pd - 105) < .5, 'one second later: ' + n.pd);
  Nav.advance(n, t + 60000); assert.ok(Math.abs(n.pd - (100 + 5 * Nav.MAX_AHEAD)) < .5, 'stops after MAX_AHEAD s with no fix: ' + n.pd);
  const pos = Nav.advance(n, t + 1000).pos;
  assert.ok(pos && Nav.locate(n, pos).off < 1, 'the shown position is on the route');
}

// 8. Speed from progress along the route when the GPS gives none
{
  const { n } = warm(R, 100, { speed: null });
  assert.ok(Math.abs(n.v - 5) < .5, 'speed from progress: ' + n.v.toFixed(2));
}

// 9. The fix came late: the position is moved on by the delay
{
  const { n, t } = warm(R, 95);
  Nav.update(n, { ...Nav.pointAt(R, 100), acc: 5, speed: 5, t: t + 1000 }, t + 2000);   // measured 1 s before it arrived
  assert.ok(Math.abs(n.pd - 105) < .5, 'late fix: moved on by 1 s: ' + n.pd);
}

// 10. A stop at a traffic light: no movement between fixes
{
  const { n, t } = warm(R, 100);
  Nav.update(n, { ...Nav.pointAt(R, 101), acc: 5, speed: 0, t: t + 1000 }, t + 1000);
  Nav.advance(n, t + 3000);
  assert.ok(Math.abs(n.pd - 101) < .5, 'stopped: the position does not move on: ' + n.pd);
}

// 11. Around a corner: the position follows the route, not a straight line
{
  const s = turns(R)[0], { n, t } = warm(R, Math.floor((s.d - 5) / 5) * 5);
  const pos = Nav.advance(n, t + 3000).pos;
  assert.ok(n.pd > s.d, 'past the corner');
  assert.ok(Nav.locate(n, pos).off < 1, 'still on the route after the corner');
}

// 12. Off the route: no prediction, the app shows the fix
{
  const { n, t } = warm(R, 100), far = move(Nav.pointAt(R, 100), 90, 0);
  Nav.update(n, { ...far, acc: 5, speed: 5, t: t + 1000 }, t + 1000);
  assert.strictEqual(Nav.advance(n, t + 1500).pos, null, 'off the route: no position on the route');
}

// 13. The shown position: smooth, never back for a small correction, at once for a large one
{
  const { n, t } = warm(R, 100);
  Nav.advance(n, t + 800);
  const shown = n.show;
  Nav.update(n, { ...Nav.pointAt(R, 101), acc: 5, speed: 5, t: t + 1000 }, t + 1000);   // fix 3 m behind the prediction
  assert.ok(n.show >= shown, `small correction back: the dot waits (${shown.toFixed(1)} -> ${n.show.toFixed(1)})`);
  let prev = n.show, back = 0;
  for (let ms = 1050; ms <= 2000; ms += 50) { Nav.advance(n, t + ms); back = Math.max(back, prev - n.show); prev = n.show; }
  assert.strictEqual(back, 0, 'the dot never moves back between fixes');
  Nav.update(n, { ...Nav.pointAt(R, 200), acc: 5, speed: 5, t: t + 2000 }, t + 2000);   // GPS was far behind: 90 m jump
  assert.ok(Math.abs(n.show - 200) < 1, 'large correction: at once');
  // A 4 m step forward at a fix is eased in over a few frames, not a jump
  const a = n.show;
  Nav.update(n, { ...Nav.pointAt(R, 209), acc: 5, speed: 5, t: t + 3000 }, t + 3000);
  assert.ok(n.show - a < 9, 'forward step eased in: ' + (n.show - a).toFixed(1) + ' m');
}

// 14. The position does not run past the destination
{
  const { n, t } = warm(R, Math.floor((R.dist - 30) / 5) * 5);
  Nav.advance(n, t + 4000);
  assert.ok(n.pd <= R.dist, 'not past the end');
}

// 15. Announcements on time with slow GPS: fixes each 4 s (20 m), 10 frames a second.
// The announcement at the turn comes 25 to 35 m before it (6 s at 5 m/s). Without the frames, it could come 10 m before.
for (const every of [1, 4, 8]) {
  const n = Nav.create(R, 0), at = {};
  for (let ms = 100; ms <= (R.dist / 5) * 1000; ms += 100) {
    const now = ms, d = ms / 200;   // true position: 5 m/s
    const u = ms % (every * 1000) === 0 ? Nav.update(n, fix(Nav.pointAt(R, d), { t: now }), now) : Nav.advance(n, now);
    if (u.urgent) at[u.say] = d;
    if (u.arrived) break;
  }
  for (const s of turns(R)) {
    assert.ok(s.text in at, `fix each ${every} s: "${s.text}" said at the turn`);
    const left = s.d - at[s.text];
    assert.ok(left >= 18 && left <= 40, `fix each ${every} s: said ${left.toFixed(0)} m before "${s.text}"`);
  }
}
console.log('nav: all tests passed');
