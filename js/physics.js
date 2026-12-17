// Deterministic MotoGP arcade physics, drifting, slipstream, items, traps, and lap progression

import {
  INPUT_BITS,
  getVehicleById,
  HORN_BUBBLES,
  HIT_BUBBLES,
  randomFrom,
} from './constants.js';

export function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function createRacer(entry, slotIndex, track) {
  const slot = track.getGridSlot(slotIndex);
  const veh = getVehicleById(entry.vehicle);
  return {
    id: entry.id,
    name: entry.name,
    isBot: !!entry.isBot,
    vehicle: veh.id,
    color: entry.color,
    gridSlot: slotIndex,

    // Spatial state
    x: slot.x,
    y: slot.y,
    vx: 0,
    vy: 0,
    angle: slot.angle,
    speed: 0,
    lean: 0, // -1 left .. +1 right
    wheelSpin: 0,

    // Track projection & lap state
    trackIdx: slot.idx,
    u: slot.u,
    prevU: slot.u,
    lat: 0,
    surface: 'asphalt',
    lap: 0, // 0 before crossing start line, 1..totalLaps during race
    checkpoint: 0, // 0..3
    totalProgress: slot.u - 1, // negative before start line
    position: slotIndex + 1,
    lapStartTime: 0,
    bestLapTime: null,
    lastLapTime: null,
    finished: false,
    finishTime: null,
    wrongWay: false,

    // Arcade mechanics
    drifting: false,
    driftDir: 0,
    driftCharge: 0,
    boostTimer: 0,
    boostPower: 1.0,
    wheelieTimer: 0,
    wheelieCooldown: 0,
    spinTimer: 0,
    spinAngle: 0,
    invulnTimer: 0,
    shieldTimer: 0,
    slowTimer: 0,
    slipstream: 0, // 0..1
    revMeter: 0, // during countdown for holeshot launch
    hornCooldown: 0,
    padCooldown: 0,
    resetCooldown: 0,

    // Items
    item: null,
    itemRouletteTimer: 0,
    pendingItem: null,
    prevInputMask: 0,

    // Bubble / cosmetic state
    bubbleText: '',
    bubbleTimer: 0,
  };
}

export function createRaceState(track, gridEntries, config) {
  const racers = gridEntries.map((entry, idx) => createRacer(entry, idx, track));
  const itemBoxes = track.itemBoxSpawns.map((b) => ({
    id: b.id,
    x: b.x,
    y: b.y,
    cooldown: 0,
  }));

  return {
    tick: 0,
    phase: 'countdown', // 'countdown' | 'racing' | 'finished'
    countdown: 3.6, // 5 lights -> GO
    lastLightCount: 0,
    raceTimer: 0,
    finishCountdown: null, // starts ticking after 1st finishes
    postFinishTimer: null, // brief celebration coast before Podium
    totalLaps: config.laps || track.defaultLaps,
    itemsEnabled: config.itemsEnabled !== false,
    trackId: track.id,
    racers,
    itemBoxes,
    traps: [], // { id, type: 'oil'|'foam', x, y, vx, vy, radius, ownerId, ttl }
    missiles: [], // { id, x, y, angle, speed, s, lat, ownerId, targetId, ttl }
    nextEntityId: 1,
    events: [], // transient events flushed each network snapshot
  };
}

function pickWeightedItem(rank, totalRacers) {
  const rel = totalRacers > 1 ? (rank - 1) / (totalRacers - 1) : 0.5;
  let table;
  if (rel <= 0.2) {
    // Leader
    table = [
      ['oil', 44],
      ['shield', 28],
      ['extinguisher', 16],
      ['espresso', 12],
    ];
  } else if (rel <= 0.6) {
    // Mid-pack
    table = [
      ['espresso', 24],
      ['mail', 26],
      ['oil', 18],
      ['extinguisher', 16],
      ['shield', 12],
      ['teams', 4],
    ];
  } else {
    // Trailing — comeback items!
    table = [
      ['espresso', 28],
      ['teams', 26],
      ['mail', 24],
      ['extinguisher', 16],
      ['shield', 6],
    ];
  }
  const sum = table.reduce((a, b) => a + b[1], 0);
  let r = Math.random() * sum;
  for (const [id, w] of table) {
    r -= w;
    if (r <= 0) return id;
  }
  return 'espresso';
}

export function stepRacerMovement(racer, mask, track, dt, isRacing, totalLaps, raceTimer, onEvent) {
  const veh = getVehicleById(racer.vehicle);
  const up = !!(mask & INPUT_BITS.UP);
  const down = !!(mask & INPUT_BITS.DOWN);
  const left = !!(mask & INPUT_BITS.LEFT);
  const right = !!(mask & INPUT_BITS.RIGHT);
  const driftBtn = !!(mask & INPUT_BITS.DRIFT);
  const itemBtn = !!(mask & INPUT_BITS.ITEM);
  const hornBtn = !!(mask & INPUT_BITS.HORN);
  const resetBtn = !!(mask & INPUT_BITS.RESET);

  const prevItemBtn = !!(racer.prevInputMask & INPUT_BITS.ITEM);
  const prevHornBtn = !!(racer.prevInputMask & INPUT_BITS.HORN);
  const prevResetBtn = !!(racer.prevInputMask & INPUT_BITS.RESET);
  const itemPressed = itemBtn && !prevItemBtn;
  const hornPressed = hornBtn && !prevHornBtn;
  const resetPressed = resetBtn && !prevResetBtn;
  racer.prevInputMask = mask;

  // Timers
  if (racer.boostTimer > 0) racer.boostTimer = Math.max(0, racer.boostTimer - dt);
  if (racer.wheelieTimer > 0) racer.wheelieTimer = Math.max(0, racer.wheelieTimer - dt);
  if (racer.wheelieCooldown > 0) racer.wheelieCooldown = Math.max(0, racer.wheelieCooldown - dt);
  if (racer.invulnTimer > 0) racer.invulnTimer = Math.max(0, racer.invulnTimer - dt);
  if (racer.shieldTimer > 0) racer.shieldTimer = Math.max(0, racer.shieldTimer - dt);
  if (racer.slowTimer > 0) racer.slowTimer = Math.max(0, racer.slowTimer - dt);
  if (racer.hornCooldown > 0) racer.hornCooldown = Math.max(0, racer.hornCooldown - dt);
  if (racer.padCooldown > 0) racer.padCooldown = Math.max(0, racer.padCooldown - dt);
  if (racer.resetCooldown > 0) racer.resetCooldown = Math.max(0, racer.resetCooldown - dt);
  if (racer.bubbleTimer > 0) {
    racer.bubbleTimer = Math.max(0, racer.bubbleTimer - dt);
    if (racer.bubbleTimer === 0) racer.bubbleText = '';
  }

  // Horn allowed anytime (even on grid!)
  if (hornPressed && racer.hornCooldown <= 0) {
    racer.hornCooldown = 0.85;
    const text = randomFrom(HORN_BUBBLES);
    racer.bubbleText = text;
    racer.bubbleTimer = 1.4;
    if (onEvent) onEvent({ type: 'horn', id: racer.id, vehicle: racer.vehicle, text });
  }

  // During countdown: stay locked on grid, build holeshot rev meter
  if (!isRacing) {
    if (up) {
      racer.revMeter = Math.min(1, racer.revMeter + dt * 0.72);
    } else {
      racer.revMeter = Math.max(0, racer.revMeter - dt * 1.15);
    }
    racer.speed = 0;
    racer.vx = 0;
    racer.vy = 0;
    return { itemUsed: false };
  }

  // Quick Unstuck / Straighten Bike (R key or tapping Wrong Way banner)
  if (resetPressed && racer.resetCooldown <= 0 && !racer.finished) {
    const pNow = track.projectPoint(racer.x, racer.y, racer.trackIdx);
    racer.x = pNow.cx;
    racer.y = pNow.cy;
    racer.lat = 0;
    racer.surface = 'asphalt';
    racer.angle = Math.atan2(pNow.ty, pNow.tx);
    racer.vx = pNow.tx * 90;
    racer.vy = pNow.ty * 90;
    racer.speed = 90;
    racer.spinTimer = 0;
    racer.spinAngle = 0;
    racer.drifting = false;
    racer.driftCharge = 0;
    racer.wrongWay = false;
    racer.invulnTimer = 0.85;
    racer.resetCooldown = 2.5;
    racer.bubbleText = 'RADDRIZZATO! 🔧';
    racer.bubbleTimer = 1.1;
    if (onEvent) onEvent({ type: 'reset_bike', id: racer.id, x: racer.x, y: racer.y });
    return { itemUsed: false };
  }

  // Handle spinout state
  if (racer.spinTimer > 0) {
    racer.spinTimer = Math.max(0, racer.spinTimer - dt);
    racer.spinAngle += dt * 13.5;
    racer.vx *= Math.exp(-3.4 * dt);
    racer.vy *= Math.exp(-3.4 * dt);
    racer.drifting = false;
    racer.driftCharge = 0;
    racer.wheelieTimer = 0;
    if (racer.spinTimer === 0) {
      racer.spinAngle = 0;
      racer.invulnTimer = 0.9;
    }
  } else {
    racer.spinAngle = 0;
    const steerInput = (right ? 1 : 0) - (left ? 1 : 0);

    // Current forward/lateral decomposition
    const fx = Math.cos(racer.angle);
    const fy = Math.sin(racer.angle);
    const rx = -fy;
    const ry = fx;
    let vFwd = racer.vx * fx + racer.vy * fy;
    let vLat = racer.vx * rx + racer.vy * ry;

    // Surface modifiers
    const onGravel = racer.surface === 'gravel' && racer.boostTimer <= 0 && racer.shieldTimer <= 0;
    const surfaceSpeedMult = onGravel ? 0.56 : racer.surface === 'curb' ? 0.97 : 1.0;

    // Max speed calculation
    let maxSpd = veh.maxSpeed * surfaceSpeedMult;
    if (racer.boostTimer > 0) {
      maxSpd = Math.max(maxSpd, veh.maxSpeed * (1.26 + 0.12 * racer.boostPower));
    }
    if (racer.slipstream > 0.35) {
      maxSpd *= 1 + 0.16 * ((racer.slipstream - 0.35) / 0.65);
    }
    if (racer.wheelieTimer > 0) {
      maxSpd *= 1.09;
    }
    if (racer.slowTimer > 0) {
      maxSpd *= 0.62;
    }

    // Drift state machine
    const canDrift = driftBtn && vFwd > 195 && !onGravel && racer.wheelieTimer <= 0;
    if (canDrift && (!racer.drifting ? steerInput !== 0 : true)) {
      if (!racer.drifting) {
        racer.drifting = true;
        racer.driftDir = steerInput;
        racer.driftCharge = 0;
      }
      // Charge drift faster when leaning into the drift
      const chargeRate = steerInput === racer.driftDir ? 1.15 : 0.65;
      racer.driftCharge = Math.min(2.3, racer.driftCharge + dt * chargeRate);
    } else if (racer.drifting) {
      // Released drift -> award mini-turbo if charged!
      if (racer.driftCharge >= 1.9) {
        racer.boostTimer = Math.max(racer.boostTimer, 1.35);
        racer.boostPower = 1.45;
        racer.wheelieTimer = Math.max(racer.wheelieTimer, 0.5);
        if (onEvent) onEvent({ type: 'drift_boost', id: racer.id, tier: 3 });
      } else if (racer.driftCharge >= 1.2) {
        racer.boostTimer = Math.max(racer.boostTimer, 0.85);
        racer.boostPower = 1.15;
        if (onEvent) onEvent({ type: 'drift_boost', id: racer.id, tier: 2 });
      } else if (racer.driftCharge >= 0.55) {
        racer.boostTimer = Math.max(racer.boostTimer, 0.45);
        racer.boostPower = 0.85;
        if (onEvent) onEvent({ type: 'drift_boost', id: racer.id, tier: 1 });
      }
      racer.drifting = false;
      racer.driftDir = 0;
      racer.driftCharge = 0;
    }

    // Steering authority (keep minimum responsiveness at low speed so players never get stuck!)
    const minSteerAuth = up || down ? 0.42 : 0.16;
    const speedFactor = Math.max(minSteerAuth, Math.min(1, Math.abs(vFwd) / 135));
    const reverseSign = vFwd < -20 ? -1 : 1;
    let turnRate = veh.turnRate;
    let effectiveSteer = steerInput;

    if (racer.drifting) {
      turnRate *= veh.driftTurnMult;
      // Blend locked drift direction with counter-steer control so player can modulate corner radius!
      effectiveSteer = racer.driftDir * 0.62 + steerInput * 0.62;
    }
    if (racer.wheelieTimer > 0) {
      turnRate *= 0.52;
    }

    racer.angle = wrapAngle(racer.angle + effectiveSteer * turnRate * speedFactor * reverseSign * dt);

    // Visual bike lean (-1..1)
    const targetLean = racer.drifting
      ? Math.max(-1, Math.min(1, racer.driftDir * 0.95 + steerInput * 0.25))
      : steerInput * speedFactor * 0.82;
    racer.lean += (targetLean - racer.lean) * Math.min(1, dt * 11);

    // Throttle / Brake / Boost acceleration
    const accel = veh.accel * (onGravel ? 0.68 : 1.0);
    if (racer.boostTimer > 0) {
      if (vFwd < maxSpd) {
        vFwd = Math.min(maxSpd, vFwd + accel * 2.2 * dt);
      }
    } else if (up) {
      // Smooth asymptotic approach to maxSpd
      const ratio = Math.max(0, vFwd / maxSpd);
      const curve = ratio < 1 ? 1 - 0.35 * ratio : -1.4 * (ratio - 1);
      vFwd += accel * curve * dt;
    } else if (down) {
      if (vFwd > 30) {
        vFwd -= accel * 1.65 * dt;
      } else {
        vFwd = Math.max(-165, vFwd - accel * 0.85 * dt);
      }
    } else {
      // Engine braking / coasting
      vFwd *= Math.exp(-1.55 * dt);
      if (Math.abs(vFwd) < 4) vFwd = 0;
    }

    // Clamp top speed gently so gravel/boost end decelerates smoothly
    if (vFwd > maxSpd) {
      vFwd += (maxSpd - vFwd) * Math.min(1, dt * (onGravel ? 5.2 : 3.2));
    }

    // Lateral grip (drift slides!)
    const latGrip = racer.drifting ? 3.05 : onGravel ? 4.2 : 9.4;
    vLat *= Math.exp(-latGrip * dt);

    // Reconstruct world velocity from updated heading
    const nfx = Math.cos(racer.angle);
    const nfy = Math.sin(racer.angle);
    const nrx = -nfy;
    const nry = nfx;
    racer.vx = nfx * vFwd + nrx * vLat;
    racer.vy = nfy * vFwd + nry * vLat;
  }

  // Integrate position
  racer.x += racer.vx * dt;
  racer.y += racer.vy * dt;
  racer.speed = Math.hypot(racer.vx, racer.vy);
  racer.wheelSpin += racer.speed * dt * 0.08;

  // Project onto track & enforce outer boundary walls
  const proj = track.projectPoint(racer.x, racer.y, racer.trackIdx);
  const maxLat = proj.halfWidth + track.outerMargin;

  if (proj.absLat > maxLat) {
    const sign = proj.lat >= 0 ? 1 : -1;
    racer.x = proj.cx + proj.nx * sign * maxLat;
    racer.y = proj.cy + proj.ny * sign * maxLat;

    // Bounce inward & slide smoothly along wall (never get stuck nose-first!)
    const outVel = (racer.vx * proj.nx + racer.vy * proj.ny) * sign;
    if (outVel > 0) {
      const restitution = track.isStreet ? 0.42 : 0.28;
      racer.vx -= proj.nx * sign * outVel * (1 + restitution);
      racer.vy -= proj.ny * sign * outVel * (1 + restitution);

      // Only scrub speed heavily on hard impacts, not mild barrier grazing
      if (outVel > 65) {
        racer.vx *= 0.88;
        racer.vy *= 0.88;
        racer.drifting = false;
        racer.driftCharge = 0;
      }
      if (outVel > 135 && onEvent) {
        onEvent({ type: 'wall_hit', id: racer.id, x: racer.x, y: racer.y });
      }
    }

    // Wall-slide assist: if pointing forward into the barrier, gently guide heading along track tangent
    const tangentAng = Math.atan2(proj.ty, proj.tx);
    const diffToTangent = wrapAngle(tangentAng - racer.angle);
    if (Math.abs(diffToTangent) < Math.PI * 0.58) {
      racer.angle = wrapAngle(racer.angle + diffToTangent * Math.min(1, dt * 6.5));
    }
  }

  racer.trackIdx = proj.idx;
  racer.lat = Math.max(-maxLat, Math.min(maxLat, proj.lat));
  racer.surface = proj.surface;

  // Wrong-way check
  const fwdDot = Math.cos(racer.angle) * proj.tx + Math.sin(racer.angle) * proj.ty;
  racer.wrongWay = racer.speed > 75 && fwdDot < -0.35 && !racer.finished;

  // Boost pad check
  if (racer.padCooldown <= 0) {
    for (const pad of track.boostPadsWorld) {
      const dx = racer.x - pad.x;
      const dy = racer.y - pad.y;
      if (dx * dx + dy * dy < (pad.radius + 16) * (pad.radius + 16)) {
        racer.boostTimer = Math.max(racer.boostTimer, 0.95);
        racer.boostPower = Math.max(racer.boostPower, 1.25);
        racer.padCooldown = 0.6;
        if (onEvent) onEvent({ type: 'boost_pad', id: racer.id, x: racer.x, y: racer.y });
        break;
      }
    }
  }

  // Checkpoint & Lap logic
  const prevU = racer.u;
  const currU = proj.u;
  racer.prevU = prevU;
  racer.u = currU;

  if (!racer.finished) {
    if (racer.lap >= 1) {
      if (racer.checkpoint === 0 && currU >= 0.2 && currU < 0.55) racer.checkpoint = 1;
      else if (racer.checkpoint === 1 && currU >= 0.45 && currU < 0.8) racer.checkpoint = 2;
      else if (racer.checkpoint === 2 && currU >= 0.72) racer.checkpoint = 3;
    }

    // Crossing Start/Finish line forward
    if (prevU > 0.82 && currU < 0.18) {
      if (racer.lap === 0) {
        racer.lap = 1;
        racer.checkpoint = 0;
        racer.lapStartTime = raceTimer;
      } else if (racer.checkpoint >= 3) {
        const lapTime = raceTimer - racer.lapStartTime;
        racer.lastLapTime = lapTime;
        if (racer.bestLapTime === null || lapTime < racer.bestLapTime) {
          racer.bestLapTime = lapTime;
        }
        racer.lapStartTime = raceTimer;
        racer.lap += 1;
        racer.checkpoint = 0;

        if (racer.lap > totalLaps) {
          racer.finished = true;
          racer.finishTime = raceTimer;
          if (onEvent) {
            onEvent({
              type: 'racer_finish',
              id: racer.id,
              name: racer.name,
              finishTime: raceTimer,
            });
          }
        } else if (racer.lap === totalLaps) {
          if (onEvent) onEvent({ type: 'final_lap', id: racer.id, lap: racer.lap });
        } else {
          if (onEvent) onEvent({ type: 'lap', id: racer.id, lap: racer.lap, lapTime });
        }
      }
    }

    // Smooth continuous race progress without wrap-around jump
    let effU = currU;
    if (racer.lap === 0 && currU > 0.5) {
      effU = currU - 1;
    } else if (racer.lap >= 1 && racer.checkpoint === 0 && currU > 0.8) {
      effU = currU - 1;
    }
    racer.totalProgress = racer.lap + effU;
  }

  // Item use OR Wheelie when pressing Space/Item button
  let itemUsed = false;
  if (itemPressed && racer.spinTimer <= 0 && !racer.finished) {
    if (racer.item && racer.itemRouletteTimer <= 0) {
      itemUsed = true;
    } else if (!racer.item && racer.wheelieCooldown <= 0 && racer.speed > 180 && !racer.drifting) {
      racer.wheelieTimer = 1.15;
      racer.wheelieCooldown = 2.0;
      if (onEvent) onEvent({ type: 'wheelie', id: racer.id });
    }
  }

  return { itemUsed };
}

function activateItem(state, racer, track, emit) {
  const item = racer.item;
  racer.item = null;
  if (!item) return;

  emit({ type: 'item_use', id: racer.id, item, x: racer.x, y: racer.y });

  if (item === 'espresso') {
    racer.boostTimer = 2.25;
    racer.boostPower = 1.65;
    racer.wheelieTimer = 0.85;
    racer.bubbleText = 'CAFFÈ TRIPLO!!';
    racer.bubbleTimer = 1.3;
  } else if (item === 'shield') {
    racer.shieldTimer = 5.2;
    racer.bubbleText = 'SONO IN FERIE!';
    racer.bubbleTimer = 1.5;
  } else if (item === 'oil') {
    const bx = racer.x - Math.cos(racer.angle) * 34;
    const by = racer.y - Math.sin(racer.angle) * 34;
    state.traps.push({
      id: state.nextEntityId++,
      type: 'oil',
      x: bx,
      y: by,
      vx: 0,
      vy: 0,
      radius: 22,
      ownerId: racer.id,
      safeTimer: 0.45,
      ttl: 28,
    });
  } else if (item === 'extinguisher') {
    racer.boostTimer = Math.max(racer.boostTimer, 1.35);
    racer.boostPower = 1.45;
    racer.bubbleText = 'ESTINTORE CO2!';
    racer.bubbleTimer = 1.2;
    // Drop 3 foam clouds behind
    for (let i = 0; i < 3; i++) {
      const dist = 36 + i * 26;
      const spread = (i - 1) * 18;
      const fx = Math.cos(racer.angle);
      const fy = Math.sin(racer.angle);
      const rx = -fy;
      const ry = fx;
      state.traps.push({
        id: state.nextEntityId++,
        type: 'foam',
        x: racer.x - fx * dist + rx * spread,
        y: racer.y - fy * dist + ry * spread,
        vx: -fx * 40,
        vy: -fy * 40,
        radius: 26,
        ownerId: racer.id,
        safeTimer: 0.5,
        ttl: 7.5,
      });
    }
  } else if (item === 'mail') {
    // Launch homing Urgent Mail missile targeting the racer directly ahead in standings
    // (if shooter is already 1st, launch forward down the track without weird U-turn!)
    const sorted = [...state.racers].filter((r) => !r.finished).sort((a, b) => a.position - b.position);
    const myIdx = sorted.findIndex((r) => r.id === racer.id);
    const target = myIdx > 0 ? sorted[myIdx - 1] : null;
    const proj = track.projectPoint(racer.x, racer.y, racer.trackIdx);
    const launchAngle = Math.atan2(proj.ty, proj.tx);
    state.missiles.push({
      id: state.nextEntityId++,
      x: racer.x + Math.cos(launchAngle) * 28,
      y: racer.y + Math.sin(launchAngle) * 28,
      angle: launchAngle,
      speed: 780,
      trackIdx: proj.idx,
      ownerId: racer.id,
      targetId: target ? target.id : null,
      ttl: 8.5,
    });
    racer.bubbleText = 'RISPONDI A TUTTI!';
    racer.bubbleTimer = 1.3;
  } else if (item === 'teams') {
    // Target 1st place (or 2nd if shooter is 1st)
    const sorted = [...state.racers].filter((r) => !r.finished).sort((a, b) => a.position - b.position);
    let target = sorted[0];
    if (target && target.id === racer.id) target = sorted[1];
    if (target) {
      if (target.shieldTimer > 0) {
        target.bubbleText = 'IN FERIE, RIFIUTO!';
        target.bubbleTimer = 1.6;
        emit({ type: 'teams_blocked', targetId: target.id, attackerId: racer.id });
      } else {
        target.slowTimer = 2.4;
        target.bubbleText = 'NOOO IL CAPO!!';
        target.bubbleTimer = 2.0;
        emit({
          type: 'teams_call',
          targetId: target.id,
          attackerId: racer.id,
          attackerName: racer.name,
        });
      }
    }
  }
}

export function stepRaceSimulation(state, track, inputsById, dt, botInputFn) {
  state.tick += 1;
  const emit = (ev) => state.events.push(ev);

  // Countdown phase (5 MotoGP red lights!)
  if (state.phase === 'countdown') {
    state.countdown -= dt;
    // Lights turn on at 3.2, 2.6, 2.0, 1.4, 0.8 -> GO at 0.0
    const lights = Math.min(5, Math.max(0, Math.floor((3.6 - state.countdown) / 0.62)));
    if (lights > state.lastLightCount && state.countdown > 0) {
      state.lastLightCount = lights;
      emit({ type: 'light', count: lights });
    }
    if (state.countdown <= 0) {
      state.phase = 'racing';
      state.countdown = 0;
      emit({ type: 'go' });
      // Grant holeshot boost if revving cleanly in the green sweet-spot (0.38..0.93)!
      for (const r of state.racers) {
        if (r.revMeter >= 0.38 && r.revMeter <= 0.93) {
          r.boostTimer = 0.65;
          r.boostPower = 1.1;
          r.bubbleText = 'PARTENZA RAZZO!';
          r.bubbleTimer = 1.2;
          emit({ type: 'holeshot', id: r.id });
        }
        r.revMeter = 0;
      }
    }
  } else if (state.phase === 'racing') {
    state.raceTimer += dt;
  }

  const isRacing = state.phase === 'racing';

  // Step item box respawn timers
  for (const box of state.itemBoxes) {
    if (box.cooldown > 0) box.cooldown = Math.max(0, box.cooldown - dt);
  }

  // Step every racer
  for (const r of state.racers) {
    let mask = 0;
    if (r.isBot || r.finished) {
      mask = botInputFn ? botInputFn(r, state, track, dt) : INPUT_BITS.UP;
    } else {
      mask = inputsById.get(r.id) || 0;
    }

    // Item roulette completion
    if (r.itemRouletteTimer > 0) {
      r.itemRouletteTimer = Math.max(0, r.itemRouletteTimer - dt);
      if (r.itemRouletteTimer === 0 && r.pendingItem) {
        r.item = r.pendingItem;
        r.pendingItem = null;
        emit({ type: 'item_ready', id: r.id, item: r.item });
      }
    }

    const { itemUsed } = stepRacerMovement(
      r,
      mask,
      track,
      dt,
      isRacing,
      state.totalLaps,
      state.raceTimer,
      emit
    );

    if (itemUsed && state.itemsEnabled) {
      activateItem(state, r, track, emit);
    }

    // Check item box pickup
    if (isRacing && state.itemsEnabled && !r.finished && !r.item && r.itemRouletteTimer <= 0) {
      for (const box of state.itemBoxes) {
        if (box.cooldown > 0) continue;
        const dx = r.x - box.x;
        const dy = r.y - box.y;
        if (dx * dx + dy * dy < 32 * 32) {
          box.cooldown = 4.2;
          r.itemRouletteTimer = 0.72;
          r.pendingItem = pickWeightedItem(r.position, state.racers.length);
          emit({ type: 'item_pickup', id: r.id, boxId: box.id });
          break;
        }
      }
    }
  }

  // Slipstream (Scia) calculation
  if (isRacing) {
    for (const r of state.racers) {
      if (r.finished || r.speed < 250 || r.spinTimer > 0) {
        r.slipstream = Math.max(0, r.slipstream - dt * 2.5);
        continue;
      }
      const fx = Math.cos(r.angle);
      const fy = Math.sin(r.angle);
      let drafting = false;
      for (const other of state.racers) {
        if (other.id === r.id || other.speed < 220) continue;
        const dx = other.x - r.x;
        const dy = other.y - r.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 42 && dist < 260) {
          const along = (dx * fx + dy * fy) / dist;
          const perp = Math.abs(-dx * fy + dy * fx);
          if (along > 0.9 && perp < 42) {
            drafting = true;
            break;
          }
        }
      }
      if (drafting) {
        r.slipstream = Math.min(1, r.slipstream + dt * 1.45);
      } else {
        r.slipstream = Math.max(0, r.slipstream - dt * 1.8);
      }
    }
  }

  // Bike-to-bike collisions (Spallate!)
  if (isRacing) {
    const rad = 16;
    const minDist = rad * 2;
    for (let i = 0; i < state.racers.length; i++) {
      for (let j = i + 1; j < state.racers.length; j++) {
        const a = state.racers[i];
        const b = state.racers[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > 0 && d2 < minDist * minDist) {
          const d = Math.sqrt(d2);
          const nx = dx / d;
          const ny = dy / d;
          const overlap = minDist - d;

          const wa = getVehicleById(a.vehicle).weight * (a.shieldTimer > 0 ? 3.2 : 1);
          const wb = getVehicleById(b.vehicle).weight * (b.shieldTimer > 0 ? 3.2 : 1);
          const totalW = wa + wb;

          a.x -= nx * overlap * (wb / totalW);
          a.y -= ny * overlap * (wb / totalW);
          b.x += nx * overlap * (wa / totalW);
          b.y += ny * overlap * (wa / totalW);

          // Relative velocity along normal
          const rvx = b.vx - a.vx;
          const rvy = b.vy - a.vy;
          const vn = rvx * nx + rvy * ny;
          if (vn < 0) {
            const impulse = -(1.45 * vn) / (1 / wa + 1 / wb);
            const boostExtra = a.shieldTimer > 0 || b.shieldTimer > 0 ? 140 : 45;
            a.vx -= (impulse / wa + (b.shieldTimer > 0 ? boostExtra : 0)) * nx;
            a.vy -= (impulse / wa + (b.shieldTimer > 0 ? boostExtra : 0)) * ny;
            b.vx += (impulse / wb + (a.shieldTimer > 0 ? boostExtra : 0)) * nx;
            b.vy += (impulse / wb + (a.shieldTimer > 0 ? boostExtra : 0)) * ny;

            if (Math.abs(vn) > 65) {
              emit({
                type: 'bump',
                a: a.id,
                b: b.id,
                x: (a.x + b.x) * 0.5,
                y: (a.y + b.y) * 0.5,
              });
            }
          }
        }
      }
    }
  }

  // Step Traps (Oil puddles & Extinguisher foam)
  for (let i = state.traps.length - 1; i >= 0; i--) {
    const tr = state.traps[i];
    tr.ttl -= dt;
    if (tr.safeTimer > 0) tr.safeTimer -= dt;
    tr.x += tr.vx * dt;
    tr.y += tr.vy * dt;
    tr.vx *= Math.exp(-3 * dt);
    tr.vy *= Math.exp(-3 * dt);

    if (tr.ttl <= 0) {
      state.traps.splice(i, 1);
      continue;
    }

    let consumed = false;
    for (const r of state.racers) {
      if (r.finished || r.spinTimer > 0 || r.invulnTimer > 0) continue;
      if (tr.ownerId === r.id && tr.safeTimer > 0) continue;
      const dx = r.x - tr.x;
      const dy = r.y - tr.y;
      const hitR = tr.radius + 14;
      if (dx * dx + dy * dy < hitR * hitR) {
        if (r.shieldTimer > 0) {
          consumed = true;
          emit({ type: 'trap_blocked', id: r.id, x: tr.x, y: tr.y });
          break;
        }
        if (tr.type === 'oil') {
          r.spinTimer = 1.1;
          r.bubbleText = randomFrom(HIT_BUBBLES);
          r.bubbleTimer = 1.4;
          consumed = true;
          emit({ type: 'spinout', id: r.id, cause: 'oil', x: r.x, y: r.y });
          break;
        } else if (tr.type === 'foam') {
          // Foam shoves & slows briefly without full spinout
          r.slowTimer = Math.max(r.slowTimer, 1.0);
          r.vx *= 0.65;
          r.vy *= 0.65;
          r.bubbleText = 'SCHIUMA OVUNQUE!';
          r.bubbleTimer = 1.2;
          consumed = true;
          emit({ type: 'foam_hit', id: r.id, x: r.x, y: r.y });
          break;
        }
      }
    }
    if (consumed) state.traps.splice(i, 1);
  }

  // Step Urgent Mail Homing Missiles (accurate track-hugging + smart lock-on!)
  for (let i = state.missiles.length - 1; i >= 0; i--) {
    const m = state.missiles[i];
    m.ttl -= dt;
    if (m.ttl <= 0) {
      state.missiles.splice(i, 1);
      continue;
    }

    const mProj = track.projectPoint(m.x, m.y, m.trackIdx ?? -1);
    m.trackIdx = mProj.idx;

    const target = state.racers.find((r) => r.id === m.targetId && !r.finished);
    let desiredAngle = m.angle;

    if (target) {
      const distToTarget = Math.hypot(target.x - m.x, target.y - m.y);
      // Forward spline distance to target so missile never cuts backward across hairpins!
      const du = ((target.u - mProj.u) % 1 + 1) % 1;
      if (distToTarget < 245 && (du < 0.14 || du > 0.96)) {
        // Direct lock-on homing!
        desiredAngle = Math.atan2(target.y - m.y, target.x - m.x);
      } else {
        // Follow track spline ahead cleanly
        const ahead = track.sampleAtS(mProj.s + 135, 0);
        desiredAngle = Math.atan2(ahead.y - m.y, ahead.x - m.x);
      }
    } else {
      const ahead = track.sampleAtS(mProj.s + 135, 0);
      desiredAngle = Math.atan2(ahead.y - m.y, ahead.x - m.x);
    }

    const diff = wrapAngle(desiredAngle - m.angle);
    m.angle = wrapAngle(m.angle + Math.max(-8.2 * dt, Math.min(8.2 * dt, diff)));
    m.x += Math.cos(m.angle) * m.speed * dt;
    m.y += Math.sin(m.angle) * m.speed * dt;

    // Hit detection
    let hit = false;
    for (const r of state.racers) {
      if (r.id === m.ownerId && m.ttl > 7.8) continue;
      if (r.finished) continue;
      const dx = r.x - m.x;
      const dy = r.y - m.y;
      if (dx * dx + dy * dy < 28 * 28) {
        hit = true;
        if (r.shieldTimer > 0) {
          r.bubbleText = 'MAIL IN SPAM! 🛡️';
          r.bubbleTimer = 1.4;
          emit({ type: 'mail_blocked', id: r.id, x: m.x, y: m.y });
        } else if (r.invulnTimer <= 0) {
          r.spinTimer = 1.25;
          r.vx *= 0.45;
          r.vy *= 0.45;
          r.bubbleText = 'MAIL URGENTE!! 📧';
          r.bubbleTimer = 1.6;
          emit({ type: 'spinout', id: r.id, cause: 'mail', x: r.x, y: r.y });
        }
        break;
      }
    }
    if (hit) state.missiles.splice(i, 1);
  }

  // Recompute race positions (1..N)
  const ranked = [...state.racers].sort((a, b) => {
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return b.totalProgress - a.totalProgress;
  });
  ranked.forEach((r, idx) => {
    r.position = idx + 1;
  });

  // Check overall race finish condition (with 2.2s celebration coast past the checkered flag!)
  if (state.phase === 'racing') {
    const humans = state.racers.filter((r) => !r.isBot);
    const allHumansFinished = humans.length > 0 ? humans.every((r) => r.finished) : false;
    const allFinished = state.racers.every((r) => r.finished);
    const anyFinished = state.racers.some((r) => r.finished);

    if (anyFinished && state.finishCountdown === null) {
      state.finishCountdown = 12.0; // 12 seconds after winner crosses line
    }
    if (state.finishCountdown !== null) {
      state.finishCountdown = Math.max(0, state.finishCountdown - dt);
    }

    const readyToEnd =
      allFinished || allHumansFinished || (state.finishCountdown !== null && state.finishCountdown <= 0);

    if (readyToEnd) {
      if (state.postFinishTimer === null) {
        // Assign final times to any remaining racers and coast for 2.2s celebration!
        ranked.forEach((r, idx) => {
          if (!r.finished) {
            r.finished = true;
            r.finishTime = state.raceTimer + 0.5 + idx * 0.4;
          }
        });
        state.postFinishTimer = 2.2;
      } else {
        state.postFinishTimer -= dt;
        if (state.postFinishTimer <= 0) {
          state.phase = 'finished';
          emit({ type: 'race_complete' });
        }
      }
    }
  }
}

export function packSnapshot(state) {
  const events = state.events.splice(0, state.events.length);
  return {
    t: 'snap',
    k: state.tick,
    p: state.phase,
    cd: Math.round(state.countdown * 100) / 100,
    rt: Math.round(state.raceTimer * 100) / 100,
    fc: state.finishCountdown !== null ? Math.round(state.finishCountdown * 10) / 10 : null,
    r: state.racers.map((r) => [
      r.id,
      Math.round(r.x * 10) / 10,
      Math.round(r.y * 10) / 10,
      Math.round(r.vx),
      Math.round(r.vy),
      Math.round(r.angle * 1000) / 1000,
      Math.round(r.lean * 100) / 100,
      r.lap,
      r.position,
      Math.round(r.totalProgress * 1000) / 1000,
      r.finished ? 1 : 0,
      r.finishTime !== null ? Math.round(r.finishTime * 100) / 100 : null,
      r.drifting ? 1 : 0,
      Math.round(r.driftCharge * 100) / 100,
      Math.round(r.boostTimer * 100) / 100,
      Math.round(r.spinTimer * 100) / 100,
      Math.round(r.shieldTimer * 100) / 100,
      Math.round(r.slowTimer * 100) / 100,
      Math.round(r.wheelieTimer * 100) / 100,
      Math.round(r.slipstream * 100) / 100,
      r.item || '',
      r.itemRouletteTimer > 0 ? 1 : 0,
      r.bubbleText || '',
      Math.round(r.bubbleTimer * 10) / 10,
      r.bestLapTime !== null ? Math.round(r.bestLapTime * 100) / 100 : null,
      r.checkpoint,
      r.surface === 'gravel' ? 2 : r.surface === 'curb' ? 1 : 0,
      r.wrongWay ? 1 : 0,
    ]),
    tr: state.traps.map((tr) => [tr.id, tr.type, Math.round(tr.x), Math.round(tr.y), tr.radius]),
    ms: state.missiles.map((m) => [
      m.id,
      Math.round(m.x),
      Math.round(m.y),
      Math.round(m.angle * 100) / 100,
      m.targetId || '',
    ]),
    bx: state.itemBoxes.map((b) => (b.cooldown > 0 ? 0 : 1)),
    ev: events,
  };
}
