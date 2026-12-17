// Pure zero-dependency QR Code generator (ISO/IEC 18004 Byte Mode, Versions 1-6, ECC Level L)
// Renders directly to a <canvas> so colleagues at the coffee machine can scan & join in 1 second!

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data, eccLen) {
  const gen = rsGeneratorPoly(eccLen);
  const rem = new Uint8Array(eccLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[eccLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < eccLen; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

// Version specs (ECC Level L, single block for v1..v5, 2 blocks for v6)
const VERSIONS = [
  null,
  { size: 21, dataBytes: 19, eccBytes: 7, blocks: 1, align: [] },
  { size: 25, dataBytes: 34, eccBytes: 10, blocks: 1, align: [6, 18] },
  { size: 29, dataBytes: 55, eccBytes: 15, blocks: 1, align: [6, 22] },
  { size: 33, dataBytes: 80, eccBytes: 20, blocks: 1, align: [6, 26] },
  { size: 37, dataBytes: 108, eccBytes: 26, blocks: 1, align: [6, 30] },
  { size: 41, dataBytes: 136, eccBytes: 18, blocks: 2, align: [6, 34] },
];

// Precomputed 15-bit BCH format info strings for ECC Level L (01) and masks 0..7
const FORMAT_BITS_L = [
  0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976,
];

function chooseVersion(byteLen) {
  for (let v = 1; v < VERSIONS.length; v++) {
    // 4 bits mode + 8 bits length + byteLen*8 + 4 bits terminator <= dataBytes*8
    const capacity = VERSIONS[v].dataBytes - 2;
    if (byteLen <= capacity) return v;
  }
  throw new Error('URL troppo lungo per QR v6');
}

function encodeData(text, version) {
  const spec = VERSIONS[version];
  const utf8 = new TextEncoder().encode(text);
  const bits = [];
  const pushBits = (val, n) => {
    for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(utf8.length, 8);
  for (const b of utf8) pushBits(b, 8);

  const maxBits = spec.dataBytes * 8;
  const term = Math.min(4, maxBits - bits.length);
  pushBits(0, term);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = new Uint8Array(spec.dataBytes);
  for (let i = 0; i < bits.length / 8; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b];
    codewords[i] = byte;
  }
  const padBytes = [0xec, 0x11];
  for (let i = bits.length / 8, p = 0; i < spec.dataBytes; i++, p ^= 1) {
    codewords[i] = padBytes[p];
  }

  // Interleave blocks + ECC
  const blocks = spec.blocks;
  const blockDataLen = spec.dataBytes / blocks;
  const dataBlocks = [];
  const eccBlocks = [];
  for (let b = 0; b < blocks; b++) {
    const slice = codewords.subarray(b * blockDataLen, (b + 1) * blockDataLen);
    dataBlocks.push(slice);
    eccBlocks.push(rsComputeEcc(slice, spec.eccBytes));
  }

  const all = [];
  for (let i = 0; i < blockDataLen; i++) {
    for (let b = 0; b < blocks; b++) all.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.eccBytes; i++) {
    for (let b = 0; b < blocks; b++) all.push(eccBlocks[b][i]);
  }
  return new Uint8Array(all);
}

function buildMatrix(text) {
  const utf8 = new TextEncoder().encode(text);
  const version = chooseVersion(utf8.length);
  const spec = VERSIONS[version];
  const N = spec.size;

  const mat = Array.from({ length: N }, () => new Uint8Array(N));
  const isFunc = Array.from({ length: N }, () => new Uint8Array(N));

  const setFunc = (r, c, dark) => {
    if (r < 0 || r >= N || c < 0 || c >= N) return;
    mat[r][c] = dark ? 1 : 0;
    isFunc[r][c] = 1;
  };

  // Finder patterns + separators
  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || r >= N || c < 0 || c >= N) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(r, c, inOuter && (onBorder || inCore));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, N - 7);
  drawFinder(N - 7, 0);

  // Alignment pattern(s)
  if (spec.align.length >= 2) {
    const pos = spec.align;
    for (const r0 of pos) {
      for (const c0 of pos) {
        if ((r0 === 6 && c0 === 6) || (r0 === 6 && c0 === N - 7) || (r0 === N - 7 && c0 === 6)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            setFunc(r0 + dr, c0 + dc, dark);
          }
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < N - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Dark module + reserve format info areas
  setFunc(N - 8, 8, true);
  for (let i = 0; i < 9; i++) {
    if (!isFunc[8][i]) isFunc[8][i] = 1;
    if (!isFunc[i][8]) isFunc[i][8] = 1;
  }
  for (let i = 0; i < 8; i++) {
    isFunc[8][N - 1 - i] = 1;
    isFunc[N - 1 - i][8] = 1;
  }

  // Place data bits in zig-zag order
  const stream = encodeData(text, version);
  let bitIdx = 0;
  const totalBits = stream.length * 8;
  for (let right = N - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < N; step++) {
      const r = upward ? N - 1 - step : step;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (isFunc[r][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (stream[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        mat[r][c] = bit;
      }
    }
  }

  // Evaluate mask 0..7 and pick lowest penalty
  const maskFn = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];

  let bestMask = 0;
  let bestScore = Infinity;
  for (let m = 0; m < 8; m++) {
    let darkCount = 0;
    let penalty = 0;
    for (let r = 0; r < N; r++) {
      let run = 1;
      let prev = -1;
      for (let c = 0; c < N; c++) {
        const v = isFunc[r][c] ? mat[r][c] : mat[r][c] ^ (maskFn[m](r, c) ? 1 : 0);
        if (v) darkCount++;
        if (v === prev) {
          run++;
          if (run === 5) penalty += 3;
          else if (run > 5) penalty += 1;
        } else {
          run = 1;
          prev = v;
        }
      }
    }
    const balance = Math.abs((darkCount * 100) / (N * N) - 50);
    const score = penalty + Math.floor(balance / 5) * 10;
    if (score < bestScore) {
      bestScore = score;
      bestMask = m;
    }
  }

  // Apply best mask
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      if (!isFunc[r][c] && maskFn[bestMask](r, c)) {
        mat[r][c] ^= 1;
      }
    }
  }

  // Write format info bits
  const fmt = FORMAT_BITS_L[bestMask];
  for (let i = 0; i <= 5; i++) mat[8][i] = (fmt >> (14 - i)) & 1;
  mat[8][7] = (fmt >> 8) & 1;
  mat[8][8] = (fmt >> 7) & 1;
  mat[7][8] = (fmt >> 6) & 1;
  for (let i = 0; i <= 5; i++) mat[5 - i][8] = (fmt >> (5 - i)) & 1;

  for (let i = 0; i < 8; i++) mat[8][N - 1 - i] = (fmt >> i) & 1;
  for (let i = 0; i < 7; i++) mat[N - 7 + i][8] = (fmt >> (14 - i)) & 1;

  return mat;
}

export function renderQrToCanvas(canvas, text, sizePx = 156) {
  if (!canvas) return;
  const mat = buildMatrix(text);
  const N = mat.length;
  const quiet = 3;
  const cells = N + quiet * 2;
  const scale = Math.max(2, Math.floor(sizePx / cells));
  const actual = cells * scale;

  canvas.width = actual;
  canvas.height = actual;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, actual, actual);
  ctx.fillStyle = '#11141c';
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      if (mat[r][c]) {
        ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
      }
    }
  }
}
