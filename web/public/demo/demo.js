// Personal MCPizza, the 37 second explainer, drawn as 1990s word-processor clip art.
//
// Every frame is a pure function of one clock, `t` in seconds, so any moment can be
// rendered on demand: `?t=12.5` freezes that frame and `window.seek(12.5)` jumps to it.
// Without `?t` the page plays once, holds on the closing logo, and replays on click.

const W = 1280;
const H = 720;
const END = 37;
const TRANSITION = 0.7;

// ---------------------------------------------------------------------------
// The mark: the same geometry as web/PizzaMark.tsx.

const CENTER = 50;
const CRUST = 45;
const INNER = 8;
const OUTER = 37;
const CUT = 5;
const SLICES = 8;

const point = (radius, degrees) => {
  const radians = (degrees * Math.PI) / 180;
  return `${(CENTER + radius * Math.cos(radians)).toFixed(2)} ${(CENTER + radius * Math.sin(radians)).toFixed(2)}`;
};

const inset = (radius) => (Math.asin(CUT / 2 / radius) * 180) / Math.PI;

function slicePath(index, count) {
  const start = -90 + (360 / count) * index;
  const end = start + 360 / count;
  const a = inset(INNER);
  const b = inset(OUTER);
  return [
    `M${point(INNER, start + a)}`,
    `L${point(OUTER, start + b)}`,
    `A${OUTER} ${OUTER} 0 0 1 ${point(OUTER, end - b)}`,
    `L${point(INNER, end - a)}`,
    `A${INNER} ${INNER} 0 0 0 ${point(INNER, start + a)}Z`,
  ].join('');
}

function toppings(index, count) {
  const middle = -90 + (360 / count) * (index + 0.5);
  const spread = 360 / count / 5;
  return [
    { radius: 28, degrees: middle - spread, r: 3.3 },
    { radius: 18, degrees: middle + spread, r: 2.5 },
  ].map(({ radius, degrees, r }) => {
    const [cx, cy] = point(radius, degrees).split(' ').map(Number);
    return { cx, cy, r };
  });
}

// The period palette, plus the mark's own cheese and crust.
const C = {
  ink: '#000000',
  paper: '#ffffff',
  teal: '#008080',
  purple: '#800080',
  magenta: '#ff00ff',
  yellow: '#ffff00',
  red: '#ff0000',
  blue: '#0000ff',
  green: '#00a651',
  grey: '#c0c0c0',
  shadow: '#a8a8a8',
  beige: '#f0e2b6',
  beigeDark: '#cdb680',
  cardboard: '#e9b35f',
  cardboardDark: '#c98a36',
  cheese: '#ffcc33',
  pepperoni: '#ee2a1b',
  crust: '#c98a3e',
  unlit: '#b4b4b4',
};

// ---------------------------------------------------------------------------
// Easing and tiny animation vocabulary.

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const prog = (t, at, dur) => (dur <= 0 ? (t >= at ? 1 : 0) : clamp((t - at) / dur));
const easeOut = (p) => 1 - (1 - p) ** 3;
const easeInOut = (p) => (p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2);
const easeBack = (p) => {
  const c1 = 1.9;
  const c3 = c1 + 1;
  return 1 + c3 * (p - 1) ** 3 + c1 * (p - 1) ** 2;
};
const easeBounce = (p) => {
  const n = 7.5625;
  const d = 2.75;
  if (p < 1 / d) return n * p * p;
  if (p < 2 / d) return n * (p -= 1.5 / d) * p + 0.75;
  if (p < 2.5 / d) return n * (p -= 2.25 / d) * p + 0.9375;
  return n * (p -= 2.625 / d) * p + 0.984375;
};

/** How an element enters: PowerPoint 97 style, fully opaque the moment it starts moving. */
function enter(kind, p) {
  if (p <= 0) return { o: 0 };
  switch (kind) {
    case 'top':
      return { ty: -(1 - easeBack(p)) * 420 };
    case 'bottom':
      return { ty: (1 - easeBack(p)) * 420 };
    case 'left':
      return { tx: -(1 - easeOut(p)) * 1100 };
    case 'right':
      return { tx: (1 - easeOut(p)) * 1100 };
    case 'drop':
      return { ty: -(1 - easeBounce(p)) * 520 };
    case 'spin':
      return { s: easeBack(p), r: (1 - easeOut(p)) * -300 };
    case 'fade':
      return { o: p };
    default:
      return { s: easeBack(p) };
  }
}

function leave(kind, q) {
  if (q <= 0) return {};
  if (q >= 1) return { o: 0 };
  switch (kind) {
    case 'up':
      return { ty: -easeInOut(q) * 420 };
    case 'shrink':
      return { s: 1 - easeInOut(q) };
    default:
      return { o: 1 - q };
  }
}

/**
 * State of an element shown in one or more windows. Each window is
 * `{ at, dur, from, until, out, outDur }`; the element is hidden outside all of them.
 */
function windows(t, list) {
  for (const w of [list].flat()) {
    const { at, dur = 0.55, from = 'pop', until = Infinity, out = 'shrink', outDur = 0.3 } = w;
    if (t < at || t > until + outDur) continue;
    const a = enter(from, prog(t, at, dur));
    const b = leave(out, prog(t, until, outDur));
    return {
      o: (a.o ?? 1) * (b.o ?? 1),
      tx: (a.tx ?? 0) + (b.tx ?? 0),
      ty: (a.ty ?? 0) + (b.ty ?? 0),
      s: (a.s ?? 1) * (b.s ?? 1),
      r: a.r ?? 0,
    };
  }
  return { o: 0 };
}

// ---------------------------------------------------------------------------
// Hand-inked drawing kit. Everything wobbles a little, deterministically.

let seed = 1997;
function rand() {
  seed = (seed + 0x6d2b79f5) | 0;
  let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
}
const jit = (a) => (rand() * 2 - 1) * a;
const n2 = (v) => Math.round(v * 100) / 100;

/** Closed (or open) Catmull-Rom spline through [x, y, roundness] points. Roundness 0 is a sharp corner. */
function spline(points, closed = true) {
  const n = points.length;
  const get = (i) => (closed ? points[(i + n) % n] : points[clamp(i, 0, n - 1)]);
  let d = `M${n2(points[0][0])} ${n2(points[0][1])}`;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const p0 = get(i - 1);
    const p1 = get(i);
    const p2 = get(i + 1);
    const p3 = get(i + 2);
    const k1 = (p1[2] ?? 1) / 6;
    const k2 = (p2[2] ?? 1) / 6;
    d += `C${n2(p1[0] + (p2[0] - p0[0]) * k1)} ${n2(p1[1] + (p2[1] - p0[1]) * k1)} ${n2(p2[0] - (p3[0] - p1[0]) * k2)} ${n2(p2[1] - (p3[1] - p1[1]) * k2)} ${n2(p2[0])} ${n2(p2[1])}`;
  }
  return closed ? `${d}Z` : d;
}

/** A wonky polygon: corners slightly rounded, edges with a little hand wobble. */
function poly(corners, { j = 1.6, sub = 1, round = 0.35 } = {}) {
  const pts = [];
  corners.forEach((c, i) => {
    const next = corners[(i + 1) % corners.length];
    pts.push([c[0] + jit(j * 0.5), c[1] + jit(j * 0.5), c[2] ?? round]);
    for (let s = 1; s <= sub; s++) {
      const f = s / (sub + 1);
      pts.push([c[0] + (next[0] - c[0]) * f + jit(j), c[1] + (next[1] - c[1]) * f + jit(j), 1]);
    }
  });
  return spline(pts);
}

/** A wobbly ellipse. */
function oval(cx, cy, rx, ry, { j = 1.2, n = 12, rot = 0 } = {}) {
  const pts = [];
  const cr = Math.cos((rot * Math.PI) / 180);
  const sr = Math.sin((rot * Math.PI) / 180);
  for (let i = 0; i < n; i++) {
    const a = (Math.PI * 2 * i) / n;
    const x = (rx + jit(j)) * Math.cos(a);
    const y = (ry + jit(j)) * Math.sin(a);
    pts.push([cx + x * cr - y * sr, cy + x * sr + y * cr, 1]);
  }
  return spline(pts);
}

/** Sample a cubic Bezier into points. */
function bez(p0, p1, p2, p3, n = 10) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    out.push([
      u ** 3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t ** 3 * p3[0],
      u ** 3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t ** 3 * p3[1],
    ]);
  }
  return out;
}

/** A brush stroke along points, as a filled shape whose width follows `widths` (start .. end). */
function brushD(pts, widths = [3], cap = 0.25) {
  const n = pts.length;
  const wAt = (i) => {
    if (widths.length === 1) return widths[0];
    const f = (i / (n - 1)) * (widths.length - 1);
    const a = Math.floor(f);
    const b = Math.min(widths.length - 1, a + 1);
    return widths[a] + (widths[b] - widths[a]) * (f - a);
  };
  const left = [];
  const right = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(n - 1, i + 1)];
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    const w = wAt(i) / 2;
    left.push([p[0] - dy * w, p[1] + dx * w, 1]);
    right.push([p[0] + dy * w, p[1] - dx * w, 1]);
  }
  left[0][2] = cap;
  left[n - 1][2] = cap;
  right[0][2] = cap;
  right[n - 1][2] = cap;
  return spline([...left, ...right.reverse()]);
}

const brush = (pts, widths, fill = C.ink, cap) => `<path d="${brushD(pts, widths, cap)}" fill="${fill}"/>`;
const line = (a, b, widths, fill) => brush(bez(a, [a[0] + (b[0] - a[0]) / 3 + jit(2), a[1] + (b[1] - a[1]) / 3 + jit(2)], [a[0] + ((b[0] - a[0]) * 2) / 3 + jit(2), a[1] + ((b[1] - a[1]) * 2) / 3 + jit(2)], b, 6), widths, fill);

const masks = [];
let maskCount = 0;

/**
 * Ink a shape the clip-art way: a loose colour blob dropped behind black line art.
 * The contour is thin on the top-left and fat on the bottom-right; the colour sits off
 * register, overshooting the line on one side and leaving a white gap on the other.
 * `u` is pixels per unit, so line weights stay in screen pixels whatever the scale.
 */
function ink(d, fill, { u = 1, w = 1.3, off = [2.6, 3.4], mis, rule = 'nonzero', paper = C.paper } = {}) {
  const id = `ink${maskCount++}`;
  const m = (mis ?? [-(3.5 + rand() * 3.5), -(2.5 + rand() * 3)]).map((v) => n2(v / u));
  const o = off.map((v) => n2(v / u));
  const sw = n2((w * 2) / u);
  masks.push(
    `<mask id="${id}" maskUnits="userSpaceOnUse" x="-4000" y="-4000" width="8000" height="8000"><rect x="-4000" y="-4000" width="8000" height="8000" fill="#fff"/><path d="${d}" fill="#000" fill-rule="${rule}"/></mask>`,
  );
  return `<path d="${d}" fill="${paper}" fill-rule="${rule}"/>${fill && fill !== paper ? `<path d="${d}" fill="${fill}" fill-rule="${rule}" transform="translate(${m[0]} ${m[1]})"/>` : ''}<g mask="url(#${id})" fill="${C.ink}" stroke="${C.ink}" stroke-width="${sw}" stroke-linejoin="round" fill-rule="${rule}"><path d="${d}"/><path d="${d}" transform="translate(${o[0]} ${o[1]})"/></g>`;
}

/** A flat colour patch with no line, for shading a side face. */
const patch = (d, fill) => `<path d="${d}" fill="${fill}"/>`;

/** A flat grey ground shadow. */
const ground = (cx, cy, rx, ry = rx * 0.16) => `<path d="${oval(cx, cy, rx, ry, { j: 1.5 })}" fill="${C.shadow}"/>`;

/** Short radiating action ticks around a centre. */
function ticks(r, len, { n = 8, from = 0, to = 360, w = 6, j = 0.15 } = {}) {
  let out = '';
  for (let i = 0; i < n; i++) {
    const a = ((from + ((to - from) * (i + 0.5)) / n + jit(6)) * Math.PI) / 180;
    const r0 = r + jit(r * j);
    const l = len * (0.8 + rand() * 0.4);
    out += brush([[Math.cos(a) * r0, Math.sin(a) * r0], [Math.cos(a) * (r0 + l), Math.sin(a) * (r0 + l)]], [w, w * 0.45]);
  }
  return out;
}

/** Horizontal speed lines trailing to the left of the origin. */
const speedLines = (len = 70, gap = 16, n = 3) =>
  Array.from({ length: n }, (_, i) => {
    const y = (i - (n - 1) / 2) * gap + jit(2);
    const x0 = -len * (0.7 + rand() * 0.4);
    return brush([[x0, y], [x0 / 2, y + jit(1.5)], [0, y]], [1.5, 5, 6]);
  }).join('');

/** A jagged starburst path. */
function burstD(r, inner, points, j = 0.08) {
  const pts = [];
  for (let i = 0; i < points * 2; i++) {
    const radius = (i % 2 ? inner : r) * (1 + jit(j));
    const a = (Math.PI * i) / points - Math.PI / 2 + jit(0.05);
    pts.push([radius * Math.cos(a), radius * Math.sin(a), 0.12]);
  }
  return spline(pts);
}

// Memphis-style filler shapes: flat colour, no line.
const memphis = {
  squiggle: (c) => brush(Array.from({ length: 25 }, (_, i) => [i * 4 - 48, Math.sin(i * 0.75) * 9]), [5, 7, 5], c),
  zigzag: (c) => brush([[-40, 8], [-24, -10], [-8, 8], [8, -10], [24, 8], [40, -10]], [7], c, 0),
  triangle: (c) => `<path d="${poly([[0, -24], [24, 18], [-24, 16]], { j: 1, sub: 0, round: 0.1 })}" fill="${c}"/>`,
  dots: (c, c2 = c) =>
    [[-20, -8], [4, -18], [22, 4], [-6, 14], [14, 22]].map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="${4 + (i % 2) * 2}" fill="${i % 2 ? c2 : c}"/>`).join(''),
  spiral: (c) =>
    brush(Array.from({ length: 40 }, (_, i) => {
      const a = i * 0.42;
      const r = 2 + i * 0.75;
      return [Math.cos(a) * r, Math.sin(a) * r];
    }), [3, 6], c),
  ring: (c) => `<path d="${oval(0, 0, 18, 18)}" fill="none" stroke="${c}" stroke-width="7"/>`,
};
const scatter = (items) => items.map(([kind, x, y, c, rot = 0, c2]) => `<g transform="translate(${x} ${y}) rotate(${rot})">${memphis[kind](c, c2)}</g>`).join('');

// ---------------------------------------------------------------------------
// Nodes. A node is a group whose transform the clock owns:
//   <g id>          opacity, display
//     <g class=in>  translate(x y) rotate scale, so it scales about its own origin

const nodes = new Map();

function node(id, x, y, inner) {
  nodes.set(id, { x, y });
  return `<g id="${id}"><g class="in" transform="translate(${x} ${y})">${inner}</g></g>`;
}

// ---------------------------------------------------------------------------
// The pizza, inked. Same slice paths as the product mark.

function circleD(cx, cy, r) {
  return `M${n2(cx - r)} ${cy}A${r} ${r} 0 1 0 ${n2(cx + r)} ${cy}A${r} ${r} 0 1 0 ${n2(cx - r)} ${cy}Z`;
}

function pizza(id, size) {
  const u = size / 100;
  const weight = size > 250 ? 1.8 : size > 160 ? 1.5 : 1.25;
  const off = size > 250 ? [3, 3.8] : [2.2, 2.8];
  const ring = `${oval(50, 50, CRUST + 2.9, CRUST + 2.9, { j: 0.35, n: 16 })}${oval(50, 50, CRUST - 2.7, CRUST - 2.7, { j: 0.3, n: 16 })}`;
  let out = `<g transform="translate(-50 -50)">`;
  out += `<circle cx="50" cy="50" r="${CRUST - 2}" fill="${C.paper}"/>`;
  out += ink(ring, C.crust, { u, w: weight, off, rule: 'evenodd' });
  for (let i = 0; i < SLICES; i++) out += ink(slicePath(i, SLICES), C.unlit, { u, w: weight * 0.85, off: off.map((v) => v * 0.7) });
  out += `</g>`;
  for (let i = 0; i < SLICES; i++) {
    let lit = `<g transform="translate(-50 -50)">`;
    lit += ink(slicePath(i, SLICES), C.cheese, { u, w: weight * 0.85, off: off.map((v) => v * 0.7), mis: size > 250 ? [-6, -4.5] : [-3.6, -2.8] });
    for (const dot of toppings(i, SLICES)) {
      lit += ink(circleD(dot.cx, dot.cy, dot.r), C.pepperoni, { u, w: weight * 0.6, off: [1.2, 1.5], mis: [-1.2, -1] });
      const r = dot.r;
      lit += brush(bez([dot.cx - r * 0.62, dot.cy - r * 0.05], [dot.cx - r * 0.6, dot.cy - r * 0.4], [dot.cx - r * 0.4, dot.cy - r * 0.6], [dot.cx - r * 0.05, dot.cy - r * 0.62], 6), [r * 0.12, r * 0.3, r * 0.1], C.paper);
    }
    lit += `</g>`;
    out += node(`${id}-l${i}`, 0, 0, lit);
  }
  return out;
}

const pizzaNode = (id, x, y, size) => node(id, x, y, `<g transform="scale(${size / 100})">${pizza(id, size)}</g>`);

// ---------------------------------------------------------------------------
// WordArt presets.

const WORDART = {
  // Yellow-to-red wave with a brown 3D extrusion.
  wave: { family: "'Arial Black', Impact, sans-serif", size: 60, fill: 'wa-sunset', stroke: C.ink, extrude: ['#6b2a00', 9], path: (w) => `M${-w / 2} 6 C${-w / 3} -34 ${-w / 6} -34 0 0 S${w / 3} 34 ${w / 2} -6` },
  // Blue-to-white, thin navy line, hard grey drop shadow.
  // Green-to-yellow Impact on a sagging arch with a hard black extrusion.
  chunky: { family: "Impact, 'Arial Black', sans-serif", size: 86, fill: 'wa-lime', stroke: C.ink, extrude: ['#002a10', 9], spacing: 4, path: (w) => `M${-w / 2} -14 Q0 34 ${w / 2} -14` },
  // Magenta-to-yellow, slanting uphill, hard shadow.
  slant: { family: "Impact, 'Arial Black', sans-serif", size: 74, fill: 'wa-magenta', stroke: C.ink, shadow: ['#808080', 6], path: (w) => `M${-w / 2} 22 L${w / 2} -18`, spacing: 3 },
  // Yellow-to-red arch with a purple extrusion.
  fire: { family: "'Arial Black', Impact, sans-serif", size: 64, fill: 'wa-fire', stroke: C.ink, extrude: [C.purple, 10], path: (w) => `M${-w / 2} 10 Q0 -60 ${w / 2} 10` },
  // Cyan-to-blue arch with a navy extrusion.
  blueExtrude: { family: "'Arial Black', Impact, sans-serif", size: 60, fill: 'wa-cyan', stroke: C.ink, extrude: ['#000060', 8], path: (w) => `M${-w / 2} 4 Q0 -36 ${w / 2} 4` },
  // The title: a rainbow arch.
  rainbow: { family: "'Arial Black', Impact, sans-serif", size: 86, fill: 'wa-rainbow', stroke: C.ink, extrude: ['#200040', 8], path: (w) => `M${-w / 2} 0 Q0 -68 ${w / 2} 0` },
};

function wordart(id, x, y, parts, presetName, { width = 1000, size } = {}) {
  const p = WORDART[presetName];
  const fs = size ?? p.size;
  const sw = p.strokeWidth ?? Math.max(3, fs / 15);
  const text = (fill, stroke, dx = 0, dy = 0, withParts = true) => {
    const spans = parts
      .map(({ text, fill: f, scale = 1 }) => {
        const size = scale === 1 ? '' : ` font-size="${fs * scale}"`;
        return `<tspan${withParts && f ? ` fill="url(#${f})"` : ''}${size}>${text}</tspan>`;
      })
      .join('');
    return `<text transform="translate(${dx} ${dy})" font-family="${p.family}" font-size="${fs}" font-weight="${p.weight ?? 900}" font-style="${p.style ?? 'normal'}" letter-spacing="${p.spacing ?? 1}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" paint-order="stroke"><textPath href="#${id}-path" startOffset="50%" text-anchor="middle">${spans}</textPath></text>`;
  };
  let inner = `<path id="${id}-path" d="${p.path(width)}" fill="none"/>`;
  if (p.shadow) inner += text(p.shadow[0], 'none', p.shadow[1], p.shadow[1], false);
  if (p.extrude) for (let i = p.extrude[1]; i >= 1; i--) inner += text(p.extrude[0], p.extrude[0], i * 0.9, i * 1.1, false);
  inner += text(`url(#${p.fill})`, p.stroke);
  return node(id, x, y, inner);
}

const caption = (id, text, preset) => wordart(id, 640, 118, [{ text }], preset);

// ---------------------------------------------------------------------------
// Screen-bean people: solid black, faceless, head floating just off the body,
// noodle limbs and mitten hands. One coloured prop says who they are.

const ARMS = {
  // Leaning in, pointing right; other hand on the hip.
  point: [
    [[24, -40], [54, -50], [80, -62], [104, -70]],
    [[-30, -42], [-92, -52], [-100, 14], [-42, 18]],
  ],
  // Scratching the head; other hand on the hip.
  scratch: [
    [[26, -40], [72, -56], [70, -112], [36, -130]],
    [[-30, -42], [-92, -52], [-100, 14], [-42, 18]],
  ],
  // Both arms flung up.
  cheer: [
    [[26, -44], [52, -66], [64, -96], [76, -128]],
    [[-26, -44], [-52, -66], [-64, -96], [-76, -128]],
  ],
  // Pointing up at something overhead; other hand on the hip.
  up: [
    [[26, -44], [46, -70], [56, -102], [60, -138]],
    [[-30, -42], [-92, -52], [-100, 14], [-42, 18]],
  ],
};
const LEGS = {
  stand: [
    [[-14, 44], [-16, 76], [-22, 96], [-26, 116]],
    [[14, 44], [18, 76], [22, 96], [26, 116]],
  ],
  stride: [
    [[-14, 44], [-24, 72], [-38, 92], [-50, 114]],
    [[14, 44], [18, 76], [22, 96], [26, 116]],
  ],
};

const SKIN = '#ffc89a';

/**
 * A little bean person: flat-coloured body with the same inked contour as everything else,
 * a round skin-tone head floating just above, and limbs in the body colour.
 * The first arm in a pose is drawn in front of the body; the second goes behind it,
 * so a hand on the hip shows as an elbow poking out.
 */
function bean(pose = 'point', { legs = 'stand', prop = '', hat = '', lean = 0, color = C.blue, marks = true } = {}) {
  const limb = (pts, widths) => ink(brushD(bez(...pts, 12), widths, 0.5), color, { w: 1.4, off: [2.2, 2.8] });
  const mitten = (arm) => {
    const [hx, hy] = arm[3];
    const [px, py] = arm[2];
    const a = (Math.atan2(hy - py, hx - px) * 180) / Math.PI;
    const tx = hx + Math.cos(((a - 75) * Math.PI) / 180) * 10;
    const ty = hy + Math.sin(((a - 75) * Math.PI) / 180) * 10;
    return ink(oval(tx, ty, 6, 5, { j: 0.3, rot: a }), SKIN, { w: 1.1, off: [1.4, 1.8] }) + ink(oval(hx, hy, 13, 11, { j: 0.6, rot: a }), SKIN, { w: 1.2, off: [1.8, 2.2] });
  };
  const [front, back] = ARMS[pose];
  const bothFront = pose === 'cheer';
  let out = `<g transform="rotate(${lean})">`;
  for (const leg of LEGS[legs]) {
    out += limb(leg, [24, 21, 20]);
    const [fx, fy] = leg[3];
    out += ink(oval(fx + Math.sign(fx) * 10, fy + 6, 19, 9, { j: 0.8 }), C.ink, { w: 1.2, paper: C.ink });
  }
  if (!bothFront) out += limb(back, [21, 19, 18]) + mitten(back);
  out += ink(
    spline([[-24, -60], [20, -66], [42, -30], [42, 18], [28, 56], [-22, 60], [-42, 24], [-44, -26]].map(([x, y]) => [x + jit(1.5), y + jit(1.5), 1])),
    color,
    { w: 1.6, off: [3, 3.8] },
  );
  out += brush(bez([-32, -26], [-38, 0], [-36, 22], [-26, 40], 8), [2, 6, 2], C.paper);
  out += prop;
  for (const arm of bothFront ? [front, back] : [front]) out += limb(arm, [21, 19, 18]) + mitten(arm);
  out += ink(oval(4, -98, 27, 26, { j: 0.8 }), SKIN, { w: 1.5, off: [2.6, 3.2] });
  out += hat;
  if (pose === 'scratch') out += `<g transform="translate(-36 -134)">${ticks(10, 14, { n: 3, from: 200, to: 290, w: 5 })}</g>`;
  if (pose === 'cheer' && marks) out += `<g transform="translate(4 -98)">${ticks(48, 18, { n: 5, from: 205, to: 335, w: 6 })}</g>`;
  return `${out}</g>`;
}

const TIE = () => ink(poly([[-8, -60], [8, -60], [4, -48], [13, -6], [0, 10], [-13, -6], [-4, -48]], { j: 0.8, sub: 0, round: 0.2 }), C.yellow, { w: 1.3, off: [1.8, 2.2] });
const HARD_HAT = () =>
  ink(poly([[-27, -104], [-22, -128], [4, -139], [28, -128], [33, -105], [44, -103], [44, -95], [-38, -95], [-38, -102]], { j: 0.8, sub: 0, round: 0.45 }), C.yellow, { w: 1.4, off: [2, 2.4] }) +
  brush([[4, -138], [4, -105]], [3, 2]);

// ---------------------------------------------------------------------------
// Props, drawn in a skewed three-quarter view.

const SHADE = {
  monitor: poly([[-128, -112], [-88, -136], [152, -106], [154, 72], [118, 94], [-124, 98]], { j: 2, sub: 1, round: 0.3 }),
  monitorSide: poly([[112, -116], [150, -104], [152, 70], [116, 90]], { j: 1, sub: 0, round: 0.2 }),
  monitorTop: poly([[-128, -112], [-88, -134], [150, -105], [112, -116]], { j: 1, sub: 0, round: 0.2 }),
  screen: spline([
    [-108, -94, 0.6],
    [-8, -104, 1],
    [92, -100, 0.6],
    [100, -16, 1],
    [94, 66, 0.6],
    [-6, 74, 1],
    [-104, 70, 0.6],
    [-114, -12, 1],
  ]),
  neck: poly([[-30, 94], [34, 92], [38, 108], [-30, 110]], { j: 1, sub: 0 }),
  base: poly([[-74, 104], [70, 100], [92, 116], [-84, 122]], { j: 1, sub: 1, round: 0.5 }),
  keyboard: poly([[-196, 112], [40, 108], [64, 134], [-176, 140]], { j: 1.5, sub: 1, round: 0.3 }),
  tower: poly([[176, -44], [204, -62], [262, -50], [264, 116], [238, 132], [178, 132]], { j: 1.6, sub: 1, round: 0.3 }),
  towerSide: poly([[236, -56], [262, -50], [264, 116], [238, 130]], { j: 1, sub: 0 }),
};

const COMPUTER = () => `
  ${ground(10, 132, 230, 9)}
  ${ink(SHADE.tower, C.beige, { w: 1.4 })}
  ${patch(SHADE.towerSide, C.beigeDark)}
  ${brush([[238, -54], [239, 40], [238, 128]], [2, 3, 1.5])}
  ${ink(poly([[186, -26], [226, -28], [226, -18], [186, -16]], { j: 0.5, sub: 0 }), C.grey, { w: 1, off: [1.2, 1.5] })}
  ${ink(poly([[186, -4], [226, -6], [226, 4], [186, 6]], { j: 0.5, sub: 0 }), C.grey, { w: 1, off: [1.2, 1.5] })}
  ${ink(oval(206, 100, 7, 7, { j: 0.3 }), C.red, { w: 1, off: [1.2, 1.5] })}
  ${brush(bez([150, 30], [166, 40], [160, 64], [178, 70], 8), [4, 3.5])}
  ${ink(SHADE.base, C.beige, { w: 1.3 })}
  ${ink(SHADE.neck, C.beigeDark, { w: 1.2 })}
  ${ink(SHADE.monitor, C.beige, { w: 1.5, off: [2.6, 3.4] })}
  ${patch(SHADE.monitorSide, C.beigeDark)}
  ${patch(SHADE.monitorTop, '#fff7dc')}
  ${brush([[114, -114], [117, -10], [118, 88]], [2, 3.5, 2])}
  ${ink(SHADE.screen, C.teal, { w: 1.6, off: [2.2, 2.6], mis: [-3, -2], paper: '#0e5e5e' })}
  ${line([-92, -66], [-66, -88], [2, 7, 2], C.paper)}
  ${line([-92, -40], [-50, -76], [2, 6, 2], C.paper)}
  ${ink(oval(128, 80, 5, 5, { j: 0.2 }), C.green, { w: 1, off: [1, 1.2] })}
    ${ink(SHADE.keyboard, C.beige, { w: 1.3 })}
  ${brush([[-170, 118], [-60, 116], [30, 114]], [2.5, 2.5], C.beigeDark, 0)}
  ${brush([[-164, 126], [-40, 124], [44, 122]], [2.5, 2.5], C.beigeDark, 0)}
  ${brush([[-158, 134], [-60, 132], [-20, 132]], [2.5, 2.5], C.beigeDark, 0)}
  ${brush(bez([58, 124], [110, 150], [150, 112], [180, 126], 14), [4, 3.5, 4])}`;

const BUG = () => `
  ${['-1', '1'].map((s) => [[-6, 2], [0, 6], [6, 10]].map(([dy, , ]) => brush([[s * 8, dy], [s * 26, dy - 6 + jit(2)]], [3.5, 2])).join('')).join('')}
  ${brush([[-6, -16], [-14, -28]], [3, 2])}${brush([[6, -16], [14, -28]], [3, 2])}
  ${ink(oval(0, 4, 16, 20, { j: 0.8 }), C.red, { w: 1.2, off: [1.8, 2.2] })}
  ${brush([[0, -14], [0, 22]], [2, 2.5, 1.5])}
  <path d="${oval(0, -17, 10, 9, { j: 0.5 })}" fill="${C.ink}"/>`;

const COIN = () => `${ink(oval(0, 0, 23, 23, { j: 0.6 }), C.yellow, { w: 1.3, off: [2, 2.4] })}
  <text y="11" text-anchor="middle" font-family="'Arial Black', sans-serif" font-size="30" fill="${C.ink}">$</text>`;

const BRANCH = () => `${brush([[-10, -18], [-9, 0], [-10, 20]], [5, 4.5])}${brush(bez([-10, 6], [-10, -8], [4, -6], [13, -10], 8), [4.5, 4])}
  ${ink(oval(-10, -20, 8, 8, { j: 0.4 }), C.green, { w: 1.1, off: [1.4, 1.7] })}${ink(oval(-10, 21, 8, 8, { j: 0.4 }), C.green, { w: 1.1, off: [1.4, 1.7] })}${ink(oval(14, -11, 8, 8, { j: 0.4 }), C.green, { w: 1.1, off: [1.4, 1.7] })}`;

const ARROW = () => brush([[-10, -7], [3, 0], [-10, 7]], [4, 4.5, 4], C.yellow, 0.2);

const HOURGLASS = () => `
  ${ink(poly([[-13, -20], [13, -20], [3, 0], [13, 20], [-13, 20], [-3, 0]], { j: 0.4, sub: 0, round: 0.2 }), '#e6ffff', { w: 1.1, off: [1.4, 1.8] })}
  ${patch(poly([[-8, -15], [8, -15], [0, -3]], { j: 0.3, sub: 0 }), C.yellow)}${patch(poly([[-9, 17], [9, 17], [0, 9]], { j: 0.3, sub: 0 }), C.yellow)}
  ${ink(poly([[-19, -28], [19, -29], [19, -21], [-19, -20]], { j: 0.5, sub: 0 }), C.crust, { w: 1.1, off: [1.4, 1.8] })}
  ${ink(poly([[-19, 20], [19, 19], [19, 27], [-19, 28]], { j: 0.5, sub: 0 }), C.crust, { w: 1.1, off: [1.4, 1.8] })}`;

const CHART = () => `
  ${ink(poly([[-92, -64], [88, -68], [92, 60], [-88, 64]], { j: 1.2, sub: 1 }), C.paper, { w: 1.3 })}
  ${ink(poly([[-92, -64], [88, -68], [89, -50], [-91, -46]], { j: 0.6, sub: 0 }), C.blue, { w: 1.1, off: [1.4, 1.6] })}
  ${ink(poly([[-70, 4], [-46, 3], [-45, 46], [-70, 47]], { j: 0.8, sub: 0 }), C.red, { w: 1.2, off: [1.6, 2] })}
  ${ink(poly([[-34, -20], [-10, -22], [-9, 46], [-34, 47]], { j: 0.8, sub: 0 }), C.yellow, { w: 1.2, off: [1.6, 2] })}
  ${ink(poly([[2, -34], [26, -36], [27, 46], [2, 46]], { j: 0.8, sub: 0 }), C.green, { w: 1.2, off: [1.6, 2] })}
  ${ink(poly([[38, -6], [62, -8], [63, 46], [38, 46]], { j: 0.8, sub: 0 }), C.blue, { w: 1.2, off: [1.6, 2] })}
  ${brush([[-80, 48], [0, 47], [78, 47]], [4, 3, 2])}`;

const CHECK = () => `${ink(oval(0, 0, 30, 29, { j: 0.8 }), C.green, { w: 1.5, off: [2.2, 2.8] })}${brush([[-15, 0], [-4, 12], [16, -14]], [9, 9, 7], C.paper, 0.4)}`;

const LIGHTBULB = () => `
  ${ticks(80, 26, { n: 7, from: 195, to: 345, w: 7 })}
  ${ink(spline([[-32, 8], [-52, -18], [-46, -60], [-2, -76], [44, -62], [52, -18], [32, 8], [24, 22, 0.4], [-24, 24, 0.4]]), C.yellow, { w: 1.6, off: [2.4, 3] })}
  ${line([-26, -38], [-10, -58], [2, 7, 2], C.paper)}
  ${brush(bez([-8, 22], [-12, 0], [-2, -18], [0, -26], 8), [2.5, 2])}${brush(bez([8, 22], [12, 0], [2, -18], [0, -26], 8), [2.5, 2])}
  ${ink(poly([[-24, 24], [24, 22], [22, 46], [-20, 48]], { j: 0.6, sub: 0 }), C.grey, { w: 1.3, off: [2, 2.4] })}
  ${brush([[-22, 32], [22, 30]], [3, 2])}${brush([[-21, 40], [21, 38]], [3, 2])}
  <path d="${poly([[-10, 48], [10, 47], [6, 58], [-6, 58]], { j: 0.4, sub: 0 })}" fill="${C.ink}"/>`;

const BOLT = () => `${speedLines(64, 15)}${ink(poly([[10, -46], [-28, 6], [-4, 4], [-16, 46], [28, -8], [4, -6]], { j: 0.8, sub: 0, round: 0.05 }), C.yellow, { w: 1.5, off: [2.2, 2.8] })}`;

function bubble(content) {
  const d = poly(
    [
      [-132, -60],
      [130, -66, 0.6],
      [134, 46, 0.6],
      [74, 52, 0.1],
      [84, 100, 0.05],
      [38, 54, 0.1],
      [-128, 56, 0.6],
    ],
    { j: 2.2, sub: 1, round: 0.6 },
  );
  return `${ink(d, C.paper, { w: 1.6, off: [2.6, 3.4] })}${content}`;
}

const question = (window) => `
  <text x="-86" y="28" text-anchor="middle" font-family="'Comic Sans MS', 'Chalkboard SE', cursive" font-weight="700" font-size="86" fill="${C.red}">?</text>
  <g transform="translate(-18 -4)">${ink(oval(0, 0, 23, 23, { j: 0.6 }), C.paper, { w: 1.2, off: [1.8, 2.2] })}${brush([[0, -14], [1, 1]], [4, 3])}${brush([[1, 1], [11, 8]], [4, 3])}</g>
  <text x="62" y="18" text-anchor="middle" font-family="'Comic Sans MS', 'Chalkboard SE', cursive" font-weight="700" font-size="46" fill="${C.blue}">${window}</text>`;

const PIZZA_BOX = () => `
  ${ground(0, 96, 160, 16)}
  ${ink(poly([[-128, -46], [-70, -176], [140, -184], [118, -52]], { j: 2, sub: 1, round: 0.2 }), C.cardboardDark, { w: 1.5 })}
  ${patch(poly([[-104, -58], [-58, -162], [124, -168], [106, -62]], { j: 1.5, sub: 0 }), C.cardboard)}
  ${line([-40, -140], [-62, -92], [2, 6, 2], '#f6d9a4')}
  ${ink(poly([[-142, -48], [122, -54], [150, 60], [150, 88], [-126, 96], [-130, 66]], { j: 2, sub: 1, round: 0.2 }), C.cardboard, { w: 1.6, off: [2.6, 3.4] })}
  ${patch(poly([[-128, 66], [148, 60], [148, 86], [-124, 94]], { j: 1, sub: 0 }), C.cardboardDark)}
  ${brush([[-130, 66], [10, 63], [148, 60]], [2, 3, 2])}`;

/** A cable that coils between two points, returned as a path `d`. */
function curlyCable(a, b, loops = 3, r = 13) {
  const pts = [];
  const n = 90;
  for (let i = 0; i <= n; i++) {
    const s = i / n;
    const env = Math.sin(Math.PI * s);
    const ang = Math.PI * 2 * loops * s;
    pts.push([a[0] + (b[0] - a[0]) * s + Math.cos(ang) * r * env - r * env * 0.2, a[1] + (b[1] - a[1]) * s + Math.sin(ang) * r * env + Math.sin(Math.PI * s) * 30, 1]);
  }
  return spline(pts, false);
}


/** A scalloped thought cloud. */
function cloudD(rx, ry, bumps = 10) {
  const pts = [];
  for (let i = 0; i < bumps; i++) {
    const at = (f, k, scale) => {
      const a = (Math.PI * 2 * (i + f)) / bumps + jit(0.03);
      return [Math.cos(a) * rx * scale, Math.sin(a) * ry * scale, k];
    };
    pts.push(at(0, 0.05, 0.84 + jit(0.03)), at(0.3, 1, 1.0 + jit(0.04)), at(0.7, 1, 1.0 + jit(0.04)));
  }
  return spline(pts);
}

const PADLOCK = () => `
  ${brush(bez([-15, -4], [-17, -46], [17, -46], [15, -4], 12), [13, 12, 13], C.ink, 0.5)}
  ${brush(bez([-15, -6], [-16, -40], [16, -40], [15, -6], 12), [6, 5, 6], C.grey, 0.5)}
  ${ink(poly([[-26, -8], [25, -10], [27, 30], [-24, 32]], { j: 1, sub: 1, round: 0.3 }), C.yellow, { w: 1.4 })}
  <path d="${oval(0, 8, 6, 6, { j: 0.3 })}" fill="${C.ink}"/>${brush([[0, 10], [1, 22]], [6, 4])}`;

const STAR = (fill, r = 24) => ink(burstD(r, r * 0.36, 4, 0.05), fill, { w: 1.3, off: [1.8, 2.2] });

// ---------------------------------------------------------------------------
// Scenes.

const CABLE = curlyCable([902, 372], [990, 520], 3, 14);

const scenes = {
  logo: () => `
    <rect width="${W}" height="${H}" fill="${C.teal}"/>
    ${node('g-sp1', 220, 170, memphis.zigzag(C.yellow))}
    ${node('g-sp2', 1060, 150, memphis.squiggle(C.magenta))}
    ${node('g-sp3', 1110, 400, memphis.triangle(C.yellow))}
    ${node('g-sp4', 170, 420, memphis.spiral(C.paper))}
    ${pizzaNode('gp', 640, 262, 300)}
    ${node('g-pop', 640, 262, ticks(168, 30, { n: 5, from: -78, to: 18, w: 8 }))}
    ${wordart(
      'g-title',
      640,
      604,
      [
        { text: 'Personal ', fill: 'wa-rainbow' },
        { text: 'MCP', fill: 'wa-hot', scale: 1.14 },
        { text: 'izza', fill: 'wa-dim' },
      ],
      'rainbow',
      { width: 1080 },
    )}
    ${node(
      'g-url',
      640,
      670,
      `${ink(poly([[-326, -26], [324, -28], [326, 24], [-324, 26]], { j: 1.2, sub: 2, round: 0.3 }), C.paper, { w: 1.5 })}
       <g transform="translate(-294 -1)">${ink(oval(0, 0, 15, 15, { j: 0.4 }), C.blue, { w: 1.1, off: [1.6, 2] })}${brush(bez([0, -15], [-10, -6], [-10, 6], [0, 15], 8), [2, 2.5, 2], C.paper)}${brush([[-15, 0], [15, 0]], [2, 2], C.paper)}</g>
       <text x="22" y="10" text-anchor="middle" font-family="'Lucida Console', Monaco, Menlo, monospace" font-weight="700" font-size="28" fill="${C.blue}">personal-mcpizza-jdt.sprites.app</text>`,
    )}`,

  desk: () => `
    <rect width="${W}" height="${H}" fill="${C.paper}"/>
    ${scatter([
      ['squiggle', 90, 96, C.magenta, -12],
      ['zigzag', 1060, 74, C.teal, -8],
      ['triangle', 70, 640, C.teal, 14],
      ['dots', 210, 676, C.magenta, 0, C.blue],
      ['spiral', 1218, 664, C.blue, 0],
      ['dots', 770, 678, C.teal, 30, C.magenta],
      ['ring', 1226, 160, C.magenta],
    ])}
    ${ground(700, 606, 300, 16)}
    ${ink(poly([[436, 478], [944, 470], [996, 498], [996, 524], [404, 532], [404, 506]], { j: 2, sub: 1, round: 0.2 }), C.purple, { w: 1.6, off: [3, 4] })}
    ${patch(poly([[408, 508], [992, 500], [992, 520], [408, 528]], { j: 1, sub: 0 }), '#5a005a')}
    ${brush([[420, 528], [422, 566], [424, 606]], [15, 13, 12])}
    ${brush([[980, 522], [982, 562], [984, 602]], [15, 13, 12])}
    ${brush([[466, 490], [466, 540], [468, 578]], [10, 9])}
    ${brush([[930, 486], [932, 540], [934, 574]], [10, 9])}
    ${node('box', 1104, 504, PIZZA_BOX())}
    ${pizzaNode('dp', 1108, 510, 150)}
    ${node('dp-work', 1108, 510, ticks(88, 24, { n: 5, from: 205, to: 335, w: 7 }))}
    ${node('pc', 640, 364, COMPUTER())}
    <path id="cable" d="${CABLE}" fill="none" stroke="${C.ink}" stroke-width="5" stroke-linecap="round"/>
    ${node('bulb', 1112, 246, LIGHTBULB())}
    ${node('plan-bug', 565, 326, BUG())}
    ${node('plan-coin', 633, 326, COIN())}
    ${node('plan-branch', 703, 326, BRANCH())}
    ${node('plan-a1', 600, 326, ARROW())}
    ${node('plan-a2', 668, 326, ARROW())}
    ${node('hourglass', 633, 388, HOURGLASS())}
    ${node('answer', 633, 352, CHART())}
    ${node('check', 724, 262, CHECK())}
    ${[0, 1, 2].map((i) => node(`pk${i}`, 0, 0, ink(oval(0, 0, 8, 8, { j: 0.4 }), C.yellow, { w: 1.2, off: [1.6, 2] }))).join('')}
    ${node('zap', 0, 0, `${ink(burstD(20, 9, 6), C.yellow, { w: 1.3, off: [1.8, 2.2] })}`)}
    ${node('bolt', 930, 300, BOLT())}
    ${ground(330, 598, 74, 10)}
    ${node('me-point', 330, 476, bean('point', { lean: 6 }))}
    ${node('me-scratch', 330, 476, bean('scratch'))}
    ${node('me-cheer', 330, 476, bean('cheer'))}
    ${node('q1', 272, 232, bubble(question('24h')))}
    ${node('q2', 272, 232, bubble(question('7d')))}
    ${node('q3', 272, 232, bubble(question('30d')))}
    ${caption('c-start', 'Starts with one tool.', 'wave')}
    ${caption('c-again', 'Ask again.', 'chunky')}
    ${caption('c-next', 'Next time: one call.', 'slant')}`,

  learn: () => `
    <rect width="${W}" height="${H}" fill="#ffd6f5"/>
    ${scatter([
      ['zigzag', 110, 150, C.blue, 20],
      ['spiral', 1196, 626, C.teal],
      ['triangle', 112, 610, C.purple, -10],
      ['dots', 250, 470, C.blue, 0, C.magenta],
      ['squiggle', 1196, 92, C.teal, 10],
      ['ring', 1196, 470, C.purple],
    ])}
    ${node('lburst', 690, 404, ink(burstD(250, 190, 16), C.yellow, { w: 1.8, off: [3, 4] }))}
    ${pizzaNode('lp', 640, 400, 380)}
    ${node('impact', 640, 400, ticks(206, 42, { n: 7, from: -84, to: 32, w: 10 }))}
    ${node('l-sp1', 880, 206, STAR(C.paper))}
    ${node('l-sp2', 410, 222, STAR(C.yellow, 20))}
    ${node('l-sp3', 872, 576, STAR(C.magenta, 20))}
    ${node('l-sp4', 396, 578, STAR(C.paper))}
    ${node(
      'newb',
      1036,
      300,
      `${ink(burstD(112, 78, 14), C.red, { w: 1.8, off: [3, 4] })}
       <text y="18" text-anchor="middle" font-family="Impact, 'Arial Black', sans-serif" font-size="54" fill="${C.yellow}" stroke="${C.ink}" stroke-width="4" stroke-linejoin="round" paint-order="stroke" transform="rotate(-12)">NEW!</text>`,
    )}
    ${node(
      'tag',
      640,
      658,
      `${ink(poly([[-300, -30], [292, -34], [302, 30], [-296, 34]], { j: 1.4, sub: 2, round: 0.3 }), C.yellow, { w: 1.6 })}
       ${ink(oval(-272, 0, 9, 9, { j: 0.3 }), '#ffd6f5', { w: 1.1, off: [1.4, 1.8], paper: '#ffd6f5' })}
       ${brush(bez([-272, 0], [-300, -30], [-330, -10], [-350, -40], 10), [3, 3])}
       <text x="14" y="11" text-anchor="middle" font-family="'Lucida Console', Monaco, Menlo, monospace" font-weight="700" font-size="32" fill="${C.ink}">paid_customer_impact(hours)</text>`,
    )}
    ${caption('c-learn', 'It learns a tool!', 'fire')}`,

  two: () => `
    <rect width="${W}" height="${H}" fill="#e6ddff"/>
    ${scatter([
      ['dots', 80, 96, C.magenta, 0, C.teal],
      ['ring', 1206, 92, C.teal],
      ['spiral', 70, 630, C.teal],
      ['triangle', 1222, 640, C.magenta, 20],
    ])}
    ${brush(Array.from({ length: 13 }, (_, i) => [640 + (i % 2 ? 14 : -14), 220 + i * 36]), [6], C.purple, 0)}
    ${node('cloud-f', 360, 300, `${ink(cloudD(178, 122), C.paper, { w: 1.6, off: [3, 3.8] })}${ink(oval(32, 140, 12, 10), C.paper, { w: 1.2 })}${ink(oval(18, 164, 7, 6), C.paper, { w: 1 })}`)}
    ${node('cloud-e', 920, 300, `${ink(cloudD(178, 122), C.paper, { w: 1.6, off: [3, 3.8] })}${ink(oval(-34, 140, 12, 10), C.paper, { w: 1.2 })}${ink(oval(-22, 164, 7, 6), C.paper, { w: 1 })}`)}
    ${pizzaNode('fp', 360, 298, 178)}
    ${pizzaNode('ep', 920, 298, 178)}
    ${node('lock-f', 474, 384, PADLOCK())}
    ${node('lock-e', 1034, 384, PADLOCK())}
    ${ground(360, 702, 78, 9)}
    ${ground(920, 702, 78, 9)}
    ${node('founder', 360, 596, `<g transform="scale(.9)">${bean('cheer', { prop: TIE(), color: C.red, marks: false })}</g>`)}
    ${node('engineer', 920, 596, `<g transform="scale(.9)">${bean('up', { hat: HARD_HAT(), legs: 'stride', color: C.green })}</g>`)}
    ${caption('c-yours', 'Your tools are yours.', 'blueExtrude')}`,
};

const SEGMENTS = [
  { scene: 'logo', start: 0 },
  { scene: 'desk', start: 4.5, transition: 'checker' },
  { scene: 'learn', start: 15, transition: 'iris' },
  { scene: 'desk', start: 21.5, transition: 'wipe' },
  { scene: 'two', start: 26.5, transition: 'blinds' },
  { scene: 'logo', start: 32, transition: 'iris' },
];

function defs() {
  const lin = (id, stops, horizontal = false) =>
    `<linearGradient id="${id}" x1="0" y1="0" x2="${horizontal ? 1 : 0}" y2="${horizontal ? 0 : 1}">${stops
      .map((c, i) => `<stop offset="${i / (stops.length - 1)}" stop-color="${c}"/>`)
      .join('')}</linearGradient>`;
  return `<defs>
    ${lin('wa-sunset', ['#ffff00', '#ffb000', '#ff3000'])}
    ${lin('wa-lime', ['#ffff00', '#7fe000', '#00a651'])}
    ${lin('wa-magenta', ['#ff00ff', '#ff70c0', '#ffff00'])}
    ${lin('wa-fire', ['#ffff00', '#ff8000', '#ff0000'])}
    ${lin('wa-cyan', ['#ffffff', '#00ffff', '#0000ff'])}
    ${lin('wa-rainbow', ['#ff0000', '#ff8000', '#ffff00', '#00c000', '#0080ff', '#8000ff'], true)}
    ${lin('wa-hot', ['#ffff00', '#ff8000', '#ff0000'])}
    ${lin('wa-dim', ['#ffffff', '#a0a0a0'])}
    ${masks.join('')}
    ${Object.keys(scenes)
      .map((s) => `<clipPath id="clip-${s}" clipPathUnits="userSpaceOnUse"><rect width="${W}" height="${H}"/></clipPath>`)
      .join('')}
  </defs>`;
}

// ---------------------------------------------------------------------------
// Mount.

const stage = document.getElementById('stage');
const sceneMarkup = Object.entries(scenes)
  .map(([name, build]) => `<g id="scene-${name}" clip-path="url(#clip-${name})" display="none">${build()}</g>`)
  .join('');
stage.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${defs()}${sceneMarkup}</svg>`;

const els = new Map();
for (const [id, base] of nodes) {
  const outer = document.getElementById(id);
  els.set(id, { outer, inner: outer.firstElementChild, ...base, last: '' });
}
const cable = document.getElementById('cable');
const cableLength = cable.getTotalLength();

function put(id, { o = 1, tx = 0, ty = 0, s = 1, r = 0 } = {}) {
  const el = els.get(id);
  if (!el) return;
  const visible = o > 0.001 && s > 0.001;
  const key = visible ? `${o.toFixed(3)}|${tx.toFixed(2)}|${ty.toFixed(2)}|${s.toFixed(4)}|${r.toFixed(2)}` : 'hidden';
  if (key === el.last) return;
  el.last = key;
  if (!visible) {
    el.outer.setAttribute('display', 'none');
    return;
  }
  el.outer.removeAttribute('display');
  el.outer.setAttribute('opacity', o.toFixed(3));
  el.inner.setAttribute('transform', `translate(${(el.x + tx).toFixed(2)} ${(el.y + ty).toFixed(2)}) rotate(${r.toFixed(2)}) scale(${s.toFixed(4)})`);
}

const show = (id, t, list) => put(id, windows(t, list));

/** Light slice `i` of pizza `id` at time `at`, popping out from the center like the product does. */
function light(id, i, t, at = -Infinity, dur = 0.55) {
  const p = at === -Infinity ? 1 : prog(t, at, dur);
  put(`${id}-l${i}`, p <= 0 ? { o: 0 } : { s: easeBack(p) });
}

function lit(id, t, plan) {
  for (let i = 0; i < SLICES; i++) {
    if (i in plan) light(id, i, t, plan[i]);
    else put(`${id}-l${i}`, { o: 0 });
  }
}

const pulse = (t, speed = 1) => 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * speed);
/** A hand-animated flicker: two drawings alternating, like cel animation on twos. */
const flick = (t, rate = 6) => (Math.floor(t * rate) % 2 ? 1.08 : 0.94);

// ---------------------------------------------------------------------------
// The script.

function renderLogo(t) {
  const second = t >= 30;
  const t0 = second ? 32.25 : 0;
  show('gp', t, { at: t0, dur: 0.9, from: 'spin' });
  lit('gp', t, second ? { 0: -Infinity, 1: 33.5 } : { 0: -Infinity });
  {
    const w = windows(t, second ? { at: 33.55, dur: 0.3, until: 34.4 } : { at: Infinity });
    put('g-pop', { ...w, s: (w.s ?? 1) * flick(t) });
  }
  show('g-title', t, { at: t0 + 0.85, dur: 0.9, from: 'drop' });
  show('g-url', t, second ? { at: 34.2, dur: 0.6, from: 'bottom' } : { at: Infinity });
  ['g-sp1', 'g-sp2', 'g-sp3', 'g-sp4'].forEach((id, k) => {
    const at = t0 + 1.6 + k * 0.25;
    const w = windows(t, { at, dur: 0.4 });
    put(id, { ...w, r: Math.sin(t * 1.5 + k) * 10 });
  });
}

const PLANS = [
  [6.7, 9.6],
  [11.6, 13.9],
];
const ANSWERS = [
  { at: 9.6, until: 10.3 },
  { at: 13.9, until: 15.3 },
  { at: 23.35 },
];

function renderDesk(t) {
  show('c-start', t, { at: 5.0, dur: 0.6, from: 'top', until: 10.25, out: 'up' });
  show('c-again', t, { at: 10.55, dur: 0.6, from: 'top', until: 15.6 });
  show('c-next', t, { at: 21.9, dur: 0.6, from: 'top' });

  // The person: points to ask, scratches their head the second time, cheers at the instant answer.
  const pose = t < 10.45 ? 'point' : t < 21 ? 'scratch' : t < 23.45 ? 'point' : 'cheer';
  const bob = Math.sin(t * 2.4) * 3;
  put('me-point', pose === 'point' ? { ty: bob } : { o: 0 });
  put('me-scratch', pose === 'scratch' ? { ty: bob, r: Math.sin(t * 9) * 1.5 } : { o: 0 });
  put('me-cheer', pose === 'cheer' ? { ty: -Math.abs(Math.sin((t - 23.45) * 7)) * 14 * (1 - prog(t, 23.45, 2)) } : { o: 0 });
  put('pc', {});
  show('q1', t, { at: 5.9, dur: 0.45, until: 10.25 });
  show('q2', t, { at: 10.9, dur: 0.45, until: 15.6 });
  show('q3', t, { at: 22.5, dur: 0.45 });

  // The one tool plans its reads: slow, with an hourglass.
  const plan = PLANS.find(([a, b]) => t >= a && t < b);
  ['plan-bug', 'plan-coin', 'plan-branch'].forEach((id, k) => {
    show(id, t, PLANS.map(([a, b]) => ({ at: a + k * 0.45, until: b - 0.15, dur: 0.35, outDur: 0.15 })));
  });
  ['plan-a1', 'plan-a2'].forEach((id, k) => {
    const w = windows(t, PLANS.map(([a, b]) => ({ at: a + 0.3 + k * 0.45, until: b - 0.15, dur: 0.2, outDur: 0.15 })));
    put(id, { ...w, tx: Math.floor(t * 5) % 2 ? 3 : -1 });
  });
  {
    const w = windows(t, PLANS.map(([a, b]) => ({ at: a + 0.2, until: b - 0.15, dur: 0.3, outDur: 0.15 })));
    const since = plan ? t - plan[0] : 0;
    const flips = Math.floor(since / 0.9);
    const r = flips * 180 + easeInOut(clamp((since % 0.9) / 0.3)) * 180;
    put('hourglass', { ...w, r });
  }

  // Many little calls bounce back and forth down the cable while it plans.
  for (let k = 0; k < 3; k++) {
    const since = plan ? t - plan[0] - 0.3 - k * 0.35 : -1;
    if (since < 0) {
      put(`pk${k}`, { o: 0 });
      continue;
    }
    const cycle = (since * 0.9) % 2;
    const f = cycle < 1 ? cycle : 2 - cycle;
    const pt = cable.getPointAtLength(easeInOut(f) * cableLength);
    put(`pk${k}`, { tx: pt.x, ty: pt.y });
  }

  show('answer', t, ANSWERS.map((a) => ({ ...a, dur: 0.45 })));
  show('check', t, ANSWERS.map((a) => ({ ...a, at: a.at + 0.25, dur: 0.45 })));

  // The server's pizza box. One lit slice until the tool is learned.
  const learned = t >= 20;
  lit('dp', t, learned ? { 0: -Infinity, 1: -Infinity } : { 0: -Infinity });
  const working = plan || (t >= 22.95 && t < 23.6);
  put('dp-work', working ? { s: flick(t, 7) } : { o: 0 });

  // Second time round, the server notices: a wiggle and a lightbulb.
  const wiggle = t >= 13.95 && t < 14.6 ? Math.sin((t - 13.95) * 40) * 6 * (1 - prog(t, 13.95, 0.65)) : 0;
  put('box', { r: wiggle * 0.4 });
  put('dp', { r: wiggle });
  {
    const w = windows(t, { at: 14.05, dur: 0.5, until: 15.6 });
    put('bulb', { ...w, s: (w.s ?? 1) * flick(t, 4) });
  }

  // Next time: a single call, straight there and back.
  if (t >= 22.95 && t < 23.45) {
    const f = prog(t, 22.95, 0.25);
    const back = t >= 23.2 ? 1 - prog(t, 23.2, 0.25) : f;
    const pt = cable.getPointAtLength(easeInOut(back) * cableLength);
    put('zap', { tx: pt.x, ty: pt.y, r: t * 400 });
  } else put('zap', { o: 0 });
  {
    const w = windows(t, { at: 23.0, dur: 0.4 });
    put('bolt', { ...w, r: Math.floor(t * 6) % 2 ? 3 : -3 });
  }
}

function renderLearn(t) {
  show('c-learn', t, { at: 15.6, dur: 0.6, from: 'top' });
  const shake = t >= 16.0 && t < 16.7 ? Math.sin(t * 55) * 2.5 * prog(t, 16, 0.7) : 0;
  put('lp', { tx: shake, r: shake * 0.6 });
  lit('lp', t, { 0: -Infinity, 1: 16.7 });
  {
    const w = windows(t, { at: 16.7, dur: 0.5 });
    put('lburst', { ...w, s: (w.s ?? 1) * flick(t, 3) });
  }
  {
    const w = windows(t, { at: 16.72, dur: 0.35 });
    put('impact', { ...w, s: (w.s ?? 1) * flick(t, 5) });
  }
  ['l-sp1', 'l-sp2', 'l-sp3', 'l-sp4'].forEach((id, k) => {
    const w = windows(t, { at: 16.85 + k * 0.12, dur: 0.4 });
    put(id, { ...w, s: (w.s ?? 1) * flick(t + k * 0.09, 4), r: Math.floor(t * 4 + k) % 2 ? 8 : -8 });
  });
  {
    const w = windows(t, { at: 17.05, dur: 0.5 });
    put('newb', { ...w, r: Math.floor(t * 3) % 2 ? 4 : -4 });
  }
  show('tag', t, { at: 17.8, dur: 0.6, from: 'bottom' });
}

function renderTwo(t) {
  show('c-yours', t, { at: 27.0, dur: 0.6, from: 'top' });
  show('cloud-f', t, { at: 27.25, dur: 0.6, from: 'left' });
  show('cloud-e', t, { at: 27.45, dur: 0.6, from: 'right' });
  // They walk up from below; dropping in from the top carried them through the heading.
  show('founder', t, { at: 27.95, dur: 0.8, from: 'bottom' });
  show('engineer', t, { at: 28.1, dur: 0.8, from: 'bottom' });
  show('fp', t, { at: 28.3, dur: 0.6, from: 'spin' });
  show('ep', t, { at: 28.45, dur: 0.6, from: 'spin' });
  lit('fp', t, { 0: -Infinity, 1: 29.1, 3: 29.5 });
  lit('ep', t, { 0: -Infinity, 2: 29.3, 5: 29.7, 6: 30.1 });
  show('lock-f', t, { at: 30.6, dur: 0.45 });
  show('lock-e', t, { at: 30.8, dur: 0.45 });
}

const RENDERERS = { logo: renderLogo, desk: renderDesk, learn: renderLearn, two: renderTwo };

// ---------------------------------------------------------------------------
// Transitions: the incoming scene draws on top, revealed through its clip path.

function clipShapes(kind, p) {
  if (p >= 1) return `<rect width="${W}" height="${H}"/>`;
  switch (kind) {
    case 'checker': {
      // PowerPoint's "Checkerboard Across": alternate rows start half a square late.
      const size = 80;
      let out = '';
      for (let row = 0; row < H / size; row++) {
        for (let col = -1; col < W / (size * 2) + 1; col++) {
          const x = col * size * 2 + (row % 2) * size;
          out += `<rect x="${x}" y="${row * size}" width="${(easeInOut(p) * size * 2).toFixed(1)}" height="${size}"/>`;
        }
      }
      return out;
    }
    case 'blinds': {
      const band = 72;
      let out = '';
      for (let y = 0; y < H; y += band) out += `<rect x="0" y="${y}" width="${W}" height="${(easeInOut(p) * band).toFixed(1)}"/>`;
      return out;
    }
    case 'iris':
      return `<circle cx="${W / 2}" cy="${H / 2}" r="${(easeInOut(p) * 760).toFixed(1)}"/>`;
    default:
      return `<rect width="${(easeInOut(p) * W).toFixed(1)}" height="${H}"/>`;
  }
}

const clipState = new Map();
function setClip(name, kind, p) {
  const key = p >= 1 ? 'full' : `${kind}${p.toFixed(4)}`;
  if (clipState.get(name) === key) return;
  clipState.set(name, key);
  document.getElementById(`clip-${name}`).innerHTML = clipShapes(kind, p);
}

const sceneEls = Object.fromEntries(Object.keys(scenes).map((n) => [n, document.getElementById(`scene-${n}`)]));

function render(t) {
  t = clamp(t, 0, END);
  let index = 0;
  for (let i = 0; i < SEGMENTS.length; i++) if (t >= SEGMENTS[i].start) index = i;
  const current = SEGMENTS[index];
  const p = index === 0 ? 1 : prog(t, current.start, TRANSITION);
  const visible = new Set([current.scene]);
  if (p < 1) visible.add(SEGMENTS[index - 1].scene);

  const svg = stage.firstElementChild;
  for (const [name, el] of Object.entries(sceneEls)) {
    if (!visible.has(name)) {
      el.setAttribute('display', 'none');
      continue;
    }
    el.removeAttribute('display');
    if (name === current.scene) {
      setClip(name, current.transition, p);
      svg.appendChild(el); // Incoming scene paints last.
    } else setClip(name, 'wipe', 1);
    RENDERERS[name](t);
  }
}

// ---------------------------------------------------------------------------
// Clock.

let raf = 0;
let startedAt = 0;

function stop() {
  cancelAnimationFrame(raf);
  raf = 0;
}

function play() {
  stop();
  document.body.classList.remove('ended');
  startedAt = performance.now();
  const tick = (now) => {
    const t = (now - startedAt) / 1000;
    render(t);
    if (t < END) raf = requestAnimationFrame(tick);
    else {
      raf = 0;
      document.body.classList.add('ended');
    }
  };
  raf = requestAnimationFrame(tick);
}

/** Freeze on the frame at `seconds`. */
window.seek = (seconds) => {
  stop();
  document.body.classList.add('frozen');
  render(Number(seconds) || 0);
};
window.DEMO_DURATION = END;

function fit() {
  const scale = Math.min(innerWidth / W, innerHeight / H);
  document.documentElement.style.setProperty('--scale', String(scale));
}
addEventListener('resize', fit);
fit();

const frozen = new URLSearchParams(location.search).get('t');
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

if (frozen !== null) window.seek(Number(frozen));
else if (reduced) {
  render(END);
  document.body.classList.add('ended');
} else play();

document.getElementById('frame').addEventListener('click', () => {
  document.body.classList.remove('frozen');
  if (reduced) render(END);
  else play();
});
