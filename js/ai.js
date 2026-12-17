// Lively AI bot drivers for filling the MotoGP grid (and victory autopilot)

import { INPUT_BITS } from './constants.js';
import { wrapAngle } from './physics.js';

const botMemory = new Map();

function getMem(racerId) {
  let m = botMemory.get(racerId);
  if (!m) {
    // Stable pseudo-random personality per bot
    let hash = 0;
    for (let i = 0; i < racerId.length; i++) hash = (hash * 31 + racerId.charCodeAt(i)) | 0;
    const rng = (offset) => (Math.abs(Math.sin(hash * 12.9898 + offset * 78.233)) % 1);
    m = {
      prefLat: (rng(1) - 0.5) * 84, // preferred lane
      laneTimer: 2 + rng(2) * 3,
      skill: 0.90 + rng(3) * 0.13, // slightly varied pace
      itemDelay: 0,
      hornTimer: 4 + rng(4) * 8,
      releaseDriftTimer: 0,
    };
    botMemory.set(racerId, m);
  }
  return m;
}

export function resetBotMemory() {
  botMemory.clear();
}

export function computeBotInput(racer, state, track, dt) {
  const mem = getMem(racer.id);
  let mask = 0;

  // Countdown: rev randomly for occasional holeshot
  if (state.phase === 'countdown') {
    if (state.countdown < 1.1 && mem.skill > 0.96) {
      mask |= INPUT_BITS.UP;
    }
    return mask;
  }

  // Periodically vary preferred racing line for pack battles
  mem.laneTimer -= dt;
  if (mem.laneTimer <= 0) {
    mem.laneTimer = 2.2 + Math.random() * 2.8;
    mem.prefLat = (Math.random() - 0.5) * (track.halfWidth * 1.15);
  }

  // Look ahead along track spline proportional to current speed
  const proj = track.projectPoint(racer.x, racer.y, racer.trackIdx);
  const lookAhead = 135 + Math.min(180, racer.speed * 0.36);
  const farAhead = track.sampleAtS(proj.s + lookAhead * 1.55, 0);

  // Bias target toward inside apex of upcoming corner
  let targetLat = mem.prefLat;
  if (Math.abs(farAhead.curvature) > 0.0032) {
    const apexSign = farAhead.curvature > 0 ? 1 : -1;
    targetLat = apexSign * (track.halfWidth * 0.52);
  }

  // Steer around oil traps right ahead
  for (const tr of state.traps) {
    const dx = tr.x - racer.x;
    const dy = tr.y - racer.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 170) {
      const fx = Math.cos(racer.angle);
      const fy = Math.sin(racer.angle);
      if (dx * fx + dy * fy > 20) {
        const side = -dx * fy + dy * fx;
        targetLat += side >= 0 ? -65 : 65;
        targetLat = Math.max(-track.halfWidth * 0.85, Math.min(track.halfWidth * 0.85, targetLat));
        break;
      }
    }
  }

  const target = track.sampleAtS(proj.s + lookAhead, targetLat);
  const desiredAngle = Math.atan2(target.y - racer.y, target.x - racer.x);
  const angleErr = wrapAngle(desiredAngle - racer.angle);

  // Steering
  if (angleErr < -0.08) mask |= INPUT_BITS.LEFT;
  else if (angleErr > 0.08) mask |= INPUT_BITS.RIGHT;

  // Gentle rubber-banding against human leader so races stay exciting!
  const humans = state.racers.filter((r) => !r.isBot && !r.finished);
  let throttleChance = mem.skill;
  if (humans.length > 0 && !racer.finished) {
    const bestHuman = Math.max(...humans.map((h) => h.totalProgress));
    const gap = racer.totalProgress - bestHuman;
    if (gap > 0.14) throttleChance *= 0.82; // let humans catch up if way behind
    else if (gap < -0.18) throttleChance = Math.min(1.0, throttleChance + 0.12);
  }

  // Throttle & corner braking
  const sharpTurn = Math.abs(angleErr) > 0.85 || Math.abs(farAhead.curvature) > 0.0085;
  if (sharpTurn && racer.speed > 410 && Math.abs(angleErr) > 0.55) {
    // Feather throttle into hairpin
    if (Math.abs(angleErr) > 1.15) mask |= INPUT_BITS.DOWN;
  } else {
    // Pulse throttle smoothly based on skill so bots have varied pace
    const cycle = (state.tick + racer.gridSlot * 7) % 10;
    if (cycle < Math.round(throttleChance * 10) || racer.boostTimer > 0) {
      mask |= INPUT_BITS.UP;
    }
  }

  // Drift in medium/sharp corners & release once charged for mini-turbo
  if (mem.releaseDriftTimer > 0) {
    mem.releaseDriftTimer -= dt;
  } else if (
    !racer.finished &&
    racer.speed > 260 &&
    Math.abs(angleErr) > 0.36 &&
    Math.abs(proj.lat) < track.halfWidth * 0.85
  ) {
    if (racer.driftCharge > 1.35 && Math.abs(angleErr) < 0.5) {
      // Release to cash in mini-turbo!
      mem.releaseDriftTimer = 0.25;
    } else {
      mask |= INPUT_BITS.DRIFT;
    }
  }

  // Smart item usage
  if (!racer.finished && racer.item && racer.itemRouletteTimer <= 0) {
    if (mem.itemDelay <= 0) {
      mem.itemDelay = 0.7 + Math.random() * 1.4;
    } else {
      mem.itemDelay -= dt;
      if (mem.itemDelay <= 0) {
        const useNow =
          racer.item === 'teams' ||
          racer.item === 'shield' ||
          racer.item === 'mail' ||
          (racer.item === 'espresso' && Math.abs(angleErr) < 0.22) ||
          (racer.item === 'extinguisher' && Math.abs(angleErr) < 0.25) ||
          (racer.item === 'oil' && Math.random() < 0.5);
        if (useNow) {
          mask |= INPUT_BITS.ITEM;
        } else {
          mem.itemDelay = 0.5;
        }
      }
    }
  }

  // Occasional cheeky bot horn when close to another rider
  mem.hornTimer -= dt;
  if (!racer.finished && mem.hornTimer <= 0) {
    mem.hornTimer = 6 + Math.random() * 10;
    const nearby = state.racers.some(
      (o) => o.id !== racer.id && Math.hypot(o.x - racer.x, o.y - racer.y) < 110
    );
    if (nearby && Math.random() < 0.45) {
      mask |= INPUT_BITS.HORN;
    }
  }

  return mask;
}
