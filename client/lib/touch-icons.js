// Custom 16x16 pixel-art SVG icons for Daggerfall World mobile touch controls.
// Hand-authored on an integer 16x16 grid with shape-rendering="crispEdges" in the
// 1996 Daggerfall DOS palette (forged iron, bright steel, oxidized verdigris, crimson, parchment).
// Pure DOM-free helpers so every sprite is unit-testable in Node.

const SVG_NS = 'http://www.w3.org/2000/svg';

export const PIXEL_PALETTE = Object.freeze({
  k: '#090b0d', // ink outline
  w: '#f0f4f8', // bright steel / specular
  s: '#bcc5d0', // light steel
  m: '#7c8694', // mid iron
  d: '#444b55', // dark iron
  v: '#a4dadb', // bright verdigris
  t: '#5fa3a5', // oxidized verdigris
  c: '#286468', // deep teal shadow
  b: '#5287dc', // arcane cobalt
  r: '#d65c5c', // crimson highlight
  R: '#8a2727', // crimson shadow
  p: '#e5dbc0', // parchment light
  P: '#b4a581', // parchment shade
  l: '#9b784d', // saddle leather
  L: '#5c4226', // dark leather
  g: '#dfc06e', // aged brass
});

// Each sprite is exactly 16 rows x 16 columns.
export const TOUCH_ICON_GRIDS = Object.freeze({
  // Crossed steel broadswords with crimson pommels & iron crossguards
  attack: Object.freeze([
    '.kk..........kk.',
    'kwsk........ksdk',
    'kwwsk......kssmk',
    '.kwwsk....kssmk.',
    '..kwwsk..kssmk..',
    '...kwwskkssmk...',
    '....kwwsssmk....',
    '.....kwssmk.....',
    '....ksswwsmk....',
    '..kkssmk.kwwskk.',
    '.kggmk....kmggk.',
    '..kggk....kggk..',
    '.klLk......kLlk.',
    'krRk........kRrk',
    'kRk..........kRk',
    '.k............k.',
  ]),

  // Armored iron gauntlet / open hand (classic Daggerfall "Activate" verb)
  use: Object.freeze([
    '......kk.kk.....',
    '....kkwkkwk.kk..',
    '...kwskwskwkwk..',
    '...ksmksmksmkk..',
    '.kk.ksmksmksmk..',
    'kwk.ksssssssmk..',
    'ksk.kssvvvssmk..',
    '.kskkssvtvssmk..',
    '..kskssvvvssmk..',
    '...kssssssssmk..',
    '...kmmmmmmmmmk..',
    '....kddddddddk..',
    '....kggggggggk..',
    '....kdmmdmmmdk..',
    '....kddddddddk..',
    '.....kkkkkkkk...',
  ]),

  // Arcane frost-verdigris rune burst
  cast: Object.freeze([
    '.......kk.......',
    '......kvvk......',
    '......kwwk......',
    '..kk..kvvk..kk..',
    '.kbbk.kttk.kbbk.',
    '..kbtkkwwkktbk..',
    '...ktvwwwwvtk...',
    'kkkktwwwwwwtkkkk',
    'kvtwwwwwwwwwwtvk',
    'kkkktwwwwwwtkkkk',
    '...ktvwwwwvtk...',
    '..kbtkkwwkktbk..',
    '.kbbk.kttk.kbbk.',
    '..kk..kvvk..kk..',
    '......kttk......',
    '.......kk.......',
  ]),

  // Winged steel boot / leap glyph
  jump: Object.freeze([
    '.......kk.......',
    '......kvvk......',
    '.....kvwwvk.....',
    '....kvvttvvk....',
    '...kk..kk..kk...',
    '....kwwkkwwk....',
    '...kwsskksswk...',
    '..kwsmmkkmmk....',
    '....kkllllk.....',
    '.....klLLlk.....',
    '.....klLLlk.....',
    '....kllLLllkk...',
    '...kllLLLLlllk..',
    '...kLLLLLLLLLk..',
    '...kdddddddddk..',
    '....kkkkkkkkk...',
  ]),

  // Hooded shadow stealth cloak & watchful verdigris eye
  crouch: Object.freeze([
    '.....kkkkkk.....',
    '...kkddddddkk...',
    '..kddmmmmmmddk..',
    '.kdmddddddddmdk.',
    '.kmdkkkkkkkkdmk.',
    '.kdkkkkkkkkkkdk.',
    '.kdkkttvvttkkdk.',
    '.kdkkvwwwwvkkdk.',
    '.kdkkttvvttkkdk.',
    '..kdkkkkkkkkdk..',
    '..kdmmmmmmmmddk.',
    '.kdmmddddddmmdk.',
    '.kdmddddddddmdk.',
    '.kddddddddddddk.',
    '..kkkkkkkkkkkk..',
    '................',
  ]),

  // Bound leather quest journal with parchment pages & brass clasp
  journal: Object.freeze([
    '...kkkkkkkkkk...',
    '..kRRrrrrrrrrk..',
    '..kRrkpppppppk..',
    '..kRrkpppppppk..',
    '..kRRkkkkkkkkk..',
    '..kRrrrrrrrrrk..',
    '..kRrrgggggrrk..',
    '..kRrrgvvggrrk..',
    '..kRrrgggggrrk..',
    '..kRrrrrrrrrrk..',
    '..kRrrrrrrrrrk..',
    '..kRRrrrrrrrrk..',
    '..kRRrrrrrrrrk..',
    '..kRrkpppppppk..',
    '..kRRkkkkkkkkk..',
    '...kkkkkkkkkk...',
  ]),

  // Folded parchment Iliac map with verdigris compass star
  map: Object.freeze([
    '..kkkk....kkkk..',
    '.kppppkkkkppppk.',
    '.kpPPpkpppkpPPk.',
    '.kppPpkpppkpppk.',
    '.kppPpkvvpkpppk.',
    '.kppPkvwwvkpppk.',
    '.kppPpkvvpkpppk.',
    '.kppPpkttpkpppk.',
    '.kppPpkpppkpppk.',
    '.kppPpkpppkpPPk.',
    '.kppPpkpppkpPPk.',
    '.kpPPpkpPpkpppk.',
    '.kppppkkkkppppk.',
    '..kkkk....kkkk..',
    '................',
    '................',
  ]),

  // Buckled leather adventurer's pack / satchel
  inventory: Object.freeze([
    '.....kkkkkk.....',
    '....kllllllk....',
    '....klkkkkll....',
    '..kkkllllllkkk..',
    '.kllllllllllllk.',
    '.kllLLLLLLLLllk.',
    '.klllgggggglllk.',
    '.klllgkddkglllk.',
    '.klllgggggglllk.',
    '.kllLLLLLLLLllk.',
    '.kllllllllllllk.',
    '.kllLLllllLLllk.',
    '.kllLLllllLLllk.',
    '.kLLLLLLLLLLLLk.',
    '..kkkkkkkkkkkk..',
    '................',
  ]),

  // Crescent moon & stars (Rest / Camp)
  rest: Object.freeze([
    '......kkkk......',
    '....kkvvvvkk....',
    '...kvvwwwwvk....',
    '..kvwwvvkkk.....',
    '..kvwwvk....kk..',
    '.kvvwwvk...kvvk.',
    '.kvvwwvk....kk..',
    '.kvvwwvk........',
    '.kvvwwvk...kk...',
    '..kvwwvk..kwwk..',
    '..kvwwvvkk.kk...',
    '...kvvwwwwvk....',
    '....kkvvvvkk....',
    '......kkkk......',
    '................',
    '................',
  ]),

  // Forged 8-tooth iron cogwheel (Touch Settings)
  settings: Object.freeze([
    '......kkkk......',
    '......kssk......',
    '..kk..kmmk..kk..',
    '.ksskksmmskksdk.',
    '.ksmmssssssmmmk.',
    '..ksmmkkkkmmmk..',
    'kkksmk....kmskkk',
    'ksmsmk.vv.kmsmdk',
    'ksmsmk.vv.kmsmdk',
    'kkksmk....kmskkk',
    '..ksmmkkkkmmmk..',
    '.ksmmmmmmmmmmdk.',
    '.kddkkdmmdkkddk.',
    '..kk..kddk..kk..',
    '......kddk......',
    '......kkkk......',
  ]),

  // Sprint lightning / winged bolt
  sprint: Object.freeze([
    '........kkkk....',
    '.......kvwwk....',
    '......kvwwk.....',
    '.....kvwwk......',
    '....kvwwk.......',
    '...kvwwwwkkkk...',
    '..kvwwwwwwwvk...',
    '..kkkttvwwvk....',
    '......kvwwk.....',
    '.....kvwwk......',
    '....kvwwk.......',
    '...kvwwk........',
    '..kvttk.........',
    '..kkkk..........',
    '................',
    '................',
  ]),
});

/**
 * Compile a 16x16 pixel grid into minimal horizontal run-length `<rect>` descriptors.
 * Merging adjacent identical-color pixels keeps the DOM crisp and lightweight.
 */
export function compileIconRects(name) {
  const grid = TOUCH_ICON_GRIDS[name];
  if (!grid) return [];
  const rects = [];
  for (let y = 0; y < grid.length; y++) {
    const row = grid[y];
    let x = 0;
    while (x < row.length) {
      const ch = row[x];
      const fill = PIXEL_PALETTE[ch];
      if (!fill) { x++; continue; }
      let w = 1;
      while (x + w < row.length && row[x + w] === ch) w++;
      rects.push({ x, y, width: w, height: 1, fill });
      x += w;
    }
  }
  return rects;
}

/** Pure SVG markup string (DOM-free, unit-testable in Node). */
export function renderPixelIconMarkup(name, { size = 16, className = 'touch-px-icon' } = {}) {
  const rects = compileIconRects(name);
  const body = rects
    .map((r) => `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" fill="${r.fill}"/>`)
    .join('');
  return `<svg xmlns="${SVG_NS}" viewBox="0 0 16 16" width="${size}" height="${size}" class="${className}" shape-rendering="crispEdges" aria-hidden="true" focusable="false">${body}</svg>`;
}

/** Build a real SVG DOM node for the browser without innerHTML. */
export function createPixelIcon(name, { size = 16, className = 'touch-px-icon' } = {}) {
  if (typeof document === 'undefined') return null;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('class', className);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const r of compileIconRects(name)) {
    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', String(r.x));
    rect.setAttribute('y', String(r.y));
    rect.setAttribute('width', String(r.width));
    rect.setAttribute('height', String(r.height));
    rect.setAttribute('fill', r.fill);
    svg.appendChild(rect);
  }
  return svg;
}
