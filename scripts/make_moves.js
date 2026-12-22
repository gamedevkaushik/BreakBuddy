'use strict';

/*
 * Draws the picture of every movement in src/content.js into assets/moves/<id>.svg: `npm run moves`.
 *
 * Each drawing is a stick figure in two poses, A and B. The picture is pose B (the stretch itself) and moves between
 * the two with a CSS animation, which stops for people who prefer reduced motion, and with #still after the address. The figure is light, for the dark
 * pop-up and full-screen break; other pages show it on a dark tile.
 */

const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'assets', 'moves');
const BODY = '#eef1f6';
const FAR = '#8b95a7'; // the arm or leg further away
const HOT = '#ffb454'; // the part that moves or stretches
const PROP = '#566074'; // chair, desk, wall, floor

const pts = (p) => (typeof p === 'string' ? p : `M${p.map((q) => q.join(' ')).join('L')}`);

/** A line through the points, or a path; b is pose B when it moves. */
const line = (a, b = a, color = BODY, w = 7) => ({ a: pts(a), b: pts(b), color, w });
const hot = (a, b, w) => line(a, b, HOT, w);
const far = (a, b, w) => line(a, b, FAR, w);
const prop = (a, b, w = 4) => line(a, b, PROP, w);
const torso = (a, b) => line(a, b, BODY, 14);
const circle = (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
const head = (a, b = a, r = 10) => ({ a: circle(...a, r), b: circle(...b, r), fill: BODY });
const dot = (a, b = a, r = 3, fill = '#1f2430') => ({ a: circle(...a, r), b: circle(...b, r), fill });
/** A curved arrow: the path, then its point at (x, y), turned `deg` (0 = pointing right). */
const arrow = (d, x, y, deg) => ({ a: d, b: d, color: HOT, w: 3, tip: [x, y, deg] });
const floor = prop([[8, 115], [112, 115]], undefined, 3);
const chair = [prop([[34, 82], [62, 82]]), prop([[34, 82], [31, 48]]), prop([[48, 82], [48, 108]]), prop([[38, 112], [58, 112]])];

// Standing, seen from the front, and its parts.
const HEAD = [60, 20];
const TORSO = [[60, 40], [60, 64]];
const ARM_L = [[50, 38], [45, 54], [43, 69]];
const ARM_R = [[70, 38], [75, 54], [77, 69]];
const LEG_L = [[56, 68], [55, 90], [53, 111]];
const LEG_R = [[64, 68], [65, 90], [67, 111]];
const legs = [line(LEG_L), line(LEG_R)];
// Head and shoulders, close up.
const SHOULDERS = 'M20 112Q22 84 48 80L72 80Q98 84 100 112';
const neck = line([[60, 66], [60, 82]], undefined, BODY, 14);

const DRAWINGS = {
  'neck-tilt': [
    line(SHOULDERS, undefined, BODY, 9), line([[60, 70], [60, 82]], undefined, BODY, 14),
    { a: circle(60, 44, 21), b: circle(77, 49, 21), fill: BODY },
    arrow('M44 12Q66 4 86 14', 90, 17, 35),
  ],
  'chin-tucks': [
    line('M30 114Q32 84 56 80Q78 84 80 114', undefined, BODY, 9), line([[58, 66], [56, 82]], [[54, 66], [56, 82]], BODY, 14),
    { a: circle(70, 42, 21), b: circle(56, 42, 21), fill: BODY },
    line([[90, 42], [95, 47], [89, 50]], [[76, 42], [81, 47], [75, 50]], BODY, 5),
    arrow('M112 34L98 34', 96, 34, 180),
  ],
  'shoulder-rolls': [
    { a: circle(60, 38, 19), b: circle(60, 38, 19), fill: BODY }, neck,
    hot('M20 112Q22 88 48 84L72 84Q98 88 100 112', 'M20 112Q20 74 48 78L72 78Q100 74 100 112', 9),
    arrow('M8 56A11 11 0 1 1 20 65', 19, 65, 185), arrow('M112 56A11 11 0 1 0 100 65', 101, 65, 355),
  ],
  'shoulder-squeeze': [
    head([60, 20], undefined, 13), line([[60, 34], [60, 44]], undefined, BODY, 9),
    line('M34 54Q36 46 60 46Q84 46 86 54L80 108L40 108Z', undefined, BODY, 6),
    line([[33, 54], [22, 78], [34, 96]], [[33, 54], [16, 74], [30, 90]]), line([[87, 54], [98, 78], [86, 96]], [[87, 54], [104, 74], [90, 90]]),
    hot([[44, 60], [47, 82]], [[53, 60], [55, 82]], 8), hot([[76, 60], [73, 82]], [[67, 60], [65, 82]], 8),
  ],
  'self-hug': [
    head([60, 24], [60, 28], 14), line([[60, 40], [60, 48]], undefined, BODY, 9),
    line('M34 58Q36 50 60 50Q84 50 86 58L80 112L40 112Z', undefined, BODY, 6),
    hot([[34, 58], [16, 74], [14, 94]], [[34, 58], [38, 84], [84, 68]], 8), hot([[86, 58], [104, 74], [106, 94]], [[86, 58], [82, 84], [36, 68]], 8),
  ],
  'chest-open': [
    floor, far([[58, 68], [54, 90], [50, 111], [57, 111]]), line([[60, 68], [62, 90], [60, 111], [68, 111]]),
    torso([[60, 41], [60, 64]], [[64, 41], [60, 64]]), head([62, 20], [64, 19]),
    hot([[60, 40], [50, 54], [46, 68]], [[62, 40], [46, 50], [30, 58]]),
    arrow('M84 52L96 46', 98, 45, 334),
  ],
  'wall-chest': [
    floor, prop([[100, 8], [100, 115]], undefined, 6),
    line([[52, 68], [50, 90], [46, 111]], [[48, 68], [48, 90], [46, 111]]), line([[60, 68], [66, 90], [70, 111]], [[56, 68], [64, 90], [70, 111]]),
    torso([[58, 41], [56, 64]], [[50, 41], [52, 64]]), head([60, 20], [48, 20]),
    line([[49, 40], [44, 55], [43, 69]], [[41, 41], [35, 55], [34, 69]]),
    hot([[68, 40], [92, 44], [92, 22]], [[60, 40], [92, 44], [92, 22]]),
  ],
  'standing-twist': [
    floor, ...legs, torso(TORSO), head(HEAD),
    hot([[51, 40], [38, 52], [58, 52]], [[51, 40], [32, 46], [14, 44]]), hot([[69, 40], [82, 52], [62, 52]], [[69, 40], [56, 50], [34, 50]]),
    arrow('M88 66Q100 76 60 80Q28 78 30 68', 30, 66, 275),
  ],
  'seated-twist': [
    ...chair, far([[52, 72], [80, 76], [80, 108], [88, 108]]), line([[48, 74], [74, 74], [74, 108], [82, 108]]),
    torso([[48, 70], [50, 46]]), head([52, 24], [47, 24]),
    hot([[50, 44], [62, 58], [74, 70]], [[52, 44], [68, 54], [80, 70]]), hot([[48, 44], [42, 58], [54, 66]], [[46, 44], [32, 54], [28, 68]]),
    arrow('M74 14Q54 2 32 12', 29, 14, 145),
  ],
  'cat-cow': [
    floor, far([[84, 66], [86, 88], [88, 110]]), far([[40, 70], [42, 108], [24, 111]]),
    line([[82, 66], [82, 88], [82, 110]]), line([[36, 70], [36, 108], [16, 111]]),
    hot('M36 68Q60 80 84 64', 'M36 68Q60 32 84 64', 13), head([102, 52], [102, 74]),
    arrow('M60 40L60 26', 60, 24, 270),
  ],
  'lie-back': [
    floor, far([[70, 100], [88, 76], [98, 108]]), line([[66, 102], [82, 72], [90, 108], [98, 108]]),
    line('M34 102Q50 102 66 102', 'M34 102Q48 94 66 102', BODY, 14), head([18, 98]),
    hot([[40, 102], [48, 110], [62, 110]]),
    arrow('M44 78Q48 72 44 66Q40 60 44 54', 44, 52, 290), arrow('M56 78Q60 72 56 66Q52 60 56 54', 56, 52, 290),
  ],
  'hip-flexor': [
    floor, torso([[50, 39], [50, 62]], [[60, 40], [58, 64]]), head([51, 18], [62, 19]),
    line([[50, 66], [76, 74], [78, 111], [87, 111]], [[58, 68], [84, 76], [78, 111], [87, 111]]),
    hot([[50, 66], [36, 90], [16, 110]], [[58, 68], [38, 92], [16, 110]]),
    line([[50, 40], [60, 54], [54, 64]], [[60, 40], [70, 54], [64, 66]]),
    arrow('M26 60L40 62', 42, 62, 8),
  ],
  'hip-circles': [
    floor, line([[52, 68], [54, 90], [48, 111]], [[62, 68], [58, 90], [48, 111]]), line([[60, 68], [64, 90], [72, 111]], [[70, 68], [70, 90], [72, 111]]),
    hot([[60, 40], [56, 64]], [[60, 40], [66, 64]], 14), head(HEAD),
    line([[51, 39], [32, 50], [46, 64]], [[51, 39], [38, 54], [56, 64]]), line([[69, 39], [82, 54], [66, 64]], [[69, 39], [90, 50], [76, 64]]),
    arrow('M96 70Q92 84 60 84Q26 84 22 72', 22, 69, 280),
  ],
  'figure-four': [
    prop([[36, 80], [84, 80]]), prop([[40, 80], [40, 112]]), prop([[80, 80], [80, 112]]),
    torso([[60, 46], [60, 70]], [[60, 52], [60, 70]]), head([60, 25], [60, 32]),
    line([[54, 74], [50, 82], [50, 112]]), hot([[66, 74], [94, 70], [48, 76]], undefined, 8),
    line([[51, 45], [42, 58], [50, 70]], [[51, 51], [40, 62], [50, 72]]), line([[69, 45], [80, 56], [86, 66]], [[69, 51], [84, 58], [90, 68]]),
    arrow('M98 32L98 46', 98, 48, 90),
  ],
  'thigh-stretch': [
    floor, prop([[84, 62], [114, 62]], undefined, 6), prop([[104, 64], [104, 114]]),
    far([[60, 40], [76, 52], [90, 58]]), line([[62, 68], [62, 90], [62, 111], [70, 111]]),
    torso([[60, 41], [60, 64]]), head([62, 20]),
    hot([[58, 68], [62, 90], [44, 108]], [[58, 68], [56, 92], [40, 74]]), line([[58, 40], [48, 54], [46, 68]], [[58, 40], [44, 54], [40, 70]]),
  ],
  squats: [
    floor, prop([[22, 90], [46, 90]]), prop([[22, 90], [20, 60]]), prop([[34, 90], [34, 112]]),
    torso([[60, 41], [60, 64]], [[54, 56], [44, 78]]), head([62, 20], [60, 36]),
    hot([[60, 68], [62, 90], [60, 111], [69, 111]], [[44, 82], [70, 84], [62, 111], [71, 111]]),
    line([[60, 40], [62, 55], [66, 69]], [[54, 54], [72, 58], [90, 56]]),
  ],
  march: [
    floor, torso([[60, 41], [60, 64]]), head([62, 20]),
    far([[60, 68], [84, 70], [80, 92], [88, 93]], [[60, 68], [58, 90], [54, 111], [62, 111]]),
    hot([[60, 68], [62, 90], [60, 111], [68, 111]], [[60, 68], [86, 68], [82, 91], [90, 92]]),
    far([[60, 40], [50, 54], [58, 66]], [[60, 40], [66, 56], [80, 46]]), line([[60, 40], [66, 56], [80, 46]], [[60, 40], [48, 52], [52, 68]]),
  ],
  'calf-raises': [
    floor, torso([[60, 43], [60, 66]], [[60, 33], [60, 56]]), head([62, 22], [62, 12]),
    line([[60, 70], [60, 90], [58, 111]], [[60, 60], [60, 80], [58, 98]]), hot([[58, 111], [72, 111]], [[58, 98], [72, 111]]),
    line([[60, 42], [62, 57], [66, 71]], [[60, 32], [62, 47], [66, 61]]),
    arrow('M34 100L34 78', 34, 76, 270),
  ],
  hamstrings: [
    ...chair, far([[52, 74], [72, 76], [70, 110], [78, 110]]), hot([[48, 74], [76, 90], [102, 108], [108, 98]]),
    torso([[46, 70], [48, 46]], [[48, 70], [66, 52]]), head([50, 24], [82, 40]),
    line([[48, 45], [58, 58], [68, 70]], [[66, 52], [80, 68], [96, 88]]),
  ],
  'feet-up': [
    ...chair, prop([[88, 84], [114, 84]]), prop([[92, 84], [92, 112]]), prop([[110, 84], [110, 112]]),
    hot([[50, 74], [76, 74], [76, 108], [84, 108]], [[50, 74], [78, 72], [104, 76], [106, 66]]),
    torso([[48, 70], [46, 46]]), head([46, 24]), line([[48, 45], [52, 60], [64, 66]]),
  ],
  'ankle-circles': [
    line([[4, 40], [44, 54], [72, 80]], undefined, BODY, 13), hot([[70, 80], [90, 60]], [[70, 80], [97, 90]], 12),
    arrow('M92 40A34 34 0 0 1 100 106', 98, 107, 155),
  ],
  'foot-roll': [
    floor, prop(circle(48, 101, 11), circle(74, 101, 11)),
    line([[44, 4], [44, 40], [36, 78]], [[44, 4], [48, 40], [48, 78]], BODY, 13), hot([[36, 80], [74, 84]], [[48, 80], [86, 84]], 12),
    arrow('M22 100L10 100', 8, 100, 180), arrow('M98 100L108 100', 110, 100, 0),
  ],
  'toe-spread': [
    line('M44 108Q32 74 36 52Q58 40 82 50Q82 76 72 108Q58 118 44 108Z', undefined, BODY, 7),
    hot([[40, 42], [38, 28]], [[36, 42], [26, 28]], 11), hot([[52, 37], [52, 25]], [[50, 36], [46, 20]], 8), hot([[62, 36], [62, 25]], [[62, 35], [63, 19]], 8),
    hot([[71, 38], [71, 28]], [[74, 38], [81, 23]], 8), hot([[79, 43], [80, 34]], [[84, 43], [97, 32]], 8),
  ],
  'wrist-stretch': [
    line([[4, 84], [66, 76]], undefined, BODY, 13), hot([[66, 76], [104, 74]], [[66, 76], [76, 38]], 11),
    far([[116, 112], [112, 92], [104, 82]], [[116, 112], [104, 70], [84, 40]], 9),
    arrow('M108 48Q104 28 88 20', 86, 19, 210),
  ],
  fists: [
    line([[60, 114], [60, 92]], undefined, BODY, 15), line(circle(60, 74, 15), undefined, BODY, 9),
    hot([[42, 68], [44, 62], [50, 66]], [[42, 72], [28, 64], [16, 52]], 8), hot([[49, 58], [48, 52], [52, 58]], [[48, 58], [40, 40], [34, 20]], 8),
    hot([[57, 55], [57, 49], [60, 55]], [[58, 55], [57, 34], [56, 12]], 8), hot([[66, 56], [67, 50], [69, 56]], [[68, 56], [74, 36], [79, 16]], 8),
    hot([[74, 60], [77, 55], [77, 62]], [[76, 62], [88, 46], [98, 30]], 8),
  ],
  palming: [
    line(SHOULDERS, undefined, BODY, 9), neck, { a: circle(60, 42, 24), b: circle(60, 42, 24), fill: BODY },
    dot([51, 40]), dot([69, 40]),
    hot([[18, 112], [22, 92], [54, 88]], [[14, 108], [14, 72], [49, 40]], 10), hot([[102, 112], [98, 92], [66, 88]], [[106, 108], [106, 72], [71, 40]], 10),
  ],
  'near-far': [
    line('M4 114Q6 86 24 82Q42 86 44 114', undefined, BODY, 8), { a: circle(26, 52, 19), b: circle(26, 52, 19), fill: BODY }, dot([36, 48]),
    line([[58, 114], [62, 86], [62, 74]], undefined, BODY, 9), line([[62, 76], [62, 60]], undefined, BODY, 7),
    prop([[82, 74], [97, 40], [112, 74]]), prop([[82, 74], [112, 74]]), prop([[97, 74], [97, 90]]),
    hot([[46, 48], [56, 54]], [[46, 48], [84, 42]], 3),
  ],
  refill: [
    prop([[66, 6], [90, 6], [90, 20]], undefined, 8), prop([[52, 6], [66, 6]], undefined, 8),
    line('M72 44L72 106Q72 112 78 112L102 112Q108 112 108 106L108 44', undefined, BODY, 6),
    { a: 'M77 100L103 100L103 107L77 107Z', b: 'M77 60L103 60L103 107L77 107Z', fill: '#58a6ff' },
    line([[90, 28], [90, 98]], [[90, 28], [90, 58]], '#58a6ff', 5),
    head([28, 32], undefined, 9), torso([[28, 51], [28, 70]]), line([[28, 74], [38, 92], [34, 112]], [[28, 74], [20, 92], [12, 112]]),
    far([[28, 74], [20, 92], [12, 112]], [[28, 74], [38, 92], [34, 112]]), line([[28, 50], [42, 62], [62, 62]]),
  ],
  walk: [
    prop('M8 115L30 115M42 115L64 115M76 115L98 115', undefined, 3), torso([[60, 41], [58, 64]]), head([63, 20]),
    far([[58, 68], [76, 86], [84, 108], [91, 105]], [[58, 68], [52, 90], [32, 106], [36, 112]]),
    hot([[58, 68], [52, 90], [32, 106], [36, 112]], [[58, 68], [76, 86], [84, 108], [91, 105]]),
    far([[60, 40], [46, 52], [40, 66]], [[60, 40], [68, 56], [84, 58]]), line([[60, 40], [68, 56], [84, 58]], [[60, 40], [46, 52], [40, 66]]),
  ],
  // Not a movement of its own: the 20-20-20 eye break.
  'look-far': [
    line('M2 114Q4 86 24 82Q44 86 46 114', undefined, BODY, 8), { a: circle(26, 50, 20), b: circle(26, 50, 20), fill: BODY }, dot([37, 46]),
    prop('M68 18L114 18L114 86L68 86Z', undefined, 5), prop('M82 70L92 44L102 70Z'), prop([[92, 70], [92, 80]]),
    hot([[50, 46], [56, 46]], [[50, 46], [84, 50]], 3), arrow('M50 102L100 102', 103, 102, 0),
  ],
};

function svg(id) {
  const keyframes = [];
  const shapes = DRAWINGS[id].map((p, i) => {
    const moves = p.a !== p.b;
    if (moves) keyframes.push(`@keyframes k${i}{0%,12%,100%{d:path("${p.a}")}45%,80%{d:path("${p.b}")}}#p${i}{animation:k${i} 4s ease-in-out infinite}`);
    const paint = p.fill ? `fill="${p.fill}"` : `stroke="${p.color}" stroke-width="${p.w}"`;
    const tip = p.tip ? `<path d="M-5 -5L2 0L-5 5" stroke="${p.color}" stroke-width="${p.w}" transform="translate(${p.tip[0]} ${p.tip[1]}) rotate(${p.tip[2]})"/>` : '';
    return `<path${moves ? ` id="p${i}"` : ''} d="${p.b}" ${paint}/>${tip}`;
  });
  const style = keyframes.length ? `<style>${keyframes.join('')}@media(prefers-reduced-motion:reduce){path{animation:none!important}}svg:target path{animation:none!important}</style>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" id="still" fill="none" stroke-linecap="round" stroke-linejoin="round">${style}${shapes.join('')}</svg>\n`;
}

if (require.main === module) {
  fs.mkdirSync(OUT, { recursive: true });
  for (const id of Object.keys(DRAWINGS)) fs.writeFileSync(path.join(OUT, `${id}.svg`), svg(id));
  console.log(`${Object.keys(DRAWINGS).length} pictures in ${path.relative(process.cwd(), OUT)}`);
}

module.exports = { DRAWINGS, svg };
