// Track definitions, Catmull-Rom closed spline sampling, geometry, and spatial projection

import { SPONSOR_BANNERS } from './constants.js';

export const TRACK_DEFS = [
  {
    id: 'mugellino',
    name: "Mugellino dell'Ufficio",
    shortName: 'MUGELLINO',
    subtitle: 'Circuito classico GP: rettilineo da scia, S veloci e Curva Macchinetta.',
    emoji: '🇮🇹',
    theme: 'gp',
    defaultLaps: 3,
    worldW: 3100,
    worldH: 2050,
    halfWidth: 98,
    outerMargin: 66,
    isStreet: false,
    points: [
      [1050, 1720],
      [1550, 1720],
      [2150, 1720],
      [2660, 1620],
      [2780, 1220],
      [2470, 930],
      [2040, 1020],
      [1680, 790],
      [2280, 340],
      [1650, 230],
      [1020, 310],
      [480, 410],
      [320, 770],
      [760, 1010],
      [390, 1300],
      [510, 1650],
    ],
    boostPads: [
      { u: 0.08, lat: 0 },
      { u: 0.49, lat: -22 },
      { u: 0.89, lat: 18 },
    ],
    itemRows: [0.18, 0.44, 0.72],
  },
  {
    id: 'caffe',
    name: 'Pausa Caffè Ring',
    shortName: 'PAUSA CAFFÈ',
    subtitle: 'Corto, velocissimo e cattivo: 18 secondi a giro di puro caos!',
    emoji: '☕',
    theme: 'cafe',
    defaultLaps: 4,
    worldW: 2450,
    worldH: 1750,
    halfWidth: 102,
    outerMargin: 64,
    isStreet: false,
    points: [
      [820, 1440],
      [1240, 1440],
      [1680, 1440],
      [2090, 1320],
      [2160, 920],
      [1940, 540],
      [1560, 310],
      [1210, 560],
      [860, 310],
      [420, 450],
      [290, 900],
      [430, 1340],
    ],
    boostPads: [
      { u: 0.06, lat: 0 },
      { u: 0.36, lat: -15 },
      { u: 0.68, lat: 15 },
      { u: 0.91, lat: 0 },
    ],
    itemRows: [0.22, 0.56, 0.83],
  },
  {
    id: 'monza',
    name: 'Monza de Noantri',
    shortName: 'MONZA',
    subtitle: 'Tempio della velocità: scie a 320 km/h e chicane da staccata killer.',
    emoji: '🚀',
    theme: 'monza',
    defaultLaps: 3,
    worldW: 3350,
    worldH: 2020,
    halfWidth: 100,
    outerMargin: 68,
    isStreet: false,
    points: [
      [920, 1660],
      [1620, 1660],
      [2420, 1660],
      [2940, 1610],
      [3040, 1280],
      [2600, 1060],
      [2980, 720],
      [2820, 360],
      [2260, 270],
      [1660, 310],
      [1260, 540],
      [860, 300],
      [430, 440],
      [330, 900],
      [380, 1400],
      [560, 1630],
    ],
    boostPads: [
      { u: 0.05, lat: 0 },
      { u: 0.14, lat: -20 },
      { u: 0.52, lat: 0 },
      { u: 0.80, lat: 20 },
    ],
    itemRows: [0.20, 0.47, 0.75],
  },
  {
    id: 'openspace',
    name: 'Open Space GP',
    shortName: 'OPEN SPACE',
    subtitle: 'Circuito cittadino tra scrivanie, stampanti e sala riunioni. Muri stretti!',
    emoji: '🏢',
    theme: 'office',
    defaultLaps: 3,
    worldW: 2950,
    worldH: 1980,
    halfWidth: 96,
    outerMargin: 28,
    isStreet: true,
    points: [
      [900, 1650],
      [1480, 1650],
      [2120, 1650],
      [2580, 1600],
      [2630, 1210],
      [2210, 1110],
      [2210, 770],
      [2590, 660],
      [2530, 310],
      [1860, 290],
      [1480, 590],
      [1090, 310],
      [470, 350],
      [350, 760],
      [750, 1020],
      [370, 1290],
      [470, 1620],
    ],
    boostPads: [
      { u: 0.07, lat: 0 },
      { u: 0.42, lat: 0 },
      { u: 0.72, lat: 0 },
    ],
    itemRows: [0.17, 0.49, 0.81],
  },
];

// Deterministic PRNG for consistent track scenery across all players
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return [
    0.5 *
      (2 * p1[0] +
        (-p0[0] + p2[0]) * t +
        (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
        (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
    0.5 *
      (2 * p1[1] +
        (-p0[1] + p2[1]) * t +
        (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
        (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
  ];
}

const trackCache = new Map();

export function getTrack(trackId) {
  if (trackCache.has(trackId)) return trackCache.get(trackId);
  const def = TRACK_DEFS.find((t) => t.id === trackId) || TRACK_DEFS[0];
  const built = buildTrack(def);
  trackCache.set(def.id, built);
  return built;
}

function buildTrack(def) {
  const pts = def.points;
  const nPts = pts.length;
  const raw = [];
  const subsPerSeg = 32;

  for (let i = 0; i < nPts; i++) {
    const p0 = pts[(i - 1 + nPts) % nPts];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % nPts];
    const p3 = pts[(i + 2) % nPts];
    for (let j = 0; j < subsPerSeg; j++) {
      raw.push(catmullRom(p0, p1, p2, p3, j / subsPerSeg));
    }
  }

  // Compute cumulative arc length
  const cumLen = [0];
  let totalLength = 0;
  for (let i = 1; i <= raw.length; i++) {
    const a = raw[i - 1];
    const b = raw[i % raw.length];
    totalLength += Math.hypot(b[0] - a[0], b[1] - a[1]);
    cumLen.push(totalLength);
  }

  // Resample to N evenly spaced arc-length samples
  const N = 420;
  const samples = [];
  let rawIdx = 0;
  for (let i = 0; i < N; i++) {
    const targetS = (i / N) * totalLength;
    while (rawIdx < raw.length - 1 && cumLen[rawIdx + 1] < targetS) {
      rawIdx++;
    }
    const s0 = cumLen[rawIdx];
    const s1 = cumLen[rawIdx + 1];
    const alpha = s1 > s0 ? (targetS - s0) / (s1 - s0) : 0;
    const a = raw[rawIdx];
    const b = raw[(rawIdx + 1) % raw.length];
    samples.push({
      x: a[0] + (b[0] - a[0]) * alpha,
      y: a[1] + (b[1] - a[1]) * alpha,
      s: targetS,
      u: i / N,
      halfWidth: def.halfWidth,
      tx: 1,
      ty: 0,
      nx: 0,
      ny: 1,
      curvature: 0,
    });
  }

  // Shift index 0 slightly forward onto the middle of the main straight (between pt 0 and pt 2)
  // Actually pts[0] -> pts[1] -> pts[2] is the bottom straight, so let's rotate samples so s=0 is near pts[1]!
  let bestStart = 0;
  let bestDist = Infinity;
  const startTarget = def.points[1];
  for (let i = 0; i < N; i++) {
    const d = Math.hypot(samples[i].x - startTarget[0], samples[i].y - startTarget[1]);
    if (d < bestDist) {
      bestDist = d;
      bestStart = i;
    }
  }
  const rotated = [];
  for (let i = 0; i < N; i++) {
    const src = samples[(bestStart + i) % N];
    rotated.push({
      ...src,
      s: (i / N) * totalLength,
      u: i / N,
    });
  }

  // Compute tangents, normals, and smoothed curvature
  for (let i = 0; i < N; i++) {
    const prev = rotated[(i - 1 + N) % N];
    const next = rotated[(i + 1) % N];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    rotated[i].tx = dx / len;
    rotated[i].ty = dy / len;
    rotated[i].nx = -rotated[i].ty;
    rotated[i].ny = rotated[i].tx;
  }

  const segLen = totalLength / N;
  for (let i = 0; i < N; i++) {
    const prev = rotated[(i - 3 + N) % N];
    const next = rotated[(i + 3) % N];
    const a1 = Math.atan2(prev.ty, prev.tx);
    const a2 = Math.atan2(next.ty, next.tx);
    let da = a2 - a1;
    while (da > Math.PI) da -= Math.PI * 2;
    while (da < -Math.PI) da += Math.PI * 2;
    rotated[i].curvature = da / (6 * segLen);
  }

  const track = {
    ...def,
    samples: rotated,
    sampleCount: N,
    totalLength,
    segLen,
    boostPadsWorld: [],
    itemBoxSpawns: [],
    props: [],
    grandstands: [],
    banners: [],
  };

  // Helper to evaluate world pos at normalized u and lateral offset
  track.sampleAtU = (u, lat = 0) => {
    const wrappedU = ((u % 1) + 1) % 1;
    const fIdx = wrappedU * N;
    const i0 = Math.floor(fIdx) % N;
    const i1 = (i0 + 1) % N;
    const frac = fIdx - Math.floor(fIdx);
    const a = rotated[i0];
    const b = rotated[i1];
    const cx = a.x + (b.x - a.x) * frac;
    const cy = a.y + (b.y - a.y) * frac;
    let tx = a.tx + (b.tx - a.tx) * frac;
    let ty = a.ty + (b.ty - a.ty) * frac;
    const tl = Math.hypot(tx, ty) || 1;
    tx /= tl;
    ty /= tl;
    const nx = -ty;
    const ny = tx;
    return {
      x: cx + nx * lat,
      y: cy + ny * lat,
      cx,
      cy,
      tx,
      ty,
      nx,
      ny,
      angle: Math.atan2(ty, tx),
      curvature: a.curvature + (b.curvature - a.curvature) * frac,
      halfWidth: a.halfWidth,
      s: wrappedU * totalLength,
      u: wrappedU,
      idx: i0,
    };
  };

  track.sampleAtS = (s, lat = 0) => track.sampleAtU(s / totalLength, lat);

  // Fast spatial projection from world (x, y) to track coordinates
  track.projectPoint = (x, y, hintIdx = -1) => {
    let bestI = 0;
    let bestD2 = Infinity;

    if (hintIdx >= 0 && hintIdx < N) {
      const win = 26;
      for (let k = -win; k <= win; k++) {
        const idx = (hintIdx + k + N) % N;
        const p = rotated[idx];
        const dx = x - p.x;
        const dy = y - p.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestI = idx;
        }
      }
    }

    // Fallback full scan if far from hint or no hint
    const threshold = (def.halfWidth + def.outerMargin) * 1.4;
    if (hintIdx < 0 || bestD2 > threshold * threshold) {
      bestD2 = Infinity;
      for (let i = 0; i < N; i++) {
        const p = rotated[i];
        const dx = x - p.x;
        const dy = y - p.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestI = i;
        }
      }
    }

    // Refine projection along segment [bestI - 1, bestI + 1]
    const p = rotated[bestI];
    const dx = x - p.x;
    const dy = y - p.y;
    const along = dx * p.tx + dy * p.ty;
    const lat = dx * p.nx + dy * p.ny;
    let s = p.s + along;
    s = ((s % totalLength) + totalLength) % totalLength;
    const u = s / totalLength;

    const absLat = Math.abs(lat);
    let surface = 'asphalt';
    if (absLat > def.halfWidth + 14) {
      surface = def.isStreet ? 'wall_edge' : 'gravel';
    } else if (absLat > def.halfWidth) {
      surface = 'curb';
    }

    return {
      idx: bestI,
      s,
      u,
      lat,
      absLat,
      tx: p.tx,
      ty: p.ty,
      nx: p.nx,
      ny: p.ny,
      cx: p.x + p.tx * along,
      cy: p.y + p.ty * along,
      curvature: p.curvature,
      halfWidth: def.halfWidth,
      surface,
    };
  };

  // Starting grid slots (staggered 2-by-2 MotoGP style, right behind start line s=0)
  track.getGridSlot = (slotIndex) => {
    const row = Math.floor(slotIndex / 2);
    const col = slotIndex % 2; // 0 = left/inside, 1 = right/outside
    const backDist = 66 + row * 68 + col * 24;
    const lat = col === 0 ? -34 : 34;
    const sample = track.sampleAtS(totalLength - backDist, lat);
    return {
      x: sample.x,
      y: sample.y,
      angle: sample.angle,
      idx: sample.idx,
      u: sample.u,
      s: sample.s,
    };
  };

  // Build boost pads
  track.boostPadsWorld = def.boostPads.map((bp) => {
    const s = track.sampleAtU(bp.u, bp.lat);
    return {
      x: s.x,
      y: s.y,
      angle: s.angle,
      u: bp.u,
      lat: bp.lat,
      radius: 30,
    };
  });

  // Build item box spawns (3 across road at each row)
  let boxId = 0;
  for (const rowU of def.itemRows) {
    for (const lat of [-46, 0, 46]) {
      const s = track.sampleAtU(rowU, lat);
      track.itemBoxSpawns.push({
        id: boxId++,
        x: s.x,
        y: s.y,
        u: rowU,
        lat,
      });
    }
  }

  // Generate deterministic scenery (trees, grandstands, sponsor boards, office props)
  const seed = def.id.split('').reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 1337);
  const rand = mulberry32(seed);

  const clearanceFromRoad = (x, y, extra) => {
    let minD = Infinity;
    for (let i = 0; i < N; i += 2) {
      const d = Math.hypot(x - rotated[i].x, y - rotated[i].y);
      if (d < minD) minD = d;
    }
    return minD > def.halfWidth + def.outerMargin + extra;
  };

  // Place sponsor banners along straightish outer edges
  for (let i = 0; i < N; i += 32) {
    const p = rotated[i];
    const side = i % 64 === 0 ? 1 : -1;
    const dist = def.halfWidth + def.outerMargin + 22;
    const bx = p.x + p.nx * side * dist;
    const by = p.y + p.ny * side * dist;
    if (
      bx > 80 &&
      bx < def.worldW - 80 &&
      by > 80 &&
      by < def.worldH - 80 &&
      clearanceFromRoad(bx, by, 8)
    ) {
      const text = SPONSOR_BANNERS[Math.floor(rand() * SPONSOR_BANNERS.length)];
      let angle = Math.atan2(p.ty, p.tx);
      if (side < 0) angle += Math.PI;
      track.banners.push({ x: bx, y: by, angle, text });
    }
  }

  // Place grandstands near start/finish straight (both infield and outer where space allows)
  for (const offsetS of [-210, 120]) {
    const gp = track.sampleAtS(offsetS, 0);
    for (const side of [-1, 1]) {
      const gx = gp.x + gp.nx * side * (def.halfWidth + def.outerMargin + 68);
      const gy = gp.y + gp.ny * side * (def.halfWidth + def.outerMargin + 68);
      if (
        gx > 120 &&
        gx < def.worldW - 120 &&
        gy > 80 &&
        gy < def.worldH - 80 &&
        clearanceFromRoad(gx, gy, 24)
      ) {
        track.grandstands.push({
          x: gx,
          y: gy,
          angle: gp.angle + (side < 0 ? Math.PI : 0),
          w: 220,
          h: 64,
          seed: Math.floor(rand() * 10000),
        });
      }
    }
  }

  // Scatter trees / office props safely away from track
  const propCount = def.isStreet ? 65 : 95;
  for (let i = 0; i < propCount; i++) {
    const x = 60 + rand() * (def.worldW - 120);
    const y = 60 + rand() * (def.worldH - 120);
    if (!clearanceFromRoad(x, y, 42)) continue;
    // Avoid overlapping grandstands
    if (track.grandstands.some((g) => Math.hypot(x - g.x, y - g.y) < 155)) continue;

    if (def.isStreet) {
      const types = ['desk', 'plant', 'coffee_machine', 'printer', 'meeting_table'];
      track.props.push({
        type: types[Math.floor(rand() * types.length)],
        x,
        y,
        angle: Math.floor(rand() * 4) * (Math.PI / 2),
        size: 24 + rand() * 18,
      });
    } else {
      const types = ['tree', 'tree', 'tree', 'bush', 'tent'];
      track.props.push({
        type: types[Math.floor(rand() * types.length)],
        x,
        y,
        angle: rand() * Math.PI * 2,
        size: 22 + rand() * 20,
        shade: rand(),
      });
    }
  }

  return track;
}
