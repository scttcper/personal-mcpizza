// Personal MCPizza, the 37 second explainer.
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

const COLORS = {
  cheese: '#f2c14e',
  pepperoni: '#c8452f',
  crust: '#b98a4a',
  unlit: '#a19c93',
  plate: '#fff4d6',
  ink: '#141414',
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
    case 'zoom':
      return { s: 2.6 - 1.6 * easeOut(p), o: p };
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
    const { at, dur = 0.55, from = 'pop', until = Infinity, out = 'fade', outDur = 0.35 } = w;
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
// Markup builders. A "node" is a group whose transform the clock owns:
//   <g id>          opacity, display, optional hard shadow (in scene space)
//     <g class=in>  translate(x y) rotate scale, so it scales about its own origin

const nodes = new Map();

function node(id, x, y, inner, { shadow = false, attrs = '' } = {}) {
  nodes.set(id, { x, y });
  const filter = shadow ? ` filter="url(#${shadow === true ? 'hs' : shadow})"` : '';
  return `<g id="${id}"${filter} ${attrs}><g class="in" transform="translate(${x} ${y})">${inner}</g></g>`;
}

const stroke = (w = 4) => `stroke="${COLORS.ink}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round"`;

/** The mark, centered on its origin at 100 units across. Every slice can be lit by the clock. */
function pizza(id) {
  let out = `<g transform="translate(-50 -50)">`;
  out += `<circle cx="50" cy="50" r="41" fill="${COLORS.plate}"/>`;
  out += `<circle cx="50" cy="50" r="${CRUST}" fill="none" stroke="${COLORS.ink}" stroke-width="9"/>`;
  out += `<circle cx="50" cy="50" r="${CRUST}" fill="none" stroke="${COLORS.crust}" stroke-width="5.6"/>`;
  out += `<path d="M24 16 A42 42 0 0 1 58 8.6" fill="none" stroke="#e0b679" stroke-width="1.6" stroke-linecap="round"/>`;
  for (let i = 0; i < SLICES; i++) {
    out += `<path d="${slicePath(i, SLICES)}" fill="${COLORS.unlit}" stroke="${COLORS.ink}" stroke-width="1.4" stroke-linejoin="round"/>`;
  }
  out += `</g>`;
  for (let i = 0; i < SLICES; i++) {
    let lit = `<g transform="translate(-50 -50)">`;
    lit += `<path d="${slicePath(i, SLICES)}" fill="${COLORS.cheese}" stroke="${COLORS.ink}" stroke-width="1.4" stroke-linejoin="round"/>`;
    for (const dot of toppings(i, SLICES)) {
      lit += `<circle cx="${dot.cx}" cy="${dot.cy}" r="${dot.r}" fill="${COLORS.pepperoni}" stroke="${COLORS.ink}" stroke-width="0.7"/>`;
    }
    lit += `<path id="${id}-g${i}" d="${slicePath(i, SLICES)}" fill="#fff36b" opacity="0"/>`;
    lit += `</g>`;
    out += node(`${id}-l${i}`, 0, 0, lit);
  }
  return out;
}

/** A scaled pizza node with a hard shadow. */
function pizzaNode(id, x, y, size) {
  nodes.set(`${id}-scale`, { size });
  return node(id, x, y, `<g transform="scale(${size / 100})">${pizza(id)}</g>`, { shadow: size > 180 ? 'hs' : 'hs4' });
}

/** WordArt on a gentle arch, centered on its origin. */
function wordart(id, x, y, parts, { size = 62, arc = 18, width = 980, family = "'Arial Black', 'Arial Bold', Impact, sans-serif" } = {}) {
  const path = `M${-width / 2} 0 Q0 ${-arc * 2} ${width / 2} 0`;
  const spans = parts
    .map(({ text, fill = 'url(#wa-gold)', scale = 1, dy = 0 }) => {
      const fs = scale === 1 ? '' : ` font-size="${size * scale}"`;
      return `<tspan fill="${fill}"${fs}${dy ? ` dy="${dy}"` : ''}>${text}</tspan>`;
    })
    .join('');
  const inner = `<path id="${id}-arc" d="${path}" fill="none"/>
    <text font-family="${family}" font-size="${size}" font-weight="900" ${stroke(Math.max(4, size / 13))} paint-order="stroke" letter-spacing="1">
      <textPath href="#${id}-arc" startOffset="50%" text-anchor="middle">${spans}</textPath>
    </text>`;
  return node(id, x, y, inner, { shadow: 'hs' });
}

const caption = (id, text, grad = 'wa-gold') => wordart(id, 640, 122, [{ text, fill: `url(#${grad})` }]);

/** A faceless bean person. Origin at the middle of the body; feet land about 125 below. */
function person({ shirt = '#2f6fde', skin = '#f0b27a', extra = '', arm = true } = {}) {
  const armPath = arm ? 'M28 -22 Q70 -40 98 -62' : 'M30 -20 Q55 10 58 40';
  return `
    <ellipse cx="-22" cy="122" rx="22" ry="10" fill="${COLORS.ink}"/>
    <ellipse cx="24" cy="124" rx="22" ry="10" fill="${COLORS.ink}"/>
    <path d="M-48 -38 C-66 30 -52 112 -8 116 C42 120 62 62 52 -8 C46 -56 -30 -76 -48 -38 Z" fill="${shirt}" ${stroke(4.5)}/>
    <path d="M-36 -22 C-46 20 -40 60 -26 84" fill="none" stroke="#ffffff" stroke-opacity=".35" stroke-width="7" stroke-linecap="round"/>
    <path d="${armPath}" fill="none" stroke="${COLORS.ink}" stroke-width="27" stroke-linecap="round"/>
    <path d="${armPath}" fill="none" stroke="${shirt}" stroke-width="19" stroke-linecap="round"/>
    <circle cx="${arm ? 102 : 58}" cy="${arm ? -65 : 44}" r="13" fill="${skin}" ${stroke(4)}/>
    <circle cx="4" cy="-96" r="37" fill="${skin}" ${stroke(4.5)}/>
    <path d="M-16 -116 Q-6 -124 6 -120" fill="none" stroke="#ffffff" stroke-opacity=".5" stroke-width="6" stroke-linecap="round"/>
    ${extra}`;
}

const TIE = `<path d="M-2 -58 L12 -58 L8 -48 L16 10 L4 26 L-8 10 L0 -48 Z" fill="#d7261e" ${stroke(3.5)}/>`;
const HARD_HAT = `<path d="M-36 -104 Q-34 -142 4 -144 Q42 -142 44 -104 Z" fill="#ffcf1a" ${stroke(4)}/>
  <rect x="-46" y="-108" width="100" height="12" rx="6" fill="#ffcf1a" ${stroke(4)}/>
  <path d="M4 -144 L4 -108" stroke="${COLORS.ink}" stroke-width="3"/>`;

/** A chunky beige CRT. Origin at the middle of the monitor; the base ends 132 below. */
const COMPUTER = `
  <rect x="-80" y="114" width="160" height="18" rx="6" fill="#d8cba3" ${stroke(4)}/>
  <rect x="-40" y="96" width="80" height="22" fill="#cdbf95" ${stroke(4)}/>
  <rect x="-152" y="-136" width="304" height="238" rx="20" fill="#ebe1c2" ${stroke(4.5)}/>
  <rect x="-134" y="-120" width="268" height="196" rx="12" fill="#bfb38f" ${stroke(3)}/>
  <rect x="-122" y="-110" width="244" height="178" rx="16" fill="#123f4b" ${stroke(3)}/>
  <path d="M-108 -96 Q-60 -104 -10 -98" fill="none" stroke="#ffffff" stroke-opacity=".18" stroke-width="8" stroke-linecap="round"/>
  <circle cx="122" cy="88" r="5" fill="#46d35a" ${stroke(2)}/>
  <path d="M-120 86 h60 M-120 92 h60" stroke="#9f936f" stroke-width="3"/>`;

const KEYBOARD = `<path d="M-118 -12 L118 -12 L132 14 L-132 14 Z" fill="#e3d8b6" ${stroke(4)}/>
  <path d="M-100 -4 h200 M-108 5 h216" stroke="#a99d78" stroke-width="3" stroke-dasharray="10 5"/>`;

const BUG = `<g ${stroke(3)}>
  <path d="M-10 -14 L-20 -24 M10 -14 L20 -24 M-16 0 L-30 -4 M16 0 L30 -4 M-15 10 L-28 18 M15 10 L28 18" fill="none"/>
  <ellipse cx="0" cy="4" rx="17" ry="20" fill="#ff5a4e"/>
  <circle cx="0" cy="-17" r="9" fill="${COLORS.ink}"/>
  <path d="M0 -14 L0 24" fill="none"/></g>`;

const COIN = `<circle r="23" fill="#ffd23f" ${stroke(3)}/><circle r="16" fill="none" stroke="#c98a00" stroke-width="2.5"/>
  <text y="10" text-anchor="middle" font-family="'Arial Black', sans-serif" font-size="28" fill="${COLORS.ink}">$</text>`;

const BRANCH = `<g ${stroke(3)}><path d="M-10 -18 L-10 18 M-10 6 Q-10 -6 12 -8" fill="none" stroke-width="5"/>
  <circle cx="-10" cy="-18" r="7" fill="#5de07a"/><circle cx="-10" cy="20" r="7" fill="#5de07a"/><circle cx="13" cy="-10" r="7" fill="#5de07a"/></g>`;

const HOURGLASS = `<g ${stroke(3)}><rect x="-17" y="-26" width="34" height="6" rx="3" fill="#a66a2c"/><rect x="-17" y="20" width="34" height="6" rx="3" fill="#a66a2c"/>
  <path d="M-12 -20 L12 -20 L2 0 L12 20 L-12 20 L-2 0 Z" fill="#dff4ff"/>
  <path d="M-8 -16 L8 -16 L0 -3 Z M-8 18 L8 18 L0 10 Z" fill="#ffcf3a" stroke-width="1.5"/></g>`;

const CHART = `<rect x="-100" y="-66" width="200" height="132" rx="6" fill="#f8f6ec" ${stroke(3)}/>
  <rect x="-100" y="-66" width="200" height="18" rx="6" fill="#1f3fbf" ${stroke(3)}/>
  <path d="M-80 46 h160" stroke="${COLORS.ink}" stroke-width="3"/>
  <rect x="-72" y="6" width="26" height="40" fill="#ff5a4e" ${stroke(3)}/>
  <rect x="-36" y="-18" width="26" height="64" fill="#ffd23f" ${stroke(3)}/>
  <rect x="0" y="-32" width="26" height="78" fill="#46c2ff" ${stroke(3)}/>
  <rect x="36" y="-4" width="26" height="50" fill="#5de07a" ${stroke(3)}/>`;

const CHECK = `<circle r="30" fill="#3fbf4f" ${stroke(4)}/><path d="M-14 0 L-3 12 L16 -12" fill="none" stroke="#fff" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>`;

/** A jagged starburst with `points` spikes. */
function burst(r, inner, points, fill, extra = '') {
  const pts = [];
  for (let i = 0; i < points * 2; i++) {
    const radius = i % 2 ? inner : r * (i % 4 === 0 ? 1 : 0.9);
    const a = (Math.PI * i) / points - Math.PI / 2;
    pts.push(`${(radius * Math.cos(a)).toFixed(1)},${(radius * Math.sin(a)).toFixed(1)}`);
  }
  return `<polygon points="${pts.join(' ')}" fill="${fill}" ${stroke(4.5)} ${extra}/>`;
}

const SPARKLE = (c = '#fff') => `<path d="M0 -26 Q4 -4 26 0 Q4 4 0 26 Q-4 4 -26 0 Q-4 -4 0 -26 Z" fill="${c}" ${stroke(3)}/>`;

const PADLOCK = `<path d="M-14 -6 V-18 Q-14 -34 0 -34 Q14 -34 14 -18 V-6" fill="none" stroke="${COLORS.ink}" stroke-width="12"/>
  <path d="M-14 -6 V-18 Q-14 -34 0 -34 Q14 -34 14 -18 V-6" fill="none" stroke="#c9ccd3" stroke-width="6"/>
  <rect x="-24" y="-8" width="48" height="38" rx="6" fill="#ffcf1a" ${stroke(4)}/>
  <circle cx="0" cy="8" r="5" fill="${COLORS.ink}"/><path d="M0 8 V20" stroke="${COLORS.ink}" stroke-width="5" stroke-linecap="round"/>`;

const LIGHTBULB = `<g>
  <path d="M-58 -40 L-78 -52 M58 -40 L78 -52 M0 -86 L0 -108 M-44 -76 L-56 -94 M44 -76 L56 -94" stroke="${COLORS.ink}" stroke-width="6" stroke-linecap="round"/>
  <path d="M-34 6 C-58 -18 -48 -72 0 -72 C48 -72 58 -18 34 6 C26 14 22 22 22 30 L-22 30 C-22 22 -26 14 -34 6 Z" fill="#fff36b" ${stroke(4.5)}/>
  <path d="M-24 -40 Q-22 -58 -4 -60" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round"/>
  <rect x="-22" y="30" width="44" height="12" fill="#b8bcc4" ${stroke(4)}/>
  <rect x="-18" y="42" width="36" height="12" fill="#b8bcc4" ${stroke(4)}/>
  <path d="M-8 54 L8 54 L4 62 L-4 62 Z" fill="${COLORS.ink}"/></g>`;

const BOLT = `<path d="M8 -44 L-26 6 L-4 6 L-14 44 L26 -8 L4 -8 Z" fill="#fff36b" ${stroke(4)}/>`;

function bubble(content) {
  return `<path d="M-130 -52 Q-130 -64 -118 -64 L118 -64 Q130 -64 130 -52 L130 40 Q130 52 118 52 L52 52 L70 96 L18 52 L-118 52 Q-130 52 -130 40 Z" fill="#ffffff" ${stroke(4.5)}/>
    ${content}`;
}

const question = (window) => `
  <text x="-84" y="26" text-anchor="middle" font-family="'Comic Sans MS', 'Chalkboard SE', cursive" font-weight="700" font-size="82" fill="#e8322a" ${stroke(3)} paint-order="stroke">?</text>
  <g transform="translate(-16 -4)"><circle r="24" fill="#fff" ${stroke(3.5)}/><path d="M0 -14 V0 L10 8" fill="none" stroke="${COLORS.ink}" stroke-width="4" stroke-linecap="round"/></g>
  <text x="60" y="17" text-anchor="middle" font-family="'Comic Sans MS', 'Chalkboard SE', cursive" font-weight="700" font-size="44" fill="#1f3fbf">${window}</text>`;

/** A Windows 95 style dialog card. Origin at its top-left. */
function card(w, h, titleColor) {
  return `<rect x="0" y="0" width="${w}" height="${h}" fill="#d4d0c8" ${stroke(4)}/>
    <path d="M6 ${h - 6} V6 H${w - 6}" fill="none" stroke="#fff" stroke-width="3"/>
    <rect x="10" y="10" width="${w - 20}" height="34" fill="${titleColor}"/>
    <g transform="translate(${w - 46} 15)"><rect width="26" height="24" fill="#d4d0c8" ${stroke(2)}/><path d="M7 6 L19 18 M19 6 L7 18" stroke="${COLORS.ink}" stroke-width="3"/></g>
    <g transform="translate(${w - 78} 15)"><rect width="26" height="24" fill="#d4d0c8" ${stroke(2)}/><path d="M7 17 H19" stroke="${COLORS.ink}" stroke-width="3"/></g>
    <rect x="22" y="58" width="${w - 44}" height="${h - 80}" fill="#fffbea" ${stroke(3)}/>`;
}

// ---------------------------------------------------------------------------
// Scenes.

const CABLE = 'M842 318 C910 318 900 452 992 452';

const scenes = {
  logo: () => `
    <rect width="${W}" height="${H}" fill="url(#teal-check)"/>
    ${node('g-sp1', 230, 170, SPARKLE('#fff36b'), { shadow: 'hs4' })}
    ${node('g-sp2', 1050, 150, SPARKLE('#ffffff'), { shadow: 'hs4' })}
    ${node('g-sp3', 1110, 380, SPARKLE('#9ff0ff'), { shadow: 'hs4' })}
    ${node('g-sp4', 170, 410, SPARKLE('#ffffff'), { shadow: 'hs4' })}
    ${pizzaNode('gp', 640, 262, 300)}
    ${wordart(
      'g-title',
      640,
      596,
      [
        { text: 'Personal ', fill: 'url(#wa-gold)' },
        { text: 'MCP', fill: 'url(#wa-hot)', scale: 1.14 },
        { text: 'izza', fill: 'url(#wa-dim)' },
      ],
      { size: 86, arc: 34, width: 1060 },
    )}
    ${node(
      'g-url',
      640,
      668,
      `<rect x="-322" y="-26" width="644" height="50" fill="#fff" ${stroke(4)}/>
       <g transform="translate(-292 -1)"><circle r="15" fill="#46c2ff" ${stroke(3)}/><path d="M-15 0 H15 M0 -15 Q-9 0 0 15 Q9 0 0 -15" fill="none" stroke="${COLORS.ink}" stroke-width="2.5"/></g>
       <text x="20" y="9" text-anchor="middle" font-family="'Courier New', Courier, monospace" font-weight="700" font-size="27" fill="#1f3fbf">personal-mcpizza-jdt.sprites.app</text>`,
      { shadow: 'hs4' },
    )}`,

  desk: () => `
    <rect width="${W}" height="${H}" fill="url(#wallpaper)"/>
    <rect y="600" width="${W}" height="120" fill="url(#floor)"/>
    <path d="M0 600 H${W}" stroke="${COLORS.ink}" stroke-width="5"/>
    <g filter="url(#hs)">
      <rect x="470" y="484" width="560" height="26" fill="#b5743a" ${stroke(4.5)}/>
      <rect x="494" y="510" width="26" height="110" fill="#8f5726" ${stroke(4)}/>
      <rect x="980" y="510" width="26" height="110" fill="#8f5726" ${stroke(4)}/>
    </g>
    ${node('pc', 690, 352, COMPUTER, { shadow: 'hs' })}
    ${node('kb', 690, 488, KEYBOARD)}
    <path id="cable" d="${CABLE}" fill="none" stroke="${COLORS.ink}" stroke-width="8" stroke-linecap="round"/>
    <path d="${CABLE}" fill="none" stroke="#5a5a5a" stroke-width="3" stroke-linecap="round"/>
    ${node(
      'box',
      1100,
      410,
      `<path d="M-108 -46 L-92 -206 L92 -206 L108 -46 Z" fill="#c98f4a" ${stroke(4.5)}/>
       <path d="M-80 -186 L80 -186 L92 -66 L-92 -66 Z" fill="#dca663" stroke="#a8712f" stroke-width="3"/>
       <rect x="-112" y="-50" width="224" height="140" rx="4" fill="#dca663" ${stroke(4.5)}/>
       <rect x="-100" y="-40" width="200" height="120" fill="#e9bd7d" stroke="#a8712f" stroke-width="3"/>`,
      { shadow: 'hs' },
    )}
    ${pizzaNode('dp', 1100, 422, 160)}
    ${node('bulb', 1100, 126, LIGHTBULB, { shadow: 'hs4' })}
    ${node('plan-bug', 615, 308, BUG)}
    ${node('plan-coin', 690, 308, COIN)}
    ${node('plan-branch', 765, 308, BRANCH)}
    ${node('plan-a1', 652, 308, `<path d="M-8 -6 L4 0 L-8 6" fill="none" stroke="#9ff0ff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>`)}
    ${node('plan-a2', 727, 308, `<path d="M-8 -6 L4 0 L-8 6" fill="none" stroke="#9ff0ff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>`)}
    ${node('hourglass', 690, 374, HOURGLASS)}
    ${node('answer', 690, 334, CHART)}
    ${node('check', 800, 262, CHECK, { shadow: 'hs4' })}
    ${[0, 1, 2].map((i) => node(`pk${i}`, 0, 0, `<circle r="9" fill="#ffd23f" ${stroke(3)}/>`)).join('')}
    ${node('zap', 0, 0, `<circle r="16" fill="#fff36b" ${stroke(4)}/><circle r="7" fill="#fff"/>`)}
    ${node('bolt', 906, 392, BOLT, { shadow: 'hs4' })}
    ${node('me', 370, 470, person(), { shadow: 'hs' })}
    ${node('q1', 290, 250, bubble(question('24h')), { shadow: 'hs' })}
    ${node('q2', 290, 250, bubble(question('7d')), { shadow: 'hs' })}
    ${node('q3', 290, 250, bubble(question('30d')), { shadow: 'hs' })}
    ${caption('c-start', 'Starts with one tool.')}
    ${caption('c-again', 'Ask again.', 'wa-blue')}
    ${caption('c-next', 'Next time: one call.', 'wa-blue')}`,

  learn: () => `
    <rect width="${W}" height="${H}" fill="#ffcf3a"/>
    ${node(
      'rays',
      640,
      400,
      Array.from({ length: 18 }, (_, i) => `<path d="M0 0 L-90 -1100 L90 -1100 Z" fill="#ff9a1f" transform="rotate(${i * 20})"/>`).join(''),
    )}
    ${node('lburst', 690, 404, burst(262, 186, 18, '#ffffff'))}
    ${pizzaNode('lp', 640, 400, 380)}
    ${node('flash', 0, 0, `<circle r="60" fill="none" stroke="#fff" stroke-width="16"/>`)}
    ${node('l-sp1', 868, 196, SPARKLE('#ffffff'), { shadow: 'hs4' })}
    ${node('l-sp2', 418, 214, SPARKLE('#fff36b'), { shadow: 'hs4' })}
    ${node('l-sp3', 860, 560, SPARKLE('#9ff0ff'), { shadow: 'hs4' })}
    ${node('l-sp4', 400, 570, SPARKLE('#ffffff'), { shadow: 'hs4' })}
    ${node(
      'newb',
      1030,
      300,
      `${burst(112, 76, 14, '#e8322a')}
       <text y="17" text-anchor="middle" font-family="Impact, 'Arial Black', sans-serif" font-size="52" fill="#fff36b" ${stroke(3)} paint-order="stroke" transform="rotate(-12)">NEW!</text>`,
      { shadow: 'hs' },
    )}
    ${node(
      'tag',
      640,
      656,
      `<rect x="-282" y="-32" width="564" height="62" rx="10" fill="#fff36b" ${stroke(4.5)}/>
       <text y="11" text-anchor="middle" font-family="'Courier New', Courier, monospace" font-weight="700" font-size="31" fill="${COLORS.ink}">paid_customer_impact(hours)</text>`,
      { shadow: 'hs' },
    )}
    ${caption('c-learn', 'It learns a tool!', 'wa-hot')}`,

  two: () => `
    <rect width="${W}" height="${H}" fill="url(#teal-check)"/>
    ${node('card-f', 110, 168, card(500, 524, '#1f3fbf'), { shadow: 'hs' })}
    ${node('card-e', 670, 168, card(500, 524, '#7a1fd1'), { shadow: 'hs' })}
    ${pizzaNode('fp', 360, 336, 190)}
    ${pizzaNode('ep', 920, 336, 190)}
    ${node('lock-f', 462, 412, PADLOCK, { shadow: 'hs4' })}
    ${node('lock-e', 1022, 412, PADLOCK, { shadow: 'hs4' })}
    ${node('founder', 360, 568, `<g transform="scale(.78)">${person({ shirt: '#e8322a', extra: TIE, arm: false })}</g>`, { shadow: 'hs4' })}
    ${node('engineer', 920, 568, `<g transform="scale(.78)">${person({ shirt: '#2fa84f', extra: HARD_HAT, arm: false })}</g>`, { shadow: 'hs4' })}
    ${caption('c-yours', 'Your tools are yours.')}`,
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
  return `<defs>
    <filter id="hs" x="-30%" y="-30%" width="160%" height="160%" color-interpolation-filters="sRGB">
      <feOffset in="SourceAlpha" dx="7" dy="7" result="o"/>
      <feFlood flood-color="#000" flood-opacity=".85"/>
      <feComposite in2="o" operator="in" result="s"/>
      <feMerge><feMergeNode in="s"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
    <filter id="hs4" x="-30%" y="-30%" width="160%" height="160%" color-interpolation-filters="sRGB">
      <feOffset in="SourceAlpha" dx="4" dy="4" result="o"/>
      <feFlood flood-color="#000" flood-opacity=".85"/>
      <feComposite in2="o" operator="in" result="s"/>
      <feMerge><feMergeNode in="s"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
    <linearGradient id="wa-gold" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fffbb0"/><stop offset=".45" stop-color="#ffd000"/><stop offset="1" stop-color="#ff6a00"/>
    </linearGradient>
    <linearGradient id="wa-hot" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffe46b"/><stop offset=".5" stop-color="#ff7a1a"/><stop offset="1" stop-color="#d4161b"/>
    </linearGradient>
    <linearGradient id="wa-blue" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#b8fbff"/><stop offset=".5" stop-color="#3a8dff"/><stop offset="1" stop-color="#6a1fd1"/>
    </linearGradient>
    <linearGradient id="wa-dim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#f4f1e8"/><stop offset="1" stop-color="#9c978c"/>
    </linearGradient>
    <pattern id="teal-check" width="80" height="80" patternUnits="userSpaceOnUse">
      <rect width="80" height="80" fill="#008080"/><rect width="40" height="40" fill="#0b9090"/><rect x="40" y="40" width="40" height="40" fill="#0b9090"/>
    </pattern>
    <pattern id="wallpaper" width="60" height="60" patternUnits="userSpaceOnUse">
      <rect width="60" height="60" fill="#fdf0c4"/><path d="M30 18 L36 30 L30 42 L24 30 Z" fill="#f6dc96"/>
    </pattern>
    <pattern id="floor" width="80" height="80" patternUnits="userSpaceOnUse">
      <rect width="80" height="80" fill="#cf9f6c"/><rect width="40" height="40" fill="#b9854f"/><rect x="40" y="40" width="40" height="40" fill="#b9854f"/>
    </pattern>
    ${Object.keys(scenes)
      .map((s) => `<clipPath id="clip-${s}" clipPathUnits="userSpaceOnUse"><rect width="${W}" height="${H}"/></clipPath>`)
      .join('')}
  </defs>`;
}

// ---------------------------------------------------------------------------
// Mount.

const stage = document.getElementById('stage');
stage.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
  ${defs()}
  ${Object.entries(scenes)
    .map(([name, build]) => `<g id="scene-${name}" clip-path="url(#clip-${name})" display="none">${build()}</g>`)
    .join('')}
</svg>`;

const els = new Map();
for (const [id, base] of nodes) {
  if (!('x' in base)) continue;
  const outer = document.getElementById(id);
  els.set(id, { outer, inner: outer.firstElementChild, ...base, last: '' });
}
const cable = document.getElementById('cable');
const cableLength = cable.getTotalLength();

function put(id, { o = 1, tx = 0, ty = 0, s = 1, r = 0 } = {}) {
  const el = els.get(id);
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

function glow(id, i, amount) {
  const g = document.getElementById(`${id}-g${i}`);
  const v = clamp(amount).toFixed(3);
  if (g.getAttribute('opacity') !== v) g.setAttribute('opacity', v);
}

function lit(id, t, plan) {
  for (let i = 0; i < SLICES; i++) {
    if (i in plan) light(id, i, t, plan[i]);
    else put(`${id}-l${i}`, { o: 0 });
  }
}

const pulse = (t, speed = 1) => 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * speed);

// ---------------------------------------------------------------------------
// The script.

function renderLogo(t) {
  const second = t >= 30;
  const t0 = second ? 32.25 : 0;
  show('gp', t, { at: t0, dur: 0.9, from: 'spin' });
  lit('gp', t, second ? { 0: -Infinity, 1: 33.5 } : { 0: -Infinity });
  glow('gp', 1, second ? 0.7 * (1 - prog(t, 33.6, 0.8)) : 0);
  show('g-title', t, { at: t0 + 0.85, dur: 0.9, from: 'drop' });
  show('g-url', t, second ? { at: 34.2, dur: 0.6, from: 'bottom' } : { at: Infinity });
  ['g-sp1', 'g-sp2', 'g-sp3', 'g-sp4'].forEach((id, k) => {
    const at = t0 + 1.6 + k * 0.25;
    const w = windows(t, { at, dur: 0.4 });
    put(id, { ...w, s: (w.s ?? 1) * (0.75 + 0.35 * pulse(t + k * 0.3, 0.7)), r: t * 40 + k * 20 });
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

  const bob = Math.sin(t * 2.4) * 3;
  put('me', { ty: bob });
  put('pc', {});
  put('kb', {});
  show('q1', t, { at: 5.9, dur: 0.45, until: 10.25 });
  show('q2', t, { at: 10.9, dur: 0.45, until: 15.6 });
  show('q3', t, { at: 22.5, dur: 0.45 });

  // The one tool plans its reads: slow, with an hourglass.
  const plan = PLANS.find(([a, b]) => t >= a && t < b);
  ['plan-bug', 'plan-coin', 'plan-branch'].forEach((id, k) => {
    show(id, t, PLANS.map(([a, b]) => ({ at: a + k * 0.45, until: b - 0.15, dur: 0.35, outDur: 0.15 })));
  });
  ['plan-a1', 'plan-a2'].forEach((id, k) => {
    const w = windows(t, PLANS.map(([a, b]) => ({ at: a + 0.3 + k * 0.45, until: b - 0.15, dur: 0.2, outDur: 0.15, from: 'fade' })));
    put(id, { ...w, tx: Math.sin(t * 8) * 3 });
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
    if (!plan) {
      put(`pk${k}`, { o: 0 });
      continue;
    }
    const since = t - plan[0] - 0.3 - k * 0.35;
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
  glow('dp', 0, plan ? 0.15 + 0.4 * pulse(t, 2.2) : 0);
  const zapActive = t >= 22.95 && t < 23.6;
  glow('dp', 1, zapActive ? 0.6 : t >= 23.6 && t < 24.2 ? 0.6 * (1 - prog(t, 23.6, 0.6)) : 0);

  // Second time round, the server notices: a wiggle and a lightbulb.
  const wiggle = t >= 13.95 && t < 14.6 ? Math.sin((t - 13.95) * 40) * 6 * (1 - prog(t, 13.95, 0.65)) : 0;
  put('box', { r: wiggle * 0.4 });
  put('dp', { r: wiggle });
  {
    const w = windows(t, { at: 14.05, dur: 0.5, until: 15.6 });
    put('bulb', { ...w, s: (w.s ?? 1) * (1 + 0.06 * pulse(t, 2)) });
  }

  // Next time: a single call, straight there and back.
  if (t >= 22.95 && t < 23.45) {
    const f = prog(t, 22.95, 0.25);
    const back = t >= 23.2 ? 1 - prog(t, 23.2, 0.25) : f;
    const pt = cable.getPointAtLength(easeInOut(back) * cableLength);
    put('zap', { tx: pt.x, ty: pt.y, s: 1.1 });
  } else put('zap', { o: 0 });
  {
    const w = windows(t, { at: 23.0, dur: 0.4 });
    put('bolt', { ...w, r: Math.sin(t * 9) * 4 });
  }
}

function renderLearn(t) {
  show('c-learn', t, { at: 15.6, dur: 0.6, from: 'top' });
  put('rays', { r: t * 9 });
  const shake = t >= 16.0 && t < 16.7 ? Math.sin(t * 55) * 2.5 * prog(t, 16, 0.7) : 0;
  put('lp', { tx: shake, r: shake * 0.6 });
  lit('lp', t, { 0: -Infinity, 1: 16.7 });
  glow('lp', 1, t < 16.7 ? 0 : Math.max(0.7 * (1 - prog(t, 16.75, 1.0)), 0.3 * pulse(t, 1.2)));
  {
    const w = windows(t, { at: 16.7, dur: 0.5 });
    put('lburst', { ...w, r: t * -6, s: (w.s ?? 1) * (1 + 0.04 * pulse(t, 1.4)) });
  }
  {
    // A shockwave ring from the new slice.
    const p = prog(t, 16.72, 0.6);
    const cx = 640 + Math.cos((-22.5 * Math.PI) / 180) * 95;
    const cy = 400 + Math.sin((-22.5 * Math.PI) / 180) * 95;
    put('flash', p > 0 && p < 1 ? { tx: cx, ty: cy, s: 0.3 + p * 3.2, o: 1 - p } : { o: 0 });
  }
  ['l-sp1', 'l-sp2', 'l-sp3', 'l-sp4'].forEach((id, k) => {
    const w = windows(t, { at: 16.85 + k * 0.12, dur: 0.4 });
    put(id, { ...w, s: (w.s ?? 1) * (0.7 + 0.45 * pulse(t + k * 0.21, 1.1)), r: t * 50 });
  });
  {
    const w = windows(t, { at: 17.05, dur: 0.5 });
    put('newb', { ...w, r: Math.sin(t * 3) * 6, s: (w.s ?? 1) * (1 + 0.05 * pulse(t, 1.6)) });
  }
  show('tag', t, { at: 17.8, dur: 0.6, from: 'bottom' });
}

function renderTwo(t) {
  show('c-yours', t, { at: 27.0, dur: 0.6, from: 'top' });
  show('card-f', t, { at: 27.25, dur: 0.6, from: 'left' });
  show('card-e', t, { at: 27.45, dur: 0.6, from: 'right' });
  show('founder', t, { at: 27.95, dur: 0.8, from: 'drop' });
  show('engineer', t, { at: 28.1, dur: 0.8, from: 'drop' });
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
