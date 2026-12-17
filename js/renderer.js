// High-FPS HTML5 Canvas Renderer with pre-baked track caching, custom vehicle sprites, particles & minimap

import { getColorById, getVehicleById } from './constants.js';

export class RaceRenderer {
  constructor(canvas, minimapCanvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.minimap = minimapCanvas;
    this.mctx = minimapCanvas ? minimapCanvas.getContext('2d') : null;

    this.track = null;
    this.trackCanvas = null;
    this.trackCtx = null;

    // Camera state
    this.camX = 0;
    this.camY = 0;
    this.camZoom = 1.0;
    this.shake = 0;

    // Particle pool
    this.particles = [];
    this.time = 0;
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width * dpr));
    const h = Math.max(200, Math.floor(rect.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.dpr = dpr;
  }

  setTrack(track) {
    this.track = track;
    this.particles = [];
    this.bakeTrack(track);
    // Reset camera to start line
    const start = track.sampleAtU(0, 0);
    this.camX = start.x;
    this.camY = start.y;
    this.camZoom = 0.95;
  }

  addShake(amount) {
    this.shake = Math.min(18, this.shake + amount);
  }

  spawnParticles(x, y, count, opts = {}) {
    if (this.particles.length > 420) return;
    for (let i = 0; i < count; i++) {
      const ang = opts.angle !== undefined
        ? opts.angle + (Math.random() - 0.5) * (opts.spread ?? 1.2)
        : Math.random() * Math.PI * 2;
      const spd = (opts.speed ?? 90) * (0.45 + Math.random() * 0.85);
      this.particles.push({
        x: x + (Math.random() - 0.5) * (opts.jitter ?? 6),
        y: y + (Math.random() - 0.5) * (opts.jitter ?? 6),
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: (opts.life ?? 0.4) * (0.7 + Math.random() * 0.5),
        maxLife: opts.life ?? 0.4,
        size: (opts.size ?? 4) * (0.75 + Math.random() * 0.5),
        color: Array.isArray(opts.color)
          ? opts.color[Math.floor(Math.random() * opts.color.length)]
          : opts.color || '#ffffff',
        grow: opts.grow ?? 0,
        drag: opts.drag ?? 3.5,
      });
    }
  }

  spawnConfetti(x, y) {
    const colors = ['#ef233c', '#ffbe0b', '#00f5d4', '#0096ff', '#ff4d94', '#ffffff'];
    this.spawnParticles(x, y, 42, {
      speed: 230,
      size: 6,
      life: 1.35,
      color: colors,
      drag: 1.8,
      jitter: 20,
    });
  }

  addSkidmark(x1, y1, x2, y2, alpha = 0.24, width = 5) {
    if (!this.trackCtx) return;
    const ctx = this.trackCtx;
    ctx.save();
    ctx.strokeStyle = `rgba(18, 20, 26, ${alpha})`;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.restore();
  }

  bakeTrack(track) {
    const off = document.createElement('canvas');
    off.width = track.worldW;
    off.height = track.worldH;
    const ctx = off.getContext('2d');
    this.trackCanvas = off;
    this.trackCtx = ctx;

    const samples = track.samples;
    const N = samples.length;

    const traceCenterline = () => {
      ctx.beginPath();
      ctx.moveTo(samples[0].x, samples[0].y);
      for (let i = 1; i < N; i++) ctx.lineTo(samples[i].x, samples[i].y);
      ctx.closePath();
    };

    // 1. Background terrain
    if (track.isStreet) {
      // Bright Open Space Office carpet/floor tiles!
      ctx.fillStyle = '#cfd7e3';
      ctx.fillRect(0, 0, track.worldW, track.worldH);
      ctx.strokeStyle = 'rgba(130, 146, 168, 0.28)';
      ctx.lineWidth = 2;
      const tile = 64;
      for (let x = 0; x < track.worldW; x += tile) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, track.worldH);
        ctx.stroke();
      }
      for (let y = 0; y < track.worldH; y += tile) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(track.worldW, y);
        ctx.stroke();
      }
      // Subtle conference area carpet patches
      ctx.fillStyle = 'rgba(78, 114, 166, 0.14)';
      ctx.fillRect(960, 820, 740, 480);
      ctx.fillRect(1020, 40, 560, 180);
    } else {
      // Sunlit Italian circuit grass with diagonal mowed stripes
      const baseGrass = track.theme === 'cafe' ? '#58a84c' : track.theme === 'monza' ? '#438c46' : '#4a9848';
      const stripeGrass = track.theme === 'cafe' ? '#62b355' : track.theme === 'monza' ? '#4c994f' : '#53a351';
      ctx.fillStyle = baseGrass;
      ctx.fillRect(0, 0, track.worldW, track.worldH);
      ctx.save();
      ctx.fillStyle = stripeGrass;
      ctx.translate(track.worldW * 0.5, track.worldH * 0.5);
      ctx.rotate(-Math.PI / 6);
      for (let x = -track.worldW; x < track.worldW; x += 110) {
        ctx.fillRect(x, -track.worldH * 1.2, 55, track.worldH * 2.4);
      }
      ctx.restore();
    }

    // Helper to trace offset track edge (clean crisp borders & curbs!)
    const traceOffsetEdge = (latOffset) => {
      ctx.beginPath();
      for (let i = 0; i < N; i++) {
        const s = samples[i];
        const ex = s.x + s.nx * latOffset;
        const ey = s.y + s.ny * latOffset;
        if (i === 0) ctx.moveTo(ex, ey);
        else ctx.lineTo(ex, ey);
      }
      ctx.closePath();
    };

    // 2. Outer Barrier Wall Rim + Gravel Run-off Zone
    const totalHalf = track.halfWidth + track.outerMargin;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    traceCenterline();
    ctx.strokeStyle = track.isStreet ? '#2b3040' : '#2f3744';
    ctx.lineWidth = (totalHalf + 11) * 2;
    ctx.stroke();

    // 3. Gravel / Run-off zone
    traceCenterline();
    ctx.strokeStyle = track.isStreet ? '#96a0b0' : '#d8be89';
    ctx.lineWidth = totalHalf * 2;
    ctx.stroke();

    // Red/white tire barrier painted cleanly along both outer borders
    ctx.save();
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    for (const side of [-1, 1]) {
      traceOffsetEdge(side * (totalHalf + 3));
      ctx.strokeStyle = '#e63946';
      ctx.lineWidth = 9;
      ctx.setLineDash([]);
      ctx.stroke();
      ctx.strokeStyle = '#f8f9fa';
      ctx.setLineDash([22, 22]);
      ctx.stroke();
    }
    ctx.restore();

    // Subtle gravel texture dots
    if (!track.isStreet) {
      ctx.save();
      ctx.fillStyle = 'rgba(130, 102, 58, 0.25)';
      for (let i = 0; i < N; i++) {
        const s = samples[i];
        for (let k = -1; k <= 1; k += 2) {
          const d = track.halfWidth + 24 + ((i * 37) % Math.max(8, track.outerMargin - 26));
          ctx.fillRect(s.x + s.nx * k * d, s.y + s.ny * k * d, 4, 4);
        }
      }
      ctx.restore();
    }

    // 4. Crisp Red & White MotoGP Curbs (Cordoli) along BOTH track edges!
    ctx.save();
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    for (const side of [-1, 1]) {
      traceOffsetEdge(side * (track.halfWidth + 7));
      ctx.strokeStyle = '#e63946';
      ctx.lineWidth = 15;
      ctx.setLineDash([]);
      ctx.stroke();
      ctx.strokeStyle = '#ffffff';
      ctx.setLineDash([24, 24]);
      ctx.stroke();
    }
    ctx.restore();

    // 5. Main Asphalt Road
    traceCenterline();
    ctx.strokeStyle = '#363b47';
    ctx.lineWidth = track.halfWidth * 2;
    ctx.stroke();

    // Subtle darker worn racing groove
    traceCenterline();
    ctx.strokeStyle = 'rgba(20, 23, 30, 0.24)';
    ctx.lineWidth = track.halfWidth * 1.1;
    ctx.stroke();

    // Crisp white track edge lines
    for (const side of [-1, 1]) {
      ctx.beginPath();
      for (let i = 0; i < N; i++) {
        const s = samples[i];
        const ex = s.x + s.nx * side * (track.halfWidth - 3);
        const ey = s.y + s.ny * side * (track.halfWidth - 3);
        if (i === 0) ctx.moveTo(ex, ey);
        else ctx.lineTo(ex, ey);
      }
      ctx.closePath();
      ctx.strokeStyle = 'rgba(255,255,255,0.68)';
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    // Subtle dashed centerline
    traceCenterline();
    ctx.save();
    ctx.setLineDash([18, 28]);
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.restore();

    // 6. Painted directional arrows on straights / before corners
    for (let i = 15; i < N; i += 48) {
      const s = samples[i];
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(Math.atan2(s.ty, s.tx));
      ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.beginPath();
      ctx.moveTo(18, 0);
      ctx.lineTo(-10, -18);
      ctx.lineTo(-2, 0);
      ctx.lineTo(-10, 18);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // 7. Boost Pads on asphalt
    for (const pad of track.boostPadsWorld) {
      ctx.save();
      ctx.translate(pad.x, pad.y);
      ctx.rotate(pad.angle);
      ctx.fillStyle = '#111622';
      ctx.beginPath();
      ctx.roundRect(-28, -22, 56, 44, 8);
      ctx.fill();
      ctx.strokeStyle = '#00f5d4';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      // 3 glowing chevrons
      const cols = ['#00f5d4', '#ffbe0b', '#ff006e'];
      for (let c = 0; c < 3; c++) {
        const ox = -14 + c * 13;
        ctx.strokeStyle = cols[c];
        ctx.lineWidth = 4.5;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(ox - 5, -12);
        ctx.lineTo(ox + 6, 0);
        ctx.lineTo(ox - 5, 12);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 8. Checkered Start/Finish Line + MotoGP Starting Grid Boxes
    const startP = samples[0];
    const startAng = Math.atan2(startP.ty, startP.tx);
    ctx.save();
    ctx.translate(startP.x, startP.y);
    ctx.rotate(startAng);
    const sq = 12;
    const rows = Math.floor((track.halfWidth * 2 - 8) / sq);
    const startY = -(rows * sq) / 2;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < 3; c++) {
        ctx.fillStyle = (r + c) % 2 === 0 ? '#ffffff' : '#14171f';
        ctx.fillRect(-18 + c * sq, startY + r * sq, sq, sq);
      }
    }
    ctx.restore();

    // Starting grid slots (6 boxes behind line)
    for (let i = 0; i < 6; i++) {
      const slot = track.getGridSlot(i);
      ctx.save();
      ctx.translate(slot.x, slot.y);
      ctx.rotate(slot.angle);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(14, -15);
      ctx.lineTo(24, -15);
      ctx.lineTo(24, 15);
      ctx.lineTo(14, 15);
      ctx.stroke();
      ctx.restore();
    }

    // 9. Grandstands with colorful spectators
    for (const g of track.grandstands) {
      this.drawGrandstand(ctx, g);
    }

    // 10. Sponsor Billboards with Italian Office Humor (always right-side-up!)
    for (const b of track.banners) {
      let a = b.angle;
      while (a > Math.PI) a -= Math.PI * 2;
      while (a < -Math.PI) a += Math.PI * 2;
      if (a > Math.PI / 2) a -= Math.PI;
      if (a < -Math.PI / 2) a += Math.PI;

      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(a);
      ctx.fillStyle = 'rgba(0,0,0,0.28)';
      ctx.fillRect(-74, -8, 152, 24);
      ctx.fillStyle = '#141926';
      ctx.strokeStyle = '#ffbe0b';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-76, -12, 152, 22, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(b.text, 0, -1);
      ctx.restore();
    }

    // 11. Trackside Scenery Props (Trees or Office Furniture)
    for (const prop of track.props) {
      this.drawProp(ctx, prop);
    }
  }

  drawGrandstand(ctx, g) {
    ctx.save();
    ctx.translate(g.x, g.y);
    ctx.rotate(g.angle);
    // Shadow
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.fillRect(-g.w / 2 + 8, -g.h / 2 + 8, g.w, g.h);
    // Concrete structure
    ctx.fillStyle = '#2b3142';
    ctx.fillRect(-g.w / 2, -g.h / 2, g.w, g.h);
    ctx.strokeStyle = '#f8f9fa';
    ctx.lineWidth = 2;
    ctx.strokeRect(-g.w / 2, -g.h / 2, g.w, g.h);
    // Stepped bleachers + colorful crowd dots
    const crowdCols = ['#ef233c', '#ffb703', '#0096ff', '#ffffff', '#2ec4b6', '#ff6b00', '#ff4d94'];
    for (let row = 0; row < 4; row++) {
      const ry = -g.h / 2 + 9 + row * 14;
      ctx.fillStyle = row % 2 === 0 ? '#3b4257' : '#32384b';
      ctx.fillRect(-g.w / 2 + 5, ry - 4, g.w - 10, 10);
      for (let x = -g.w / 2 + 12; x < g.w / 2 - 12; x += 11) {
        const hash = Math.abs((g.seed + row * 97 + x * 13) | 0);
        if (hash % 5 === 0) continue;
        ctx.fillStyle = crowdCols[hash % crowdCols.length];
        ctx.beginPath();
        ctx.arc(x, ry, 3.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  drawProp(ctx, p) {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.angle);

    if (p.type === 'tree') {
      const r = p.size;
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      ctx.beginPath();
      ctx.arc(6, 7, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = p.shade > 0.5 ? '#266b34' : '#2d7a3c';
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = p.shade > 0.5 ? '#358c44' : '#3ea04d';
      ctx.beginPath();
      ctx.arc(-r * 0.2, -r * 0.2, r * 0.72, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#53b85e';
      ctx.beginPath();
      ctx.arc(-r * 0.3, -r * 0.3, r * 0.36, 0, Math.PI * 2);
      ctx.fill();
    } else if (p.type === 'bush') {
      const r = p.size * 0.72;
      ctx.fillStyle = 'rgba(0,0,0,0.18)';
      ctx.beginPath();
      ctx.arc(4, 4, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#3c8a3e';
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fill();
    } else if (p.type === 'tent') {
      const s = p.size * 1.1;
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      ctx.fillRect(-s + 6, -s + 6, s * 2, s * 2);
      ctx.fillStyle = p.shade > 0.5 ? '#f8f9fa' : '#ef233c';
      ctx.fillRect(-s, -s, s * 2, s * 2);
      ctx.strokeStyle = 'rgba(0,0,0,0.2)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-s, -s);
      ctx.lineTo(s, s);
      ctx.moveTo(s, -s);
      ctx.lineTo(-s, s);
      ctx.stroke();
    } else if (p.type === 'desk') {
      // Office desk with dual monitors!
      ctx.fillStyle = 'rgba(0,0,0,0.18)';
      ctx.fillRect(-28, -14, 62, 34);
      ctx.fillStyle = '#d4a373';
      ctx.fillRect(-30, -16, 60, 32);
      ctx.strokeStyle = '#9c6644';
      ctx.lineWidth = 2;
      ctx.strokeRect(-30, -16, 60, 32);
      // Monitor
      ctx.fillStyle = '#1d2432';
      ctx.fillRect(-16, -12, 32, 7);
      ctx.fillStyle = '#4cc9f0';
      ctx.fillRect(-14, -10, 28, 3);
      // Keyboard
      ctx.fillStyle = '#2b3040';
      ctx.fillRect(-12, 0, 24, 7);
    } else if (p.type === 'plant') {
      ctx.fillStyle = '#b56576';
      ctx.beginPath();
      ctx.arc(0, 0, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#2b9348';
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        ctx.beginPath();
        ctx.ellipse(Math.cos(a) * 10, Math.sin(a) * 10, 9, 4, a, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (p.type === 'coffee_machine') {
      ctx.fillStyle = 'rgba(0,0,0,0.2)';
      ctx.fillRect(-18, -14, 40, 32);
      ctx.fillStyle = '#222733';
      ctx.fillRect(-20, -16, 40, 32);
      ctx.fillStyle = '#ef233c';
      ctx.fillRect(-16, -12, 32, 10);
      ctx.fillStyle = '#ffb703';
      ctx.fillRect(-12, 2, 10, 8);
    } else if (p.type === 'printer') {
      ctx.fillStyle = '#e9ecef';
      ctx.fillRect(-22, -16, 44, 32);
      ctx.strokeStyle = '#6c757d';
      ctx.lineWidth = 2;
      ctx.strokeRect(-22, -16, 44, 32);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-12, -22, 24, 9);
      ctx.fillStyle = '#ef233c';
      ctx.beginPath();
      ctx.arc(14, 8, 3, 0, Math.PI * 2);
      ctx.fill();
    } else if (p.type === 'meeting_table') {
      ctx.fillStyle = 'rgba(0,0,0,0.16)';
      ctx.beginPath();
      ctx.roundRect(-38, -18, 82, 42, 16);
      ctx.fill();
      ctx.fillStyle = '#e6ccb2';
      ctx.beginPath();
      ctx.roundRect(-40, -20, 80, 40, 16);
      ctx.fill();
      ctx.strokeStyle = '#b08968';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    ctx.restore();
  }

  drawStartGantry(ctx, track) {
    const startP = track.samples[0];
    const startAng = Math.atan2(startP.ty, startP.tx);
    const hw = track.halfWidth + 22;

    ctx.save();
    ctx.translate(startP.x, startP.y);
    ctx.rotate(startAng);

    // Shadow on asphalt
    ctx.fillStyle = 'rgba(0,0,0,0.24)';
    ctx.fillRect(-12, -hw, 34, hw * 2);

    // Overhead bridge beam
    ctx.fillStyle = '#141926';
    ctx.fillRect(-15, -hw, 30, hw * 2);
    ctx.fillStyle = '#ef233c';
    ctx.fillRect(-15, -hw, 6, hw * 2);
    ctx.fillRect(9, -hw, 6, hw * 2);

    // Side pillars
    ctx.fillStyle = '#f8f9fa';
    ctx.fillRect(-18, -hw - 10, 36, 14);
    ctx.fillRect(-18, hw - 4, 36, 14);

    // Banner text rotated along beam
    ctx.save();
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = '#ffbe0b';
    ctx.font = '900 13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('MOTO STUPID GP', 0, 1);
    ctx.restore();

    ctx.restore();
  }

  emitRacerFX(racer, dt) {
    // Persistent skidmarks during drift or spinout
    const spd = Math.hypot(racer.vx, racer.vy);
    if ((racer.drifting && spd > 180) || (racer.spinTimer > 0 && spd > 90)) {
      const rx = racer.x - Math.cos(racer.angle) * 14;
      const ry = racer.y - Math.sin(racer.angle) * 14;
      if (racer._lastSkidX !== undefined && Math.hypot(rx - racer._lastSkidX, ry - racer._lastSkidY) < 60) {
        this.addSkidmark(racer._lastSkidX, racer._lastSkidY, rx, ry, racer.drifting ? 0.22 : 0.3, 5);
      }
      racer._lastSkidX = rx;
      racer._lastSkidY = ry;
    } else {
      racer._lastSkidX = undefined;
    }

    // Drift knee-down sparks!
    if (racer.drifting && spd > 180 && Math.random() < 0.75) {
      let sparkCol = ['#ffffff', '#ffe66d'];
      if (racer.driftCharge >= 1.9) sparkCol = ['#ff006e', '#c77dff', '#ffffff'];
      else if (racer.driftCharge >= 1.2) sparkCol = ['#ff6b00', '#ffbe0b', '#ffffff'];
      else if (racer.driftCharge >= 0.55) sparkCol = ['#00f5d4', '#00bbf9', '#ffffff'];

      const rearX = racer.x - Math.cos(racer.angle) * 16;
      const rearY = racer.y - Math.sin(racer.angle) * 16;
      this.spawnParticles(rearX, rearY, 2, {
        angle: racer.angle + Math.PI,
        spread: 1.0,
        speed: 130,
        size: 3.5,
        life: 0.28,
        color: sparkCol,
      });
    }

    // Boost flame exhaust!
    if (racer.boostTimer > 0) {
      const rearX = racer.x - Math.cos(racer.angle) * 20;
      const rearY = racer.y - Math.sin(racer.angle) * 20;
      const flameCols =
        racer.vehicle === 'chair'
          ? ['#ffffff', '#e0f7fa', '#bde0fe']
          : ['#ff006e', '#ff6b00', '#ffbe0b', '#ffffff'];
      this.spawnParticles(rearX, rearY, 2, {
        angle: racer.angle + Math.PI,
        spread: 0.45,
        speed: 165,
        size: racer.vehicle === 'chair' ? 7 : 5.5,
        life: 0.26,
        color: flameCols,
        grow: 4,
      });
    }

    // Vespa blue 2-stroke exhaust puffs!
    if (racer.vehicle === 'vespa' && spd > 80 && Math.random() < 0.35) {
      const rearX = racer.x - Math.cos(racer.angle) * 19;
      const rearY = racer.y - Math.sin(racer.angle) * 19;
      this.spawnParticles(rearX, rearY, 1, {
        angle: racer.angle + Math.PI,
        spread: 0.5,
        speed: 45,
        size: 5,
        life: 0.45,
        color: 'rgba(180, 215, 255, 0.55)',
        grow: 9,
      });
    }

    // Gravel dust kickup
    if (racer.surface === 'gravel' && spd > 70 && Math.random() < 0.6) {
      const rearX = racer.x - Math.cos(racer.angle) * 14;
      const rearY = racer.y - Math.sin(racer.angle) * 14;
      this.spawnParticles(rearX, rearY, 1, {
        angle: racer.angle + Math.PI,
        spread: 1.3,
        speed: 75,
        size: 5.5,
        life: 0.38,
        color: ['#d8be89', '#c4a76e', '#b59457'],
        grow: 6,
      });
    }
  }

  render(state, focusId, dt) {
    this.time += dt;
    this.resize();
    const ctx = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    if (!this.track || !this.trackCanvas || !state) return;

    // Pick focus racer (local player or 1st place)
    const focus = state.racers.find((r) => r.id === focusId) || state.racers[0];

    // Update smooth follow camera with look-ahead, speed zoom & world bounds clamp
    if (focus) {
      const targetX = focus.x + focus.vx * 0.24;
      const targetY = focus.y + focus.vy * 0.24;
      const lerp = 1 - Math.exp(-8.5 * dt);
      this.camX += (targetX - this.camX) * lerp;
      this.camY += (targetY - this.camY) * lerp;

      const dpr = this.dpr || 1;
      const cssW = W / dpr;
      const cssH = H / dpr;
      const isPortrait = cssH > cssW * 1.1;
      const isSmallScreen = Math.min(cssW, cssH) < 520;

      const spdNorm = Math.min(1.2, Math.hypot(focus.vx, focus.vy) / 490);
      let baseCssScale;
      if (isSmallScreen) {
        baseCssScale = isPortrait
          ? Math.max(0.54, Math.min(cssW / 660, cssH / 820))
          : Math.max(0.60, Math.min(cssW / 960, cssH / 540));
      } else {
        baseCssScale = Math.min(cssW / 1200, cssH / 740);
      }
      const targetZoom =
        baseCssScale * dpr * (1.1 - spdNorm * 0.16 - (focus.boostTimer > 0 ? 0.05 : 0));
      this.camZoom += (targetZoom - this.camZoom) * (1 - Math.exp(-4.5 * dt));

      const halfViewW = (W * 0.5) / this.camZoom;
      const halfViewH = (H * 0.5) / this.camZoom;
      if (this.track.worldW > halfViewW * 2) {
        this.camX = Math.max(halfViewW, Math.min(this.track.worldW - halfViewW, this.camX));
      } else {
        this.camX = this.track.worldW * 0.5;
      }
      if (this.track.worldH > halfViewH * 2) {
        this.camY = Math.max(halfViewH, Math.min(this.track.worldH - halfViewH, this.camY));
      } else {
        this.camY = this.track.worldH * 0.5;
      }
      // Shift view slightly up on mobile portrait so thumb pads never cover the player's bike!
      this.portraitOffsetY = isSmallScreen && isPortrait ? -H * 0.08 : 0;
    }

    // Decay screen shake
    if (this.shake > 0) this.shake = Math.max(0, this.shake - dt * 36);
    const sx = this.shake > 0 ? (Math.random() - 0.5) * this.shake : 0;
    const sy = this.shake > 0 ? (Math.random() - 0.5) * this.shake : 0;

    // Emit racer trails & update particles
    for (const r of state.racers) {
      this.emitRacerFX(r, dt);
    }
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= Math.exp(-p.drag * dt);
      p.vy *= Math.exp(-p.drag * dt);
      p.size += p.grow * dt;
    }

    // Clear canvas with outer terrain color
    ctx.fillStyle = this.track.isStreet ? '#bfc8d6' : '#3a7a3a';
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    ctx.translate(W * 0.5 + sx, H * 0.5 + (this.portraitOffsetY || 0) + sy);
    ctx.scale(this.camZoom, this.camZoom);
    ctx.translate(-this.camX, -this.camY);

    // 1. Draw pre-baked track & skidmarks (1 fast drawImage!)
    ctx.drawImage(this.trackCanvas, 0, 0);

    // 2. Draw Traps (Coffee/Oil puddles & Extinguisher foam)
    for (const tr of state.traps) {
      this.drawTrap(ctx, tr);
    }

    // 3. Draw Floating Item Boxes
    if (state.itemsEnabled) {
      for (const box of state.itemBoxes) {
        if (box.cooldown > 0) continue;
        this.drawItemBox(ctx, box);
      }
    }

    // 4. Draw Particles (under bikes for ground dust/smoke)
    for (const p of this.particles) {
      const a = Math.max(0, Math.min(1, p.life / p.maxLife));
      ctx.globalAlpha = a;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(1, p.size), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // 5. Draw Racers (sorted slightly by y for clean overlap)
    const targetedIds = new Set(state.missiles.map((m) => m.targetId).filter(Boolean));
    const sortedDraw = [...state.racers].sort((a, b) => a.y - b.y);
    for (const r of sortedDraw) {
      this.drawRacer(ctx, r, r.id === focusId, targetedIds.has(r.id));
    }

    // 6. Draw Urgent Mail Homing Missiles
    for (const m of state.missiles) {
      this.drawMissile(ctx, m);
    }

    // 7. Draw Start/Finish Overhead Gantry (over bikes!)
    this.drawStartGantry(ctx, this.track);

    // 8. Draw Floating Nameplates & Comic Speech Bubbles on top (with smart overlap staggering!)
    const placedLabels = [];
    for (const r of sortedDraw) {
      let yLift = 0;
      for (const prev of placedLabels) {
        if (Math.abs(r.x - prev.x) < 105 && Math.abs((r.y - 32 - yLift) - prev.y) < 20) {
          yLift += 21;
        }
      }
      placedLabels.push({ x: r.x, y: r.y - 32 - yLift });
      this.drawRacerOverlay(ctx, r, r.id === focusId, yLift);
    }

    ctx.restore();

    // 9. Speed lines / Slipstream screen-edge effect for focused player
    if (focus && (focus.boostTimer > 0 || focus.slipstream > 0.45)) {
      this.drawSpeedLines(ctx, W, H, focus.boostTimer > 0 ? '#ffbe0b' : '#00f5d4', focus.boostTimer > 0 ? 0.34 : 0.22);
    }

    // 10. Minimap
    this.renderMinimap(state, focusId);
  }

  drawItemBox(ctx, box) {
    const bob = Math.sin(this.time * 4.5 + box.id) * 3.5;
    const rot = Math.sin(this.time * 2.5 + box.id * 0.7) * 0.18;

    ctx.save();
    ctx.translate(box.x, box.y + bob);
    ctx.rotate(rot);

    // Glow
    ctx.fillStyle = 'rgba(255, 190, 11, 0.28)';
    ctx.beginPath();
    ctx.arc(0, 0, 22, 0, Math.PI * 2);
    ctx.fill();

    // Cube body
    const g = ctx.createLinearGradient(-14, -14, 14, 14);
    g.addColorStop(0, '#ffe66d');
    g.addColorStop(0.5, '#ffbe0b');
    g.addColorStop(1, '#fb5607');
    ctx.fillStyle = g;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(-14, -14, 28, 28, 6);
    ctx.fill();
    ctx.stroke();

    // Question mark
    ctx.fillStyle = '#141926';
    ctx.font = '900 18px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('?', 0, 1);

    ctx.restore();
  }

  drawTrap(ctx, tr) {
    ctx.save();
    ctx.translate(tr.x, tr.y);
    if (tr.type === 'oil') {
      // Glossy dark coffee/oil spill + banana accent
      ctx.fillStyle = '#24140b';
      ctx.beginPath();
      ctx.ellipse(0, 0, tr.radius, tr.radius * 0.78, 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#4a2511';
      ctx.beginPath();
      ctx.ellipse(-4, -3, tr.radius * 0.55, tr.radius * 0.4, 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.beginPath();
      ctx.ellipse(-7, -6, 5, 2.5, -0.4, 0, Math.PI * 2);
      ctx.fill();
      // Little yellow banana peel on top
      ctx.strokeStyle = '#ffd60a';
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(3, 2, 7, 0.2, 2.5);
      ctx.stroke();
    } else {
      // Extinguisher CO2 foam cloud
      const pulse = 1 + Math.sin(this.time * 8 + tr.id) * 0.08;
      ctx.scale(pulse, pulse);
      ctx.fillStyle = 'rgba(245, 250, 255, 0.85)';
      ctx.beginPath();
      ctx.arc(-8, -4, tr.radius * 0.62, 0, Math.PI * 2);
      ctx.arc(9, -3, tr.radius * 0.58, 0, Math.PI * 2);
      ctx.arc(0, 7, tr.radius * 0.65, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  drawMissile(ctx, m) {
    ctx.save();
    ctx.translate(m.x, m.y);
    ctx.rotate(m.angle);

    // Fiery pulse halo
    const pulse = 1 + Math.sin(this.time * 24) * 0.18;
    ctx.fillStyle = 'rgba(239, 35, 60, 0.35)';
    ctx.beginPath();
    ctx.arc(0, 0, 22 * pulse, 0, Math.PI * 2);
    ctx.fill();

    // Red urgent email envelope!
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#ef233c';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(-14, -10, 28, 20, 3);
    ctx.fill();
    ctx.stroke();

    // Envelope flap V
    ctx.beginPath();
    ctx.moveTo(-13, -9);
    ctx.lineTo(0, 2);
    ctx.lineTo(13, -9);
    ctx.stroke();

    // Urgent red badge
    ctx.fillStyle = '#ef233c';
    ctx.beginPath();
    ctx.arc(11, -8, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 9px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('!', 11, -8);

    ctx.restore();
  }

  drawRacer(ctx, r, isLocal, isTargeted = false) {
    const col = getColorById(r.color);
    const lean = r.lean || 0;
    const isWheelie = r.wheelieTimer > 0;

    ctx.save();
    ctx.translate(r.x, r.y);

    // Pulsing red lock-on reticle when an Urgent Mail missile is homing in!
    if (isTargeted) {
      const pulse = 1 + Math.sin(this.time * 20) * 0.14;
      const rr = 30 * pulse;
      ctx.save();
      ctx.rotate(this.time * 3);
      ctx.strokeStyle = '#ff1e38';
      ctx.lineWidth = 3;
      for (let k = 0; k < 4; k++) {
        const a = (k * Math.PI) / 2;
        ctx.beginPath();
        ctx.arc(0, 0, rr, a + 0.18, a + Math.PI / 2 - 0.18);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Slipstream aura ring
    if (r.slipstream > 0.35) {
      ctx.save();
      ctx.rotate(r.angle);
      ctx.strokeStyle = `rgba(0, 245, 212, ${r.slipstream * 0.65})`;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(4, 0, 24, -0.8, 0.8);
      ctx.stroke();
      ctx.restore();
    }

    // Invulnerability blink
    if (r.invulnTimer > 0 && Math.floor(this.time * 18) % 2 === 0) {
      ctx.globalAlpha = 0.55;
    }

    ctx.rotate(r.angle + (r.spinAngle || 0));

    // Ground shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
    ctx.beginPath();
    ctx.ellipse(isWheelie ? -2 : 2, 5 + lean * 4, 22, 11, 0, 0, Math.PI * 2);
    ctx.fill();

    // Wheelie slight stretch/lift visual
    if (isWheelie) {
      ctx.scale(1.12, 1.06);
      ctx.translate(2, 0);
    }

    // Local player subtle under-glow ring so you NEVER lose track of yourself in 6-bike chaos!
    if (isLocal) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(0, 0, 25, 16, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Draw custom vehicle geometry
    switch (r.vehicle) {
      case 'vespa':
        this.drawVespa(ctx, col, lean);
        break;
      case 'chair':
        this.drawOfficeChair(ctx, col, lean, r.boostTimer > 0);
        break;
      case 'apecar':
        this.drawApeCar(ctx, col, lean);
        break;
      case 'cart':
        this.drawShoppingCart(ctx, col, lean);
        break;
      case 'graziella':
        this.drawGraziella(ctx, col, lean);
        break;
      case 'motogp':
      default:
        this.drawMotoGP(ctx, col, lean);
        break;
    }

    // Shield "SONO IN FERIE" bubble
    if (r.shieldTimer > 0) {
      const pulse = 1 + Math.sin(this.time * 12) * 0.06;
      ctx.strokeStyle = '#00f5d4';
      ctx.fillStyle = 'rgba(0, 245, 212, 0.18)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, 27 * pulse, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Spinout cartoon stars
    if (r.spinTimer > 0) {
      for (let i = 0; i < 3; i++) {
        const a = this.time * 8 + (i * Math.PI * 2) / 3;
        ctx.fillStyle = '#ffbe0b';
        ctx.beginPath();
        ctx.arc(Math.cos(a) * 20, Math.sin(a) * 20, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  drawMotoGP(ctx, col, lean) {
    const ly = lean * 4.5;
    // Rear & Front Racing Slicks
    ctx.fillStyle = '#15181f';
    ctx.beginPath();
    ctx.roundRect(-20, -4.5, 11, 9, 3);
    ctx.roundRect(10, -4, 11, 8, 3);
    ctx.fill();

    // Exhaust pipe
    ctx.fillStyle = '#adb5bd';
    ctx.fillRect(-19, 3, 9, 2.8);

    // Aerodynamic MotoGP Fairing
    ctx.fillStyle = col.hex;
    ctx.strokeStyle = '#11141c';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(20, 0);
    ctx.quadraticCurveTo(14, -9, -2, -8);
    ctx.lineTo(-16, -5);
    ctx.lineTo(-16, 5);
    ctx.lineTo(-2, 8);
    ctx.quadraticCurveTo(14, 9, 20, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Racing stripe + windscreen
    ctx.fillStyle = col.accent;
    ctx.fillRect(-10, -2, 22, 4);
    ctx.fillStyle = '#1f2937';
    ctx.beginPath();
    ctx.ellipse(10, 0, 5, 4, 0, 0, Math.PI * 2);
    ctx.fill();

    // Handlebars
    ctx.strokeStyle = '#222';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(6, -10);
    ctx.lineTo(8, 10);
    ctx.stroke();

    // Rider leaning off the bike with knee slider out!
    if (Math.abs(lean) > 0.35) {
      ctx.fillStyle = col.hex;
      ctx.beginPath();
      ctx.ellipse(-2, ly * 2.1, 6, 4.5, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    // Rider shoulders
    ctx.fillStyle = '#1b1f2a';
    ctx.beginPath();
    ctx.ellipse(-3, ly, 8.5, 7, 0, 0, Math.PI * 2);
    ctx.fill();
    // Rider helmet
    ctx.fillStyle = col.accent === '#ffffff' ? '#f8f9fa' : col.hex;
    ctx.strokeStyle = '#11141c';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(2, ly, 6.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // Visor
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(5, ly, 3.6, -0.9, 0.9);
    ctx.fill();
  }

  drawVespa(ctx, col, lean) {
    const ly = lean * 3.5;
    // Small wheels
    ctx.fillStyle = '#1a1d24';
    ctx.fillRect(-18, -3.5, 9, 7);
    ctx.fillRect(10, -3.5, 9, 7);

    // Classic curvy Vespa rear cowl & legshield
    ctx.fillStyle = col.hex;
    ctx.strokeStyle = '#141821';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.ellipse(-7, 0, 12, 9.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Floorboard + front shield
    ctx.fillStyle = col.hex;
    ctx.beginPath();
    ctx.roundRect(-2, -6.5, 16, 13, 5);
    ctx.fill();
    ctx.stroke();

    // Chrome headlight
    ctx.fillStyle = '#fff3b0';
    ctx.beginPath();
    ctx.arc(15, 0, 4, 0, Math.PI * 2);
    ctx.fill();

    // Retro brown leather seat
    ctx.fillStyle = '#6c3f23';
    ctx.beginPath();
    ctx.roundRect(-12, -5, 13, 10, 4);
    ctx.fill();

    // Rider with open-face helmet
    ctx.fillStyle = '#264653';
    ctx.beginPath();
    ctx.ellipse(-4, ly, 7, 7.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#f8f9fa';
    ctx.strokeStyle = '#141821';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(-1, ly, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // Stripe on helmet
    ctx.fillStyle = col.hex;
    ctx.fillRect(-6, ly - 1.5, 10, 3);
  }

  drawOfficeChair(ctx, col, lean, boosting) {
    const ly = lean * 3.5;
    // 5-star caster legs
    ctx.strokeStyle = '#1e2430';
    ctx.lineWidth = 3;
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + this.time * (boosting ? 14 : 3);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a) * 15, Math.sin(a) * 15);
      ctx.stroke();
    }

    // Fire extinguisher strapped to back!
    ctx.fillStyle = '#d90429';
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.roundRect(-20, -5, 11, 10, 3);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#e5e5e5';
    ctx.fillRect(-23, -2, 4, 4);

    // Seat cushion
    ctx.fillStyle = '#2b3040';
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(-11, -11, 22, 22, 6);
    ctx.fill();
    ctx.stroke();

    // Armrests
    ctx.fillStyle = '#11141c';
    ctx.fillRect(-6, -13, 14, 3);
    ctx.fillRect(-6, 10, 14, 3);

    // Office worker in shirt + tie + helmet!
    ctx.fillStyle = col.hex;
    ctx.beginPath();
    ctx.ellipse(0, ly, 8, 9, 0, 0, Math.PI * 2);
    ctx.fill();
    // Tie fluttering forward
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(3, ly, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#111';
    ctx.stroke();
    ctx.fillStyle = col.hex;
    ctx.fillRect(0, ly - 1.5, 6, 3);
  }

  drawApeCar(ctx, col, lean) {
    // 3-wheeler Italian Ape Car pickup!
    // Front single wheel + rear twin wheels
    ctx.fillStyle = '#14171f';
    ctx.fillRect(14, -3.5, 8, 7);
    ctx.fillRect(-19, -13, 9, 5);
    ctx.fillRect(-19, 8, 9, 5);

    // Flatbed truck cargo box in rear
    ctx.fillStyle = '#495057';
    ctx.strokeStyle = '#141821';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.roundRect(-21, -12, 20, 24, 3);
    ctx.fill();
    ctx.stroke();

    // Giant Espresso mug cargo in the bed!
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(-11, 0, 6.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#4a2511';
    ctx.beginPath();
    ctx.arc(-11, 0, 4.5, 0, Math.PI * 2);
    ctx.fill();

    // Iconic Ape Car cab in front
    ctx.fillStyle = col.hex;
    ctx.beginPath();
    ctx.roundRect(-1, -11, 18, 22, 5);
    ctx.fill();
    ctx.stroke();

    // Windshield
    ctx.fillStyle = '#90e0ef';
    ctx.beginPath();
    ctx.roundRect(8, -8.5, 6, 17, 2);
    ctx.fill();

    // Racing number stripe on roof
    ctx.fillStyle = col.accent;
    ctx.fillRect(1, -2.5, 7, 5);
  }

  drawShoppingCart(ctx, col, lean) {
    const ly = lean * 3;
    // Twin V12 exhaust pipes sticking out back!
    ctx.fillStyle = '#adb5bd';
    ctx.fillRect(-23, -7, 8, 3.5);
    ctx.fillRect(-23, 3.5, 8, 3.5);

    // Metallic shopping cart basket
    ctx.fillStyle = 'rgba(200, 215, 230, 0.72)';
    ctx.strokeStyle = '#495057';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(19, -8);
    ctx.lineTo(19, 8);
    ctx.lineTo(-16, 11);
    ctx.lineTo(-16, -11);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Wire grid lines
    ctx.strokeStyle = 'rgba(60, 70, 85, 0.55)';
    ctx.lineWidth = 1.2;
    for (let x = -10; x <= 14; x += 6) {
      ctx.beginPath();
      ctx.moveTo(x, -9);
      ctx.lineTo(x, 9);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(-15, 0);
    ctx.lineTo(18, 0);
    ctx.stroke();

    // Red push handle
    ctx.fillStyle = '#ef233c';
    ctx.fillRect(-19, -11, 4, 22);

    // Rider crouched inside the cart!
    ctx.fillStyle = col.hex;
    ctx.beginPath();
    ctx.ellipse(-2, ly, 7.5, 7, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = col.accent === '#ffffff' ? '#ffffff' : col.hex;
    ctx.strokeStyle = '#111';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(3, ly, 5.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  drawGraziella(ctx, col, lean) {
    const ly = lean * 4;
    // Thin bicycle wheels
    ctx.fillStyle = '#181b22';
    ctx.fillRect(-20, -2.2, 12, 4.4);
    ctx.fillRect(8, -2.2, 12, 4.4);

    // Twin blue nitro tanks on rear rack
    ctx.fillStyle = '#00bbf9';
    ctx.fillRect(-17, -6.5, 9, 3.5);
    ctx.fillRect(-17, 3, 9, 3.5);

    // Frame tube
    ctx.strokeStyle = col.hex;
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(-14, 0);
    ctx.lineTo(12, 0);
    ctx.stroke();

    // Front wicker basket!
    ctx.fillStyle = '#dda15e';
    ctx.strokeStyle = '#9c6644';
    ctx.lineWidth = 1.4;
    ctx.fillRect(10, -7, 8, 14);
    ctx.strokeRect(10, -7, 8, 14);

    // Handlebars + shiny bell
    ctx.strokeStyle = '#ced4da';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(8, -11);
    ctx.lineTo(8, 11);
    ctx.stroke();
    ctx.fillStyle = '#ffbe0b';
    ctx.beginPath();
    ctx.arc(8, -7, 2.6, 0, Math.PI * 2);
    ctx.fill();

    // Rider
    ctx.fillStyle = col.hex;
    ctx.beginPath();
    ctx.ellipse(-3, ly, 7, 7.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#141821';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(1, ly, 5.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  drawRacerOverlay(ctx, r, isLocal, yLift = 0) {
    const col = getColorById(r.color);
    ctx.save();
    ctx.translate(r.x, r.y);

    // Nameplate + position badge above bike
    const label = `${r.position}° ${r.name}`;
    ctx.font = isLocal ? '800 12px system-ui, sans-serif' : '700 11px system-ui, sans-serif';
    const tw = ctx.measureText(label).width;
    const bw = tw + 14;
    const by = -32 - yLift;

    ctx.fillStyle = isLocal ? 'rgba(20, 25, 38, 0.88)' : 'rgba(20, 25, 38, 0.72)';
    ctx.beginPath();
    ctx.roundRect(-bw / 2, by - 10, bw, 18, 9);
    ctx.fill();

    ctx.strokeStyle = isLocal ? '#ffbe0b' : col.hex;
    ctx.lineWidth = isLocal ? 2 : 1.3;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 0, by - 1);

    // Comic speech bubble (horn / item / hit!)
    if (r.bubbleText && r.bubbleTimer > 0) {
      const alpha = Math.min(1, r.bubbleTimer * 2.5);
      ctx.globalAlpha = alpha;
      ctx.font = '900 12px system-ui, sans-serif';
      const mw = ctx.measureText(r.bubbleText).width + 18;
      const my = by - 26;

      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#141926';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.roundRect(-mw / 2, my - 12, mw, 24, 10);
      ctx.fill();
      ctx.stroke();

      // Tail triangle
      ctx.beginPath();
      ctx.moveTo(-4, my + 11);
      ctx.lineTo(0, my + 18);
      ctx.lineTo(5, my + 11);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#141926';
      ctx.fillText(r.bubbleText, 0, my);
      ctx.globalAlpha = 1;
    }

    ctx.restore();
  }

  drawSpeedLines(ctx, W, H, color, alpha) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = 2.5;
    const cx = W * 0.5;
    const cy = H * 0.5;
    const maxR = Math.hypot(cx, cy);
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2 + Math.sin(this.time * 18 + i) * 0.04;
      const r1 = maxR * (0.64 + ((this.time * 2.4 + i * 0.37) % 0.2));
      const r2 = maxR * 1.05;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
      ctx.stroke();
    }
    ctx.restore();
  }

  renderMinimap(state, focusId) {
    if (!this.mctx || !this.track) return;
    const ctx = this.mctx;
    const W = this.minimap.width;
    const H = this.minimap.height;
    ctx.clearRect(0, 0, W, H);

    const pad = 16;
    const scale = Math.min((W - pad * 2) / this.track.worldW, (H - pad * 2) / this.track.worldH);
    const ox = (W - this.track.worldW * scale) * 0.5;
    const oy = (H - this.track.worldH * scale) * 0.5;

    // Track outline
    const samples = this.track.samples;
    ctx.beginPath();
    for (let i = 0; i < samples.length; i += 3) {
      const x = ox + samples[i].x * scale;
      const y = oy + samples[i].y * scale;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
    ctx.lineWidth = 9;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.82)';
    ctx.lineWidth = 3.5;
    ctx.stroke();

    // Start/Finish marker
    const sp = samples[0];
    ctx.fillStyle = '#ffbe0b';
    ctx.beginPath();
    ctx.arc(ox + sp.x * scale, oy + sp.y * scale, 4.5, 0, Math.PI * 2);
    ctx.fill();

    // Racer dots
    for (const r of state.racers) {
      const rx = ox + r.x * scale;
      const ry = oy + r.y * scale;
      const col = getColorById(r.color);
      const isMe = r.id === focusId;

      if (isMe) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(rx, ry, 7, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = col.hex;
      ctx.beginPath();
      ctx.arc(rx, ry, isMe ? 5 : 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
