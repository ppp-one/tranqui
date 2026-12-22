/* Tranqui navigation: follows the rider along a route. No screen code: app.js gives it each GPS fix,
   and it answers with the next turn, what to say, and when to find a new route. Runs in the browser and in Node (tests). */
(function (root) {
'use strict';
const M = 111320, RAD = Math.PI / 180;
const OFF_MIN = 25;        // metres from the route that always count as "on the route"
const BAD_FIX = 60;        // fixes less accurate than this (metres) never start a new route
const REROUTE_GAP = 6000;  // milliseconds between two new routes at the least

const angle = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
const spoken = d => d >= 950 ? (d / 1000).toFixed(1) + ' kilometres' : Math.round(d / (d < 300 ? 10 : 50)) * (d < 300 ? 10 : 50) + ' metres';
const lower = s => s.charAt(0).toLowerCase() + s.slice(1);

const MAX_AHEAD = 4;        // seconds: predict the position at most this long after the last fix
const HOLD = 10;           // metres: a new fix this much behind the shown position does not move the dot back
const GAIN = .6;           // how much a new fix corrects the prediction (1 = take the fix as it is). Smooths GPS noise.

function create(r, now = Date.now()) {
  const kx = Math.cos(r.coords[0][0] * RAD) * M;
  return { r, kx, xy: r.coords.map(c => [c[1] * kx, c[0] * M]), seg: 0, d: 0, top: 0, off: 0, offT: 0, wrong: 0, said: {}, rr: now, v: 0,
    fixD: 0, rawD: 0, fixT: now, pd: 0, show: 0, showT: 0, left: r.dist, tl: r.time, step: r.steps[1] || r.steps[0], next: r.dist };
}
// When the fix was measured. Browsers give it late, often by a second or more. A timestamp that makes no sense counts as now.
const fixTime = (fix, now) => typeof fix.t === 'number' && fix.t <= now + 1000 && fix.t >= now - 5000 ? Math.min(fix.t, now) : now;
// Time left from d metres along the route
function timeLeft(r, d) {
  const c = r.cumD;
  let lo = 0, hi = c.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (c[m] <= d) lo = m; else hi = m; }
  const f = c[hi] > c[lo] ? Math.min(1, Math.max(0, (d - c[lo]) / (c[hi] - c[lo]))) : 0;
  return Math.max(0, r.time - (r.cumT[lo] + f * (r.cumT[hi] - r.cumT[lo])));
}

// Nearest point on the route: segment index, fraction along it, metres along the route, metres off the route.
// Looks near the last known segment first, so a route that comes back past itself does not jump ahead.
function locate(n, me) {
  const px = me.lon * n.kx, py = me.lat * M, xy = n.xy, cumD = n.r.cumD;
  let best = null;
  const scan = (a, b) => {
    for (let i = Math.max(0, a); i < Math.min(xy.length - 1, b); i++) {
      const [ax, ay] = xy[i], dx = xy[i + 1][0] - ax, dy = xy[i + 1][1] - ay, L = dx * dx + dy * dy;
      const f = L ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / L)) : 0, off = Math.hypot(px - ax - f * dx, py - ay - f * dy);
      if (!best || off < best.off) best = { seg: i, f, off, d: cumD[i] + f * Math.sqrt(L) };
    }
  };
  scan(n.seg - 10, n.seg + 40);
  if (!best || best.off > 50) scan(0, xy.length);
  if (!best) best = { seg: 0, f: 0, off: 0, d: 0 };   // a route with one point
  return best;
}
const bearing = (n, i) => { const a = n.xy[i], b = n.xy[Math.min(i + 1, n.xy.length - 1)]; return Math.atan2(b[0] - a[0], b[1] - a[1]) / RAD; };

// Point at d metres along the route, with the direction of travel there.
function pointAt(r, d) {
  const c = r.coords, cd = r.cumD;
  let i = 0;
  while (i < c.length - 2 && cd[i + 1] < d) i++;
  const j = Math.min(i + 1, c.length - 1), L = cd[j] - cd[i], f = L ? Math.min(1, Math.max(0, (d - cd[i]) / L)) : 0;
  const kx = Math.cos(c[i][0] * RAD);
  return { lat: c[i][0] + f * (c[j][0] - c[i][0]), lon: c[i][1] + f * (c[j][1] - c[i][1]),
    head: (Math.atan2((c[j][1] - c[i][1]) * kx, c[j][0] - c[i][0]) / RAD + 360) % 360 };
}

// One GPS fix: { lat, lon, acc (m), speed (m/s or null), head (degrees or null), t (time of the fix, ms) }.
// Returns { on, say, urgent, buzz, reroute, arrived, pos }. The state n (next turn, distance and time left) is updated.
function update(n, fix, now = Date.now()) {
  const r = n.r, p = locate(n, fix), t = fixTime(fix, now), out = { on: true, say: '', urgent: false, buzz: 0, reroute: false, arrived: false, pos: null };
  const good = !(fix.acc > BAD_FIX), tol = OFF_MIN + Math.min(fix.acc || 0, 50) / 2;   // 25 to 50 m

  if (p.off <= tol) {
    // Speed: from the GPS, else from the progress along the route since the last fix. Faster than 20 m/s: a GPS jump.
    const was = n.off === 0, dt = (t - n.fixT) / 1000;
    let v = typeof fix.speed === 'number' && fix.speed >= 0 ? fix.speed : null;
    if (v == null && was && dt >= .5) v = Math.max(0, (p.d - n.rawD) / dt);
    // Position along the route: the prediction for the time of this fix, corrected by the fix.
    // A large difference (over 15 m), a stop, or the first fix on the route: take the fix as it is.
    const pred = n.fixD + n.v * Math.min(MAX_AHEAD, Math.max(0, dt));
    if (v != null && v < 20) n.v = v < 1 ? 0 : n.v ? .6 * n.v + .4 * v : v;   // a stop counts at once
    n.fixD = was && n.v > 0 && Math.abs(p.d - pred) < 15 ? pred + GAIN * (p.d - pred) : p.d;
    n.off = 0; n.seg = p.seg; n.d = n.rawD = p.d; n.top = Math.max(n.top, p.d); n.fixT = t;
    // Riding back along the route: wrong way
    n.wrong = good && fix.head != null && fix.speed > 1.5 && angle(fix.head, bearing(n, p.seg)) > 120 ? n.wrong + 1 : 0;
  } else if (good) { if (!n.off++) n.offT = now; }
  out.on = n.off === 0;

  // New route: off the route for two good fixes in a row (3 s, or at once when far off), or riding the wrong way.
  const lost = n.off >= 2 && (now - n.offT >= 3000 || p.off > 2 * tol), wrong = n.wrong >= 3 && n.d < n.top - 30;
  if ((lost || wrong) && now - n.rr >= REROUTE_GAP) { n.rr = now; out.reroute = true; }
  if (r.dist - p.d < 25 && p.off < 60) { out.arrived = true; return out; }
  return advance(n, now, out);
}

// Between fixes: move the rider on along the route at the last speed, for at most MAX_AHEAD seconds after the fix.
// Call it often (each screen frame). It gives the position to show and makes the turn announcements on time.
// pd: best estimate of the metres along the route, used for announcements. show: the shown position. It moves smoothly,
// and a small correction backwards slows it down instead of moving it back.
function advance(n, now = Date.now(), out = { on: true, say: '', urgent: false, buzz: 0, reroute: false, arrived: false, pos: null }) {
  const r = n.r, on = n.off === 0;
  const ahead = on && n.v > 0 ? Math.min(MAX_AHEAD, Math.max(0, (now - n.fixT) / 1000)) * n.v : 0;
  const pd = n.pd = Math.min(r.dist, (on ? n.fixD : n.d) + ahead);
  // The dot moves at the rider's speed, and closes the gap to the estimate over about 1 s: ahead of it, it slows down;
  // behind it, it goes a little faster. It goes back only when it is more than HOLD metres ahead, and jumps when 30 m off.
  const dt = n.showT ? Math.max(0, (now - n.showT) / 1000) : 1, run = (on ? n.v : 0) * Math.min(dt, 1);
  const next = n.show + run + (pd - n.show - run) * Math.min(1, dt);
  n.show = Math.abs(pd - n.show) > 30 ? pd : pd - n.show > -HOLD ? Math.max(n.show, next) : next;
  n.showT = now;

  n.left = Math.max(0, r.dist - pd); n.tl = timeLeft(r, pd);
  const s = n.step = r.steps.find(s => s.i > 0 && s.d > pd) || r.steps.at(-1);
  n.next = Math.max(0, s.d - Math.max(pd, n.show));
  out.on = on;
  if (!on) return out;
  out.pos = pointAt(r, n.show);

  // Two announcements per turn: early (about 25 s ahead) and at the turn (about 6 s ahead). Both scale with speed.
  const d = s.d - pd, v = Math.min(12, Math.max(n.v, 3.5));   // m/s; plan for a bike speed even when the GPS gives none
  const near = Math.max(25, v * 6), far = Math.max(120, v * 25);
  if (s.dir !== 'arrive' && d <= near && !n.said[s.i + 'b']) {
    n.said[s.i + 'a'] = n.said[s.i + 'b'] = 1;
    Object.assign(out, { say: s.text, urgent: true, buzz: 2 });
  } else if (d <= far && d > near + 30 && !n.said[s.i + 'a']) {
    n.said[s.i + 'a'] = 1;
    Object.assign(out, { say: `In ${spoken(d)}, ${lower(s.text)}`, buzz: 1 });
  }
  return out;
}

const api = { create, update, advance, locate, pointAt, spoken, MAX_AHEAD, HOLD };
root.TranquiNav = api;
if (typeof module === 'object') module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
