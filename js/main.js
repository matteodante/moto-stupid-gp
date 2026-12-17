// Moto Stupid GP — Main Game Controller, Multiplayer Sync, HUD, Championship & Boss Key

import {
  MAX_PLAYERS,
  FIXED_DT,
  SNAP_RATE_MS,
  INPUT_BITS,
  VEHICLES,
  RIDER_COLORS,
  ITEMS,
  ITEM_KEYS,
  CHAMPIONSHIP_POINTS,
  FUNNY_NAMES,
  BOT_NAMES,
  LOBBY_TAUNTS,
  getVehicleById,
  getColorById,
  randomFrom,
} from './constants.js';
import { TRACK_DEFS, getTrack } from './tracks.js';
import {
  createRaceState,
  createRacer,
  stepRaceSimulation,
  stepRacerMovement,
  packSnapshot,
  wrapAngle,
} from './physics.js';
import { computeBotInput, resetBotMemory } from './ai.js';
import { sound } from './audio.js';
import { RaceRenderer } from './renderer.js';
import { NetworkManager } from './network.js';
import { renderQrToCanvas } from './qr.js';

// ==================== DOM HELPERS ====================
const $ = (id) => document.getElementById(id);

const screens = {
  home: $('screen-home'),
  lobby: $('screen-lobby'),
  race: $('screen-race'),
  results: $('screen-results'),
};

function showScreen(name) {
  Object.entries(screens).forEach(([k, el]) => {
    el.classList.toggle('active', k === name);
  });
}

function formatTime(sec) {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '—';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.floor((sec - Math.floor(sec)) * 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(2, '0')}`;
}

// ==================== APPLICATION STATE ====================
const savedProfile = (() => {
  try {
    return JSON.parse(localStorage.getItem('msgp_profile') || '{}');
  } catch {
    return {};
  }
})();

const profile = {
  name: (savedProfile.name && String(savedProfile.name).trim()) || randomFrom(FUNNY_NAMES),
  vehicle: savedProfile.vehicle || VEHICLES[0].id,
  color: savedProfile.color || RIDER_COLORS[0].id,
};

function saveProfile() {
  try {
    localStorage.setItem('msgp_profile', JSON.stringify(profile));
  } catch {}
}

let lobbyPlayers = [];
let settings = {
  trackId: TRACK_DEFS[0].id,
  mode: 'single', // 'single' | 'championship'
  laps: 3,
  itemsEnabled: true,
  bots: 'fill', // 'fill' | '0' | '2' | '4'
};

let championship = {
  active: false,
  round: 0, // 0..3
  trackOrder: TRACK_DEFS.map((t) => t.id),
  scores: {}, // id -> { id, name, color, vehicle, points }
};

let currentScreen = 'home';
let raceState = null;
let currentTrack = null;
let isSpectator = false;
let spectateIdx = 0;

let selectedTransport = 'relay'; // 'relay' (HTTPS 443 office-safe) | 'p2p'
let invitedBrokerIndex = 0;

// Mobile & Touch state
let isTouchDevice =
  window.matchMedia?.('(pointer: coarse)').matches || 'ontouchstart' in window || navigator.maxTouchPoints > 0;
let autoGas = isTouchDevice; // Auto-accelerate by default on phones for effortless 2-thumb racing!

function vibrate(pattern) {
  try {
    if (isTouchDevice && navigator.vibrate) navigator.vibrate(pattern);
  } catch {}
}

function updateDeviceClasses() {
  const portrait = window.innerHeight > window.innerWidth * 1.05;
  document.body.classList.toggle('is-touch', isTouchDevice);
  document.body.classList.toggle('is-portrait', portrait);
}

// Networking & input tracking
const remoteInputs = new Map(); // host: playerId -> held bitmask
const remotePendingEdges = new Map(); // host: playerId -> latched rising-edge pulse bits (ITEM/HORN/RESET)
const EDGE_BITS_MASK = INPUT_BITS.ITEM | INPUT_BITS.HORN | INPUT_BITS.RESET;

const keysDown = new Set();
const touchBits = new Set();
let prevLocalMask = 0;
let localPendingEdges = 0;
let lastSentMask = -1;
let lastInputSendTime = 0;
let lastSnapSendTime = 0;
let inputSeq = 0;

// Client-side interpolation & local prediction grace windows
const remoteTargets = new Map();
let localDriftGraceUntil = 0;
let localWheelieGraceUntil = 0;
let lastBannerTimeout = null;
let teamsPopupTimeout = null;
let rouletteSoundTimer = 0;
let missileWarnTimer = 0;

// Host background loop backup timer (keeps multiplayer alive if host tab is throttled)
let hostBgInterval = null;
let lastFrameTime = performance.now();
let simAccumulator = 0;

const renderer = new RaceRenderer($('race-canvas'), $('minimap-canvas'));

// ==================== NETWORK MANAGER ====================
const net = new NetworkManager({
  onClientHello(pid, msg) {
    const usedColors = new Set(lobbyPlayers.map((p) => p.color));
    let color = msg.color || RIDER_COLORS[0].id;
    if (usedColors.has(color)) {
      const free = RIDER_COLORS.find((c) => !usedColors.has(c.id));
      if (free) color = free.id;
    }

    const player = {
      id: pid,
      name: sanitizeName(msg.name) || 'Collega ' + pid.toUpperCase(),
      vehicle: getVehicleById(msg.vehicle).id,
      color,
      isHost: false,
      ready: false,
      ping: 1,
    };
    lobbyPlayers = lobbyPlayers.filter((p) => p.id !== pid);
    lobbyPlayers.push(player);

    const midRace = currentScreen === 'race' && raceState && raceState.phase !== 'finished';
    net.sendToClient(pid, {
      t: 'welcome',
      playerId: pid,
      roomCode: net.roomCode,
      inRace: midRace,
      lobby: packLobbyState(),
      raceInit: midRace ? packRaceInit() : null,
    });

    broadcastLobby();
    appendChat('Sistema', `${player.name} è entrato nel paddock!`, '#16a34a');
    net.broadcast({
      t: 'taunt',
      name: 'Sistema',
      color: '#16a34a',
      text: `${player.name} è entrato nel paddock!`,
    });
  },

  onClientMessage(pid, msg) {
    if (msg.t === 'input') {
      remoteInputs.set(pid, msg.m | 0);
      if (msg.e) {
        remotePendingEdges.set(pid, (remotePendingEdges.get(pid) || 0) | (msg.e & EDGE_BITS_MASK));
      }
    } else if (msg.t === 'dismiss_teams') {
      if (raceState) {
        const r = raceState.racers.find((x) => x.id === pid);
        if (r && r.slowTimer > 0) {
          r.slowTimer = Math.min(r.slowTimer, 0.25);
          r.bubbleText = 'CALL RIFIUTATA! 😎';
          r.bubbleTimer = 1.1;
        }
      }
    } else if (msg.t === 'profile') {
      const p = lobbyPlayers.find((x) => x.id === pid);
      if (p) {
        if (msg.name) p.name = sanitizeName(msg.name);
        if (msg.vehicle) p.vehicle = getVehicleById(msg.vehicle).id;
        if (msg.color) p.color = getColorById(msg.color).id;
        if (typeof msg.ready === 'boolean') p.ready = msg.ready;
        broadcastLobby();
      }
    } else if (msg.t === 'taunt') {
      const p = lobbyPlayers.find((x) => x.id === pid);
      if (p && typeof msg.text === 'string') {
        const clean = msg.text.slice(0, 60);
        const col = getColorById(p.color).hex;
        appendChat(p.name, clean, col);
        net.broadcast({ t: 'taunt', name: p.name, color: col, text: clean });
      }
    }
  },

  onPingUpdate(pid, rtt) {
    const p = lobbyPlayers.find((x) => x.id === pid);
    if (p) {
      p.ping = rtt;
      if (currentScreen === 'lobby') renderLobbyUI();
    }
  },

  onClientLeft(pid) {
    const leaving = lobbyPlayers.find((p) => p.id === pid);
    lobbyPlayers = lobbyPlayers.filter((p) => p.id !== pid);
    remoteInputs.delete(pid);

    // If mid-race, seamlessly turn disconnected player into a Bot so the race continues!
    if (raceState && currentScreen === 'race') {
      const r = raceState.racers.find((x) => x.id === pid);
      if (r) {
        r.isBot = true;
        r.name = r.name + ' (BOT)';
      }
    }

    if (leaving) {
      appendChat('Sistema', `${leaving.name} ha lasciato la stanza.`, '#ef233c');
      net.broadcast({
        t: 'taunt',
        name: 'Sistema',
        color: '#ef233c',
        text: `${leaving.name} ha lasciato la stanza.`,
      });
    }
    broadcastLobby();
  },

  onHostMessage(msg) {
    if (msg.t === 'lobby') {
      applyLobbyState(msg);
    } else if (msg.t === 'taunt') {
      appendChat(msg.name, msg.text, msg.color || '#141926');
    } else if (msg.t === 'start') {
      clientStartRace(msg);
    } else if (msg.t === 'snap') {
      clientReceiveSnapshot(msg);
    } else if (msg.t === 'finish') {
      showResultsScreen(msg.results, msg.championship);
    } else if (msg.t === 'back_lobby') {
      enterLobbyScreen();
    }
  },

  onHostDisconnected() {
    sound.stopEngine();
    stopHostBgLoop();
    raceState = null;
    net.destroy();
    enterHomeScreen('L\'host ha chiuso la stanza. Puoi crearne una nuova!');
  },

  onError(message) {
    if (currentScreen === 'home') {
      setHomeStatus(message, 'error');
    } else {
      appendChat('Rete', message, '#ef233c');
    }
  },
});

function sanitizeName(str) {
  return String(str || '')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, 16);
}

// ==================== UI BUILDERS (HOME & LOBBY) ====================
function initStaticUI() {
  // Home name
  const nameInput = $('input-name');
  nameInput.value = profile.name;
  nameInput.addEventListener('input', () => {
    profile.name = sanitizeName(nameInput.value) || 'Pilota';
    saveProfile();
  });

  $('btn-random-name').addEventListener('click', () => {
    profile.name = randomFrom(FUNNY_NAMES);
    nameInput.value = profile.name;
    saveProfile();
  });

  $('btn-test-horn').addEventListener('click', () => {
    sound.ensureContext();
    sound.playHorn(profile.vehicle);
  });

  // Render Home Colors
  const colWrap = $('home-colors');
  colWrap.innerHTML = '';
  for (const c of RIDER_COLORS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'color-swatch' + (c.id === profile.color ? ' selected' : '');
    btn.style.background = c.hex;
    btn.title = c.name;
    btn.dataset.color = c.id;
    btn.addEventListener('click', () => {
      profile.color = c.id;
      saveProfile();
      syncGarageSelections();
    });
    colWrap.appendChild(btn);
  }

  // Render Home Vehicles
  const vehWrap = $('home-vehicles');
  vehWrap.innerHTML = '';
  for (const v of VEHICLES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'vehicle-card' + (v.id === profile.vehicle ? ' selected' : '');
    btn.dataset.vehicle = v.id;
    const stars = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);
    btn.innerHTML = `
      <div class="veh-top">
        <span class="veh-emoji">${v.emoji}</span>
        <span class="veh-name">${v.name}</span>
      </div>
      <div class="veh-tag">${v.tagline}</div>
      <div class="veh-stats">
        <span>VEL ${stars(v.stats.speed)}</span>
        <span>DRIFT ${stars(v.stats.drift)}</span>
      </div>
    `;
    btn.addEventListener('click', () => {
      profile.vehicle = v.id;
      saveProfile();
      syncGarageSelections();
      sound.ensureContext();
      sound.playHorn(v.id);
    });
    vehWrap.appendChild(btn);
  }

  // Lobby Track Picker
  const trackWrap = $('lobby-tracks');
  trackWrap.innerHTML = '';
  for (const t of TRACK_DEFS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'track-card';
    btn.dataset.track = t.id;
    btn.innerHTML = `
      <div class="track-card-title">${t.emoji} ${t.name}</div>
      <div class="track-card-sub">${t.subtitle}</div>
    `;
    btn.addEventListener('click', () => {
      if (!net.isHost) return;
      settings.trackId = t.id;
      settings.laps = t.defaultLaps;
      $('set-laps').value = String(settings.laps);
      broadcastLobby();
    });
    trackWrap.appendChild(btn);
  }

  // Lobby Quick Garage
  const qVeh = $('lobby-quick-vehicles');
  qVeh.innerHTML = '';
  for (const v of VEHICLES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'qveh-btn';
    btn.dataset.vehicle = v.id;
    btn.title = v.name;
    btn.textContent = v.emoji;
    btn.addEventListener('click', () => {
      profile.vehicle = v.id;
      saveProfile();
      syncGarageSelections();
      pushProfileToLobby();
      sound.ensureContext();
      sound.playHorn(v.id);
    });
    qVeh.appendChild(btn);
  }

  const qCol = $('lobby-quick-colors');
  qCol.innerHTML = '';
  for (const c of RIDER_COLORS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'qcol-dot';
    btn.dataset.color = c.id;
    btn.style.background = c.hex;
    btn.title = c.name;
    btn.addEventListener('click', () => {
      profile.color = c.id;
      saveProfile();
      syncGarageSelections();
      pushProfileToLobby();
    });
    qCol.appendChild(btn);
  }

  $('btn-lobby-horn').addEventListener('click', () => {
    sound.ensureContext();
    sound.playHorn(profile.vehicle);
  });

  // Lobby Taunt Buttons
  const tauntWrap = $('lobby-taunt-buttons');
  tauntWrap.innerHTML = '';
  for (const txt of LOBBY_TAUNTS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'taunt-btn';
    btn.textContent = txt;
    btn.addEventListener('click', () => sendTaunt(txt));
    tauntWrap.appendChild(btn);
  }

  // Settings Selects
  $('set-mode').addEventListener('change', (e) => {
    if (!net.isHost) return;
    settings.mode = e.target.value;
    broadcastLobby();
  });
  $('set-laps').addEventListener('change', (e) => {
    if (!net.isHost) return;
    settings.laps = parseInt(e.target.value, 10) || 3;
    broadcastLobby();
  });
  $('set-items').addEventListener('change', (e) => {
    if (!net.isHost) return;
    settings.itemsEnabled = e.target.value === 'on';
    broadcastLobby();
  });
  $('set-bots').addEventListener('change', (e) => {
    if (!net.isHost) return;
    settings.bots = e.target.value;
    broadcastLobby();
  });

  // Transport toggle (Relay HTTPS 443 vs P2P)
  const syncTransportButtons = () => {
    $('btn-tr-relay').classList.toggle('active', selectedTransport === 'relay');
    $('btn-tr-p2p').classList.toggle('active', selectedTransport === 'p2p');
  };
  $('btn-tr-relay').addEventListener('click', () => {
    selectedTransport = 'relay';
    syncTransportButtons();
  });
  $('btn-tr-p2p').addEventListener('click', () => {
    selectedTransport = 'p2p';
    syncTransportButtons();
  });
  window._syncTransportButtons = syncTransportButtons;

  // Home CTA buttons
  $('btn-create-room').addEventListener('click', handleCreateRoom);
  $('btn-join-room').addEventListener('click', handleJoinRoom);
  $('input-room-code').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleJoinRoom();
  });
  $('btn-play-solo').addEventListener('click', handlePlaySolo);

  // Lobby CTA buttons + QR Code Invite Modal
  $('btn-copy-link').addEventListener('click', handleCopyInviteLink);
  $('btn-show-qr').addEventListener('click', openQrModal);
  $('btn-close-qr').addEventListener('click', closeQrModal);
  $('btn-qr-share').addEventListener('click', handleCopyInviteLink);
  $('qr-modal').addEventListener('click', (e) => {
    if (e.target === $('qr-modal')) closeQrModal();
  });

  // Portrait tip dismiss + Auto-Gas toggle
  $('btn-dismiss-portrait').addEventListener('click', (e) => {
    e.currentTarget.blur();
    $('portrait-tip').classList.add('dismissed');
  });
  const syncAutoGasUI = () => {
    const btn = $('btn-autogas');
    btn.classList.toggle('active', autoGas);
    btn.textContent = autoGas ? 'AUTO-GAS: ON' : 'AUTO-GAS: OFF';
    $('btn-touch-gas').classList.toggle('hidden', autoGas);
  };
  $('btn-autogas').addEventListener('click', (e) => {
    e.currentTarget.blur();
    autoGas = !autoGas;
    syncAutoGasUI();
  });
  syncAutoGasUI();

  updateDeviceClasses();
  window.addEventListener('resize', updateDeviceClasses);
  window.addEventListener('orientationchange', () => setTimeout(updateDeviceClasses, 120));
  window.addEventListener(
    'touchstart',
    () => {
      if (!isTouchDevice) {
        isTouchDevice = true;
        autoGas = true;
        syncAutoGasUI();
        updateDeviceClasses();
      }
    },
    { passive: true, once: true }
  );
  $('btn-leave-lobby').addEventListener('click', () => {
    net.destroy();
    enterHomeScreen();
  });
  $('btn-start-race').addEventListener('click', () => {
    if (!net.isHost) return;
    resetChampionshipIfNeeded();
    hostLaunchRace();
  });
  $('btn-toggle-ready').addEventListener('click', () => {
    const me = lobbyPlayers.find((p) => p.id === net.localId);
    if (!me) return;
    me.ready = !me.ready;
    net.sendToHost({
      t: 'profile',
      name: profile.name,
      vehicle: profile.vehicle,
      color: profile.color,
      ready: me.ready,
    });
    renderLobbyUI();
  });

  // Race utility buttons (blur immediately so SPACE never accidentally clicks them!)
  $('btn-mute').addEventListener('click', (e) => {
    e.currentTarget.blur();
    sound.setMuted(!sound.muted);
    $('btn-mute').textContent = sound.muted ? '🔇' : '🔊';
  });
  $('btn-race-abort').addEventListener('click', (e) => {
    e.currentTarget.blur();
    if (net.mode === 'solo') {
      sound.stopEngine();
      raceState = null;
      enterLobbyScreen();
    } else if (net.isHost) {
      sound.stopEngine();
      stopHostBgLoop();
      raceState = null;
      net.broadcast({ t: 'back_lobby' });
      enterLobbyScreen();
    } else {
      sound.stopEngine();
      raceState = null;
      net.destroy();
      enterHomeScreen();
    }
  });
  $('btn-teams-dismiss').addEventListener('click', (e) => {
    e.currentTarget.blur();
    $('teams-call-popup').classList.add('hidden');
    if (net.isHost && raceState) {
      const me = raceState.racers.find((r) => r.id === net.localId);
      if (me && me.slowTimer > 0) {
        me.slowTimer = Math.min(me.slowTimer, 0.25);
        me.bubbleText = 'CALL RIFIUTATA! 😎';
        me.bubbleTimer = 1.1;
      }
    } else {
      net.sendToHost({ t: 'dismiss_teams' });
    }
  });
  $('hud-wrong-way').addEventListener('click', (e) => {
    e.currentTarget.blur();
    localPendingEdges |= INPUT_BITS.RESET;
  });
  $('btn-spec-next').addEventListener('click', (e) => {
    e.currentTarget.blur();
    if (!raceState || raceState.racers.length === 0) return;
    spectateIdx = (spectateIdx + 1) % raceState.racers.length;
  });

  // Results buttons
  $('btn-next-race').addEventListener('click', () => {
    if (!net.isHost) return;
    if (championship.active && championship.round + 1 < championship.trackOrder.length) {
      championship.round += 1;
      settings.trackId = championship.trackOrder[championship.round];
      hostLaunchRace();
    } else {
      if (championship.active) {
        // Restart fresh championship
        championship.round = 0;
        championship.scores = {};
        settings.trackId = championship.trackOrder[0];
      }
      hostLaunchRace();
    }
  });

  $('btn-results-lobby').addEventListener('click', () => {
    if (net.isHost) {
      championship.active = false;
      net.broadcast({ t: 'back_lobby' });
      enterLobbyScreen();
    } else {
      enterLobbyScreen();
    }
  });

  // Boss Key buttons (Home, Lobby, Race)
  $('btn-home-boss').addEventListener('click', toggleBossExcel);
  $('btn-lobby-boss').addEventListener('click', toggleBossExcel);
  $('btn-race-boss').addEventListener('click', toggleBossExcel);

  buildFakeExcelGrid();
  setupInputListeners();
  syncGarageSelections();
  checkUrlRoomParam();
}

function syncGarageSelections() {
  document.querySelectorAll('#home-colors .color-swatch').forEach((el) => {
    el.classList.toggle('selected', el.dataset.color === profile.color);
  });
  document.querySelectorAll('#home-vehicles .vehicle-card').forEach((el) => {
    el.classList.toggle('selected', el.dataset.vehicle === profile.vehicle);
  });
  document.querySelectorAll('#lobby-quick-colors .qcol-dot').forEach((el) => {
    el.classList.toggle('selected', el.dataset.color === profile.color);
  });
  document.querySelectorAll('#lobby-quick-vehicles .qveh-btn').forEach((el) => {
    el.classList.toggle('selected', el.dataset.vehicle === profile.vehicle);
  });
}

function checkUrlRoomParam() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('room');
  const t = params.get('t');
  const b = params.get('b');
  if (t === 'p2p') {
    selectedTransport = 'p2p';
    window._syncTransportButtons?.();
  }
  if (b !== null && !Number.isNaN(Number(b))) {
    invitedBrokerIndex = Number(b);
  }
  if (code) {
    const clean = code.trim().toUpperCase().slice(0, 6);
    $('input-room-code').value = clean;
    document.body.classList.add('has-invite');
    setHomeStatus(`Invito ricevuto per la stanza ${clean}! Clicca "Entra →" (puoi cambiare mezzo sotto o in lobby).`, 'info');
  }
}

function setHomeStatus(text, type = 'info') {
  const el = $('home-status');
  if (!text) {
    el.classList.add('hidden');
    return;
  }
  el.textContent = text;
  el.className = `status-msg ${type}`;
}

function enterHomeScreen(msg = null) {
  currentScreen = 'home';
  sound.stopEngine();
  stopHostBgLoop();
  showScreen('home');
  if (msg) setHomeStatus(msg, 'error');
  else setHomeStatus('');
}

// ==================== ROOM CREATION & JOINING ====================
async function handleCreateRoom() {
  sound.ensureContext();
  const btn = $('btn-create-room');
  btn.disabled = true;
  setHomeStatus(
    selectedTransport === 'relay'
      ? 'Connessione al Relay HTTPS (porta 443)...'
      : 'Creazione stanza P2P in corso...',
    'info'
  );
  try {
    const { roomCode, playerId } = await net.createRoom({ transport: selectedTransport });
    lobbyPlayers = [
      {
        id: playerId,
        name: sanitizeName($('input-name').value) || profile.name,
        vehicle: profile.vehicle,
        color: profile.color,
        isHost: true,
        ready: true,
        ping: 0,
      },
    ];
    $('lobby-chat-log').innerHTML = '';
    appendChat('Sistema', `Stanza ${roomCode} creata (${net.transportLabel})! Invia il link ai colleghi.`, '#16a34a');
    enterLobbyScreen();
  } catch (err) {
    setHomeStatus(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

async function handleJoinRoom() {
  sound.ensureContext();
  const code = $('input-room-code').value.trim().toUpperCase();
  if (!code) {
    setHomeStatus('Scrivi il codice stanza di 4 caratteri (es. K7M4).', 'error');
    return;
  }
  const btn = $('btn-join-room');
  btn.disabled = true;
  setHomeStatus(`Connessione alla stanza ${code}...`, 'info');
  try {
    profile.name = sanitizeName($('input-name').value) || profile.name;
    saveProfile();
    const welcome = await net.joinRoom(code, profile, {
      transport: selectedTransport,
      brokerIndex: invitedBrokerIndex,
    });
    $('lobby-chat-log').innerHTML = '';
    if (welcome.lobby) applyLobbyState(welcome.lobby);
    if (welcome.inRace && welcome.raceInit) {
      clientStartRace(welcome.raceInit, true);
    } else {
      enterLobbyScreen();
    }
  } catch (err) {
    setHomeStatus(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
}

function handlePlaySolo() {
  sound.ensureContext();
  profile.name = sanitizeName($('input-name').value) || profile.name;
  saveProfile();
  net.startSolo();
  lobbyPlayers = [
    {
      id: 'p1',
      name: profile.name,
      vehicle: profile.vehicle,
      color: profile.color,
      isHost: true,
      ready: true,
      ping: 0,
    },
  ];
  settings.bots = 'fill';
  $('lobby-chat-log').innerHTML = '';
  appendChat('Sistema', 'Modalità Solo vs Bot d\'Ufficio attiva!', '#0096ff');
  enterLobbyScreen();
}

function getInviteUrl() {
  return `${window.location.origin}${window.location.pathname}${net.getInviteQuery()}`;
}

function openQrModal() {
  const url = getInviteUrl();
  $('qr-room-code').textContent = net.roomCode;
  renderQrToCanvas($('qr-canvas'), url, 220);
  $('qr-modal').classList.remove('hidden');
}

function closeQrModal() {
  $('qr-modal').classList.add('hidden');
}

function handleCopyInviteLink() {
  const url = getInviteUrl();
  const btn = $('btn-copy-link');

  // Use native share sheet on phones (WhatsApp / Telegram / AirDrop in 1 tap!)
  if (isTouchDevice && navigator.share) {
    navigator
      .share({
        title: 'Moto Stupid GP 🏍️',
        text: `Entra nella mia stanza (${net.roomCode}) a Moto Stupid GP — chi arriva ultimo paga il caffè! ☕`,
        url,
      })
      .catch(() => {});
    return;
  }

  const markCopied = () => {
    const old = btn.textContent;
    btn.textContent = '✅ Link copiato!';
    setTimeout(() => {
      btn.textContent = old;
    }, 2200);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(markCopied).catch(() => {
      window.prompt('Copia questo link e invialo ai colleghi:', url);
    });
  } else {
    window.prompt('Copia questo link e invialo ai colleghi:', url);
  }
}

// ==================== LOBBY SYNC & RENDERING ====================
function packLobbyState() {
  return {
    t: 'lobby',
    players: lobbyPlayers,
    settings: { ...settings },
  };
}

function broadcastLobby() {
  if (net.mode === 'host') {
    net.broadcast(packLobbyState());
  }
  if (currentScreen === 'lobby') renderLobbyUI();
}

function applyLobbyState(msg) {
  if (Array.isArray(msg.players)) {
    lobbyPlayers = msg.players;
    // Sync local profile color if host auto-reassigned duplicate color on join!
    const me = lobbyPlayers.find((p) => p.id === net.localId);
    if (me && me.color && me.color !== profile.color) {
      profile.color = me.color;
    }
  }
  if (msg.settings) settings = { ...settings, ...msg.settings };
  if (currentScreen === 'lobby') renderLobbyUI();
}

function pushProfileToLobby() {
  if (net.isHost) {
    const me = lobbyPlayers.find((p) => p.id === net.localId);
    if (me) {
      me.name = profile.name;
      me.vehicle = profile.vehicle;
      me.color = profile.color;
    }
    broadcastLobby();
  } else {
    const me = lobbyPlayers.find((p) => p.id === net.localId);
    net.sendToHost({
      t: 'profile',
      name: profile.name,
      vehicle: profile.vehicle,
      color: profile.color,
      ready: me ? me.ready : false,
    });
  }
}

function sendTaunt(text) {
  const col = getColorById(profile.color).hex;
  if (net.isHost) {
    appendChat(profile.name, text, col);
    if (net.mode === 'host') {
      net.broadcast({ t: 'taunt', name: profile.name, color: col, text });
    }
  } else {
    net.sendToHost({ t: 'taunt', text });
  }
}

function appendChat(name, text, color = '#141926') {
  const log = $('lobby-chat-log');
  if (!log) return;
  const row = document.createElement('div');
  row.className = 'chat-item';
  const strong = document.createElement('strong');
  strong.style.color = color;
  strong.textContent = name + ':';
  row.appendChild(strong);
  row.appendChild(document.createTextNode(' ' + text));
  log.appendChild(row);
  log.scrollTop = log.scrollHeight;
}

function enterLobbyScreen() {
  currentScreen = 'lobby';
  sound.stopEngine();
  stopHostBgLoop();
  raceState = null;
  isSpectator = false;
  showScreen('lobby');
  renderLobbyUI();
}

function computeBotCount() {
  const humanCount = lobbyPlayers.length;
  if (settings.bots === 'fill') return Math.max(0, MAX_PLAYERS - humanCount);
  const n = parseInt(settings.bots, 10) || 0;
  return Math.max(0, Math.min(MAX_PLAYERS - humanCount, n));
}

function renderLobbyUI() {
  $('lobby-room-code').textContent = net.roomCode || 'SOLO';
  $('lobby-transport-badge').textContent = net.transportLabel;
  $('btn-copy-link').classList.toggle('hidden', net.mode === 'solo');
  $('btn-show-qr').classList.toggle('hidden', net.mode === 'solo');
  $('lobby-role-badge').textContent =
    net.mode === 'solo' ? 'SOLO' : net.isHost ? 'HOST' : 'PILOTA';

  const botCount = computeBotCount();
  $('lobby-player-count').textContent = `${lobbyPlayers.length + botCount}/${MAX_PLAYERS}`;

  // Player list
  const list = $('lobby-player-list');
  list.innerHTML = '';
  for (const p of lobbyPlayers) {
    const veh = getVehicleById(p.vehicle);
    const col = getColorById(p.color);
    const isMe = p.id === net.localId;
    const row = document.createElement('div');
    row.className = 'player-row' + (isMe ? ' is-me' : '');
    row.innerHTML = `
      <div class="pr-left">
        <span class="pr-dot" style="background:${col.hex}"></span>
        <span class="pr-veh">${veh.emoji}</span>
        <div>
          <div class="pr-name">${escapeHtml(p.name)} ${p.isHost ? '👑' : ''} ${isMe ? '(Tu)' : ''}</div>
          <div class="pr-sub">${veh.name}</div>
        </div>
      </div>
      <div class="pr-right">
        ${!p.isHost && p.ping ? `<span class="ping-pill">${p.ping}ms</span>` : ''}
        <span class="ready-pill ${p.ready || p.isHost ? '' : 'waiting'}">${
      p.isHost ? 'HOST' : p.ready ? 'PRONTO ✓' : 'In garage...'
    }</span>
      </div>
    `;
    list.appendChild(row);
  }

  for (let i = 0; i < botCount; i++) {
    const row = document.createElement('div');
    row.className = 'player-row is-bot';
    row.innerHTML = `
      <div class="pr-left">
        <span class="pr-dot" style="background:#94a3b8"></span>
        <span class="pr-veh">🤖</span>
        <div>
          <div class="pr-name">${BOT_NAMES[i % BOT_NAMES.length]}</div>
          <div class="pr-sub">Bot automatico</div>
        </div>
      </div>
      <div class="pr-right"><span class="ready-pill">BOT</span></div>
    `;
    list.appendChild(row);
  }

  // Track cards & settings
  document.querySelectorAll('#lobby-tracks .track-card').forEach((el) => {
    el.classList.toggle('selected', el.dataset.track === settings.trackId);
    el.disabled = !net.isHost;
  });

  $('set-mode').value = settings.mode;
  $('set-laps').value = String(settings.laps);
  $('set-items').value = settings.itemsEnabled ? 'on' : 'off';
  $('set-bots').value = String(settings.bots);

  ['set-mode', 'set-laps', 'set-items', 'set-bots'].forEach((id) => {
    $(id).disabled = !net.isHost;
  });

  $('settings-lock-hint').textContent = net.isHost
    ? 'Solo tu puoi cambiare le regole'
    : 'Solo l\'host può cambiare le regole';

  $('btn-start-race').classList.toggle('hidden', !net.isHost);
  $('btn-toggle-ready').classList.toggle('hidden', net.isHost);

  if (!net.isHost) {
    const me = lobbyPlayers.find((p) => p.id === net.localId);
    $('btn-toggle-ready').textContent = me?.ready ? '⏳ NON ANCORA PRONTO' : '✅ SONO PRONTO!';
  }

  syncGarageSelections();
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[c]);
}

// ==================== LAUNCHING A RACE ====================
function resetChampionshipIfNeeded() {
  if (settings.mode === 'championship') {
    championship = {
      active: true,
      round: 0,
      trackOrder: TRACK_DEFS.map((t) => t.id),
      scores: {},
    };
    settings.trackId = championship.trackOrder[0];
  } else {
    championship.active = false;
    championship.round = 0;
    championship.scores = {};
  }
}

function buildGridEntries() {
  const entries = lobbyPlayers.map((p) => ({
    id: p.id,
    name: p.name,
    vehicle: p.vehicle,
    color: p.color,
    isBot: false,
  }));

  const usedColors = new Set(entries.map((e) => e.color));
  const botCount = computeBotCount();
  for (let i = 0; i < botCount; i++) {
    const freeColor = RIDER_COLORS.find((c) => !usedColors.has(c.id)) || RIDER_COLORS[i % RIDER_COLORS.length];
    usedColors.add(freeColor.id);
    entries.push({
      id: 'bot_' + (i + 1),
      name: BOT_NAMES[i % BOT_NAMES.length],
      vehicle: VEHICLES[(i + 1) % VEHICLES.length].id,
      color: freeColor.id,
      isBot: true,
    });
  }

  // Shuffle grid slightly on single race, or reverse championship order on Championship!
  if (championship.active && championship.round > 0) {
    entries.sort((a, b) => (championship.scores[a.id]?.points || 0) - (championship.scores[b.id]?.points || 0));
  } else {
    for (let i = entries.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [entries[i], entries[j]] = [entries[j], entries[i]];
    }
  }
  return entries;
}

function packRaceInit() {
  return {
    t: 'start',
    trackId: raceState.trackId,
    laps: raceState.totalLaps,
    itemsEnabled: raceState.itemsEnabled,
    championshipRound: championship.active ? championship.round + 1 : 0,
    championshipTotal: championship.trackOrder.length,
    grid: raceState.racers.map((r) => ({
      id: r.id,
      name: r.name,
      vehicle: r.vehicle,
      color: r.color,
      isBot: r.isBot,
    })),
  };
}

function hostLaunchRace() {
  resetBotMemory();
  remoteInputs.clear();
  remotePendingEdges.clear();
  remoteTargets.clear();

  currentTrack = getTrack(settings.trackId);
  const grid = buildGridEntries();
  raceState = createRaceState(currentTrack, grid, {
    laps: settings.laps,
    itemsEnabled: settings.itemsEnabled,
  });

  if (net.mode === 'host') {
    net.broadcast(packRaceInit());
  }

  enterRaceScreen(false, championship.active ? championship.round + 1 : 0, championship.trackOrder.length);
  startHostBgLoop();
}

function clientStartRace(msg, spectator = false) {
  remoteTargets.clear();
  currentTrack = getTrack(msg.trackId);
  raceState = createRaceState(currentTrack, msg.grid, {
    laps: msg.laps,
    itemsEnabled: msg.itemsEnabled,
  });

  const inGrid = raceState.racers.some((r) => r.id === net.localId);
  enterRaceScreen(spectator || !inGrid, msg.championshipRound || 0, msg.championshipTotal || 4);
}

function enterRaceScreen(spectator, champRound, champTotal) {
  closeQrModal();
  // Blur any focused lobby/home button so pressing SPACE in-race never triggers a button click!
  if (document.activeElement && typeof document.activeElement.blur === 'function') {
    document.activeElement.blur();
  }
  currentScreen = 'race';
  isSpectator = spectator;
  spectateIdx = 0;
  simAccumulator = 0;
  lastFrameTime = performance.now();
  lastSentMask = -1;
  prevLocalMask = 0;
  localPendingEdges = 0;
  localDriftGraceUntil = 0;
  localWheelieGraceUntil = 0;
  missileWarnTimer = 0;

  showScreen('race');
  renderer.setTrack(currentTrack);

  $('hud-track-short').textContent = currentTrack.shortName || currentTrack.name.toUpperCase();
  $('spectator-bar').classList.toggle('hidden', !isSpectator);
  $('teams-call-popup').classList.add('hidden');
  $('hud-wrong-way').classList.add('hidden');
  $('hud-missile-warn').classList.add('hidden');
  $('hud-finish-timer').classList.add('hidden');
  $('hud-item-box').classList.toggle('hidden', !raceState.itemsEnabled);

  const champPill = $('hud-champ-pill');
  if (champRound > 0) {
    champPill.textContent = `GARA ${champRound}/${champTotal}`;
    champPill.classList.remove('hidden');
  } else {
    champPill.classList.add('hidden');
  }

  // Start synthesized engine matching local player's vehicle!
  const me = raceState.racers.find((r) => r.id === net.localId);
  sound.startEngine(me ? me.vehicle : profile.vehicle);
}

// ==================== HOST BACKGROUND GUARD ====================
function startHostBgLoop() {
  stopHostBgLoop();
  if (net.mode !== 'host') return;
  let lastTick = performance.now();
  hostBgInterval = setInterval(() => {
    if (currentScreen !== 'race' || !raceState || !net.isHost) return;
    // Only step from interval if rAF has been stalled (tab backgrounded > 90ms)
    const now = performance.now();
    if (now - lastFrameTime > 90) {
      const dt = Math.min(0.1, (now - lastTick) / 1000);
      stepHostFrame(dt, now);
    }
    lastTick = now;
  }, 33);
}

function stopHostBgLoop() {
  if (hostBgInterval) {
    clearInterval(hostBgInterval);
    hostBgInterval = null;
  }
}

// ==================== CLIENT SNAPSHOT RECONCILIATION ====================
function clientReceiveSnapshot(snap) {
  if (!raceState || currentScreen !== 'race') return;
  const now = performance.now();
  raceState.tick = snap.k;
  raceState.phase = snap.p;
  raceState.countdown = snap.cd;
  raceState.raceTimer = snap.rt;
  raceState.finishCountdown = snap.fc;

  // Update traps, missiles (including targetId!), item boxes directly from host
  raceState.traps = (snap.tr || []).map(([id, type, x, y, radius]) => ({
    id,
    type,
    x,
    y,
    radius,
  }));
  raceState.missiles = (snap.ms || []).map(([id, x, y, angle, targetId]) => ({
    id,
    x,
    y,
    angle,
    targetId: targetId || null,
  }));
  if (snap.bx) {
    snap.bx.forEach((avail, i) => {
      if (raceState.itemBoxes[i]) raceState.itemBoxes[i].cooldown = avail ? 0 : 1;
    });
  }

  // Reconcile racers
  for (const row of snap.r) {
    const [
      id,
      x,
      y,
      vx,
      vy,
      angle,
      lean,
      lap,
      pos,
      prog,
      fin,
      finTime,
      drifting,
      driftCharge,
      boostTimer,
      spinTimer,
      shieldTimer,
      slowTimer,
      wheelieTimer,
      slipstream,
      item,
      rouletting,
      bubbleText,
      bubbleTimer,
      bestLap,
      checkpoint,
      surfCode,
      wrongWay,
    ] = row;

    const r = raceState.racers.find((z) => z.id === id);
    if (!r) continue;

    // Authoritative gameplay fields always come from host
    r.lap = lap;
    r.position = pos;
    r.totalProgress = prog;
    r.finished = !!fin;
    r.finishTime = finTime;
    r.spinTimer = spinTimer;
    r.shieldTimer = shieldTimer;
    r.slowTimer = slowTimer;
    r.slipstream = slipstream;
    r.item = item || null;
    r.itemRouletteTimer = rouletting ? 0.2 : 0;
    r.bubbleText = bubbleText || '';
    r.bubbleTimer = bubbleTimer;
    r.bestLapTime = bestLap;
    r.checkpoint = checkpoint;

    if (id === net.localId && !isSpectator && !r.finished) {
      // Preserve freshly triggered local wheelie/boost for 180ms so in-flight snapshots don't cancel them!
      if (now > localWheelieGraceUntil || wheelieTimer > 0) {
        r.wheelieTimer = wheelieTimer;
      }
      if (boostTimer > r.boostTimer || now > localDriftGraceUntil) {
        r.boostTimer = boostTimer;
      }

      // Smooth reconciliation for local player (preserves instant 0ms controls!)
      const errDist = Math.hypot(x - r.x, y - r.y);
      if (errDist > 105 || raceState.phase === 'countdown' || r.spinTimer > 0) {
        r.x = x;
        r.y = y;
        r.vx = vx;
        r.vy = vy;
        r.angle = angle;
      } else {
        const pull = errDist > 42 ? 0.24 : 0.12;
        r.x += (x - r.x) * pull;
        r.y += (y - r.y) * pull;
        r.vx += (vx - r.vx) * 0.2;
        r.vy += (vy - r.vy) * 0.2;
        r.angle = wrapAngle(r.angle + wrapAngle(angle - r.angle) * 0.18);
      }

      // Only cancel local drift if past the 180ms RTT grace window!
      if (!drifting && r.drifting && driftCharge === 0 && now > localDriftGraceUntil) {
        r.drifting = false;
        r.driftCharge = 0;
      } else if (drifting && r.drifting && driftCharge > r.driftCharge) {
        r.driftCharge = driftCharge;
      }
    } else {
      // Remote racer -> set smooth interpolation target
      r.boostTimer = boostTimer;
      r.wheelieTimer = wheelieTimer;
      r.drifting = !!drifting;
      r.driftCharge = driftCharge;
      r.lean = lean;
      r.surface = surfCode === 2 ? 'gravel' : surfCode === 1 ? 'curb' : 'asphalt';
      r.wrongWay = !!wrongWay;
      remoteTargets.set(id, { x, y, vx, vy, angle, lean });
    }
  }

  // Play transient host events (SFX, banners, particles, Teams popup!)
  if (Array.isArray(snap.ev)) {
    for (const ev of snap.ev) handleRaceEvent(ev);
  }
}

// ==================== EVENTS & JUICE ====================
function handleRaceEvent(ev) {
  const focusId = getFocusRacerId();
  const isMe = ev.id === focusId;

  switch (ev.type) {
    case 'light':
      sound.playLightBeep();
      vibrate(18);
      break;
    case 'go':
      sound.playGoHorn();
      showBanner('VIA!! 🏁', 'gold', 1100);
      renderer.addShake(6);
      vibrate(45);
      break;
    case 'holeshot':
      if (isMe) {
        sound.playBoost(3);
        showBanner('🔥 PARTENZA RAZZO!', 'gold', 1200);
        renderer.addShake(8);
        vibrate([30, 20, 50]);
      }
      break;
    case 'horn':
      sound.playHorn(ev.vehicle);
      break;
    case 'drift_boost':
      if (isMe) {
        sound.playBoost(ev.tier);
        renderer.addShake(3 + ev.tier * 2);
        vibrate(20 + ev.tier * 10);
      }
      break;
    case 'boost_pad':
      if (isMe) {
        sound.playBoost(2);
        renderer.addShake(5);
        vibrate(25);
      }
      renderer.spawnParticles(ev.x, ev.y, 12, {
        color: ['#00f5d4', '#ffbe0b', '#ffffff'],
        speed: 170,
        size: 4.5,
      });
      break;
    case 'bump':
      if (ev.a === focusId || ev.b === focusId) {
        sound.playBump();
        renderer.addShake(7);
        vibrate(35);
      }
      renderer.spawnParticles(ev.x, ev.y, 10, {
        color: ['#ffbe0b', '#ffffff', '#ff6b00'],
        speed: 190,
        size: 3.5,
      });
      break;
    case 'wall_hit':
      if (isMe) {
        sound.playBump();
        renderer.addShake(5);
        vibrate(28);
      }
      renderer.spawnParticles(ev.x, ev.y, 7, {
        color: ['#ffffff', '#ffbe0b'],
        speed: 130,
        size: 3,
      });
      break;
    case 'spinout':
      if (isMe) {
        sound.playSpinout();
        renderer.addShake(11);
        vibrate([60, 30, 80]);
        showBanner(ev.cause === 'mail' ? '📧 COLPITO DA MAIL URGENTE!' : '🍌 SCIVOLATO SUL CAFFÈ!', 'red', 1400);
      }
      renderer.spawnParticles(ev.x, ev.y, 16, {
        color: ev.cause === 'mail' ? ['#ef233c', '#ffffff'] : ['#4a2511', '#ffbe0b'],
        speed: 180,
        size: 5,
      });
      break;
    case 'item_pickup':
      if (isMe) sound.playItemTick();
      break;
    case 'item_ready':
      if (isMe) sound.playItemReady();
      break;
    case 'item_use':
      if (isMe) {
        if (ev.item === 'espresso' || ev.item === 'extinguisher') {
          sound.playBoost(3);
          renderer.addShake(7);
        } else {
          sound.playTone(520, 0.12, 'triangle', 0.18, 780);
        }
      }
      break;
    case 'teams_call':
      if (ev.targetId === focusId) {
        sound.playTeamsRing();
        renderer.addShake(9);
        showTeamsCallPopup(ev.attackerName || 'Un collega');
      } else if (ev.attackerId === focusId) {
        showBanner('📞 CALL TEAMS MANDATA AL 1°!', 'gold', 1300);
      }
      break;
    case 'teams_blocked':
      if (ev.targetId === focusId) {
        showBanner('🛡️ CALL BLOCCATA: SEI IN FERIE!', 'gold', 1300);
      }
      break;
    case 'lap':
      if (isMe) {
        sound.playLap(false);
        showBanner(`GIRO ${ev.lap}/${raceState.totalLaps} · ${formatTime(ev.lapTime)}`, 'gold', 1400);
      }
      break;
    case 'final_lap':
      if (isMe) {
        sound.playLap(true);
        showBanner('🔥 ULTIMO GIRO! TUTTO GAS!', 'red', 1800);
      }
      break;
    case 'reset_bike':
      if (isMe) sound.playResetSwoosh();
      renderer.spawnParticles(ev.x, ev.y, 12, {
        color: ['#ffffff', '#00f5d4'],
        speed: 140,
        size: 4,
      });
      break;
    case 'racer_finish': {
      const finR = raceState?.racers.find((z) => z.id === ev.id);
      if (finR) renderer.spawnConfetti(finR.x, finR.y);
      if (isMe) {
        sound.playFinishFanfare();
        const pos = finR ? finR.position : 1;
        const msg =
          pos === 1
            ? '🏆 1° POSTO!! CAMPIONE!'
            : pos <= 3
            ? `🏁 ${pos}° POSTO — PODIO!`
            : `🏁 ${pos}° POSTO — TRAGUARDO!`;
        showBanner(msg, 'gold', 2400);
      }
      break;
    }
  }
}

function showBanner(text, style = 'red', ms = 1200) {
  const el = $('hud-banner');
  el.textContent = text;
  el.className = 'hud-banner' + (style === 'gold' ? ' gold' : '');
  clearTimeout(lastBannerTimeout);
  lastBannerTimeout = setTimeout(() => el.classList.add('hidden'), ms);
}

function showTeamsCallPopup(attackerName) {
  const popup = $('teams-call-popup');
  $('teams-by').textContent = `Sabotaggio da ${attackerName}!`;
  popup.classList.remove('hidden');
  clearTimeout(teamsPopupTimeout);
  teamsPopupTimeout = setTimeout(() => popup.classList.add('hidden'), 2450);
}

// ==================== RESULTS & PODIUM ====================
function hostFinalizeRace() {
  stopHostBgLoop();
  const ranked = [...raceState.racers].sort((a, b) => a.position - b.position);
  const results = ranked.map((r, idx) => ({
    id: r.id,
    name: r.name,
    vehicle: r.vehicle,
    color: r.color,
    isBot: r.isBot,
    position: idx + 1,
    finishTime: r.finishTime,
    bestLapTime: r.bestLapTime,
    points: CHAMPIONSHIP_POINTS[idx] || 8,
  }));

  if (championship.active) {
    for (const res of results) {
      if (!championship.scores[res.id]) {
        championship.scores[res.id] = {
          id: res.id,
          name: res.name,
          color: res.color,
          vehicle: res.vehicle,
          points: 0,
        };
      }
      championship.scores[res.id].points += res.points;
    }
  }

  const champPayload = championship.active
    ? {
        active: true,
        round: championship.round + 1,
        totalRounds: championship.trackOrder.length,
        standings: Object.values(championship.scores).sort((a, b) => b.points - a.points),
      }
    : { active: false };

  if (net.mode === 'host') {
    net.broadcast({ t: 'finish', results, championship: champPayload });
  }
  showResultsScreen(results, champPayload);
}

function showResultsScreen(results, champInfo) {
  currentScreen = 'results';
  sound.stopEngine();
  sound.playFinishFanfare();
  showScreen('results');

  const isChampFinal = champInfo?.active && champInfo.round >= champInfo.totalRounds;
  $('results-subtitle').textContent = champInfo?.active
    ? `CAMPIONATO — GARA ${champInfo.round} DI ${champInfo.totalRounds}`
    : `${currentTrack?.emoji || '🏁'} ${currentTrack?.name?.toUpperCase() || 'GRAN PREMIO'}`;
  $('results-title').textContent = isChampFinal ? '🏆 PODIO FINALE DEL CAMPIONATO!' : '🏁 PODIO DEL GRAN PREMIO';

  // Podium top 3 (visual order: 2nd, 1st, 3rd)
  const podium = $('podium-stage');
  podium.innerHTML = '';
  const podiumSource = isChampFinal ? champInfo.standings : results;
  const order = [1, 0, 2];
  for (const idx of order) {
    const entry = podiumSource[idx];
    if (!entry) continue;
    const veh = getVehicleById(entry.vehicle);
    const step = document.createElement('div');
    step.className = 'podium-step';
    const place = idx + 1;
    step.innerHTML = `
      <div class="podium-avatar">${place === 1 ? '🏆' : ''} ${veh.emoji}</div>
      <div class="podium-name">${escapeHtml(entry.name)}</div>
      <div class="podium-block p${place}">
        <span>${place}°</span>
        <span class="podium-time">${
          isChampFinal ? `${entry.points} pt` : formatTime(entry.finishTime)
        }</span>
      </div>
    `;
    podium.appendChild(step);
  }

  // Last place pays for coffee!!
  const loserSource = isChampFinal ? champInfo.standings : results;
  const loser = loserSource[loserSource.length - 1];
  const coffeeBanner = $('coffee-loser-banner');
  if (loser && loserSource.length > 1) {
    coffeeBanner.classList.remove('hidden');
    $('coffee-loser-text').textContent = `${loser.name} è arrivato ultimo: tutti alla macchinetta, offre ${loser.name}!`;
  } else {
    coffeeBanner.classList.add('hidden');
  }

  // Fastest lap finder
  let fastestId = null;
  let fastestTime = Infinity;
  for (const r of results) {
    if (r.bestLapTime && r.bestLapTime < fastestTime) {
      fastestTime = r.bestLapTime;
      fastestId = r.id;
    }
  }

  // Race results table
  const tbody = $('results-tbody');
  tbody.innerHTML = '';
  results.forEach((r, idx) => {
    const veh = getVehicleById(r.vehicle);
    const col = getColorById(r.color);
    const isLoser = idx === results.length - 1 && results.length > 1;
    const tr = document.createElement('tr');
    if (isLoser) tr.className = 'is-loser';
    tr.innerHTML = `
      <td>${r.position}°</td>
      <td>
        <span class="pr-dot" style="display:inline-block;vertical-align:middle;margin-right:6px;background:${col.hex}"></span>
        ${escapeHtml(r.name)}
        ${isLoser ? '<span class="loser-tag">☕ PAGA IL CAFFÈ</span>' : ''}
      </td>
      <td>${veh.emoji} ${veh.shortName}</td>
      <td>${formatTime(r.finishTime)}</td>
      <td class="${r.id === fastestId ? 'fastest-tag' : ''}">
        ${r.id === fastestId ? '⚡ ' : ''}${formatTime(r.bestLapTime)}
      </td>
      <td>+${r.points}</td>
    `;
    tbody.appendChild(tr);
  });

  // Championship standings table
  const champCard = $('championship-card');
  if (champInfo?.active && Array.isArray(champInfo.standings)) {
    champCard.classList.remove('hidden');
    const ctbody = $('championship-tbody');
    ctbody.innerHTML = '';
    champInfo.standings.forEach((s, i) => {
      const col = getColorById(s.color);
      const isLast = i === champInfo.standings.length - 1 && champInfo.standings.length > 1;
      const tr = document.createElement('tr');
      if (isLast) tr.className = 'is-loser';
      tr.innerHTML = `
        <td>${i + 1}°</td>
        <td>
          <span class="pr-dot" style="display:inline-block;vertical-align:middle;margin-right:6px;background:${col.hex}"></span>
          ${escapeHtml(s.name)} ${i === 0 ? '🏆' : isLast ? '<span class="loser-tag">☕</span>' : ''}
        </td>
        <td><strong>${s.points} pt</strong></td>
      `;
      ctbody.appendChild(tr);
    });
  } else {
    champCard.classList.add('hidden');
  }

  // Action buttons visibility (Host controls next race)
  const btnNext = $('btn-next-race');
  const btnBack = $('btn-results-lobby');
  const waitHint = $('results-wait-hint');
  if (net.isHost) {
    btnNext.classList.remove('hidden');
    btnBack.classList.remove('hidden');
    waitHint.classList.add('hidden');
    if (champInfo?.active && champInfo.round < champInfo.totalRounds) {
      btnNext.textContent = `🏁 Prossima Gara (${champInfo.round + 1}/${champInfo.totalRounds}) →`;
    } else if (isChampFinal) {
      btnNext.textContent = '🏆 Nuovo Campionato!';
    } else {
      btnNext.textContent = '🔄 Rivincita Immediata!';
    }
  } else {
    btnNext.classList.add('hidden');
    btnBack.classList.add('hidden');
    waitHint.classList.remove('hidden');
  }
}

// ==================== INPUT HANDLING ====================
function getLocalInputMask() {
  // Ignore driving input if fake Excel Boss overlay is up!
  if (isBossModeOpen()) return 0;

  let m = 0;
  const downHeld = keysDown.has('ArrowDown') || keysDown.has('KeyS') || touchBits.has('down');
  const manualUp = keysDown.has('ArrowUp') || keysDown.has('KeyW') || touchBits.has('up');

  // Auto-Gas on phones: full throttle automatically while racing (unless holding FRENO),
  // and holding DRIFT during the 5-light countdown revs the engine for Partenza Razzo!
  const autoUp =
    autoGas &&
    isTouchDevice &&
    currentScreen === 'race' &&
    raceState &&
    ((raceState.phase === 'racing' && !downHeld) ||
      (raceState.phase === 'countdown' && touchBits.has('drift')));

  if (manualUp || autoUp) m |= INPUT_BITS.UP;
  if (downHeld) m |= INPUT_BITS.DOWN;
  if (keysDown.has('ArrowLeft') || keysDown.has('KeyA') || touchBits.has('left')) m |= INPUT_BITS.LEFT;
  if (keysDown.has('ArrowRight') || keysDown.has('KeyD') || touchBits.has('right')) m |= INPUT_BITS.RIGHT;
  if (
    keysDown.has('ShiftLeft') ||
    keysDown.has('ShiftRight') ||
    keysDown.has('KeyZ') ||
    touchBits.has('drift')
  ) {
    m |= INPUT_BITS.DRIFT;
  }
  if (
    keysDown.has('Space') ||
    keysDown.has('KeyE') ||
    keysDown.has('KeyX') ||
    touchBits.has('item')
  ) {
    m |= INPUT_BITS.ITEM;
  }
  if (keysDown.has('KeyH') || keysDown.has('KeyC') || touchBits.has('horn')) {
    m |= INPUT_BITS.HORN;
  }
  if (keysDown.has('KeyR') || touchBits.has('reset')) {
    m |= INPUT_BITS.RESET;
  }
  return m;
}

function setupInputListeners() {
  const preventKeys = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);

  window.addEventListener('keydown', (e) => {
    // ESC always toggles the Fake Excel Boss Key!
    if (e.key === 'Escape') {
      e.preventDefault();
      toggleBossExcel();
      return;
    }

    // Do not hijack typing inside inputs
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (currentScreen === 'race' && preventKeys.has(e.code)) {
      e.preventDefault();
    }
    keysDown.add(e.code);
  });

  window.addEventListener('keyup', (e) => {
    if (currentScreen === 'race' && e.code === 'Space') {
      e.preventDefault();
    }
    keysDown.delete(e.code);
  });

  window.addEventListener('blur', () => {
    keysDown.clear();
    touchBits.clear();
  });

  // Continuous Drag-to-Steer Left Thumb Pad (slide thumb left/right without lifting!)
  const steerPad = $('steer-pad');
  if (steerPad) {
    const leftHalf = steerPad.querySelector('[data-steer="left"]');
    const rightHalf = steerPad.querySelector('[data-steer="right"]');
    let steerPointerId = null;

    const applySteerX = (clientX) => {
      const rect = steerPad.getBoundingClientRect();
      const mid = rect.left + rect.width * 0.5;
      const isLeft = clientX < mid;
      touchBits.delete('left');
      touchBits.delete('right');
      touchBits.add(isLeft ? 'left' : 'right');
      leftHalf.classList.toggle('active', isLeft);
      rightHalf.classList.toggle('active', !isLeft);
    };

    const clearSteer = () => {
      steerPointerId = null;
      touchBits.delete('left');
      touchBits.delete('right');
      leftHalf.classList.remove('active');
      rightHalf.classList.remove('active');
    };

    steerPad.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      sound.ensureContext();
      steerPointerId = e.pointerId;
      try { steerPad.setPointerCapture(e.pointerId); } catch {}
      applySteerX(e.clientX);
    });
    steerPad.addEventListener('pointermove', (e) => {
      if (e.pointerId !== steerPointerId) return;
      e.preventDefault();
      applySteerX(e.clientX);
    });
    steerPad.addEventListener('pointerup', (e) => {
      if (e.pointerId === steerPointerId) clearSteer();
    });
    steerPad.addEventListener('pointercancel', (e) => {
      if (e.pointerId === steerPointerId) clearSteer();
    });
  }

  // Mobile Touch Action Pads & Utility Chips (multi-touch safe with pointer capture!)
  document.querySelectorAll('.touch-pad, .touch-chip').forEach((btn) => {
    const bit = btn.dataset.bit;
    if (!bit) return;
    const activePointers = new Set();

    const onDown = (e) => {
      e.preventDefault();
      sound.ensureContext();
      activePointers.add(e.pointerId);
      try { btn.setPointerCapture(e.pointerId); } catch {}
      touchBits.add(bit);
      btn.classList.add('active');
    };
    const onUp = (e) => {
      e.preventDefault();
      activePointers.delete(e.pointerId);
      if (activePointers.size === 0) {
        touchBits.delete(bit);
        btn.classList.remove('active');
      }
    };
    btn.addEventListener('pointerdown', onDown);
    btn.addEventListener('pointerup', onUp);
    btn.addEventListener('pointercancel', onUp);
  });
}

// ==================== MAIN 60 FPS GAME LOOP ====================
function getFocusRacerId() {
  if (!raceState) return net.localId;
  if (isSpectator) {
    const r = raceState.racers[spectateIdx % raceState.racers.length];
    return r ? r.id : raceState.racers[0]?.id;
  }
  return net.localId;
}

function stepHostFrame(dt, now) {
  if (!raceState || raceState.phase === 'finished') return;

  const localMask = getLocalInputMask();
  const localRising = (localMask & ~prevLocalMask) & EDGE_BITS_MASK;
  localPendingEdges |= localRising;
  prevLocalMask = localMask;
  remoteInputs.set(net.localId, localMask);
  if (localPendingEdges) {
    remotePendingEdges.set(net.localId, (remotePendingEdges.get(net.localId) || 0) | localPendingEdges);
    localPendingEdges = 0;
  }

  simAccumulator = Math.min(0.12, simAccumulator + dt);
  let steps = 0;
  while (simAccumulator >= FIXED_DT && steps < 5) {
    // Merge latched edge bits (ITEM/HORN/RESET) into effective input map so fast taps NEVER drop!
    const effInputs = new Map(remoteInputs);
    for (const [pid, edges] of remotePendingEdges.entries()) {
      if (edges) {
        effInputs.set(pid, (effInputs.get(pid) || 0) | edges);
      }
    }
    remotePendingEdges.clear();

    stepRaceSimulation(raceState, currentTrack, effInputs, FIXED_DT, computeBotInput);
    simAccumulator -= FIXED_DT;
    steps++;
  }

  // Drain & play events locally on Host (and bundle them in snapshot for clients)
  if (net.mode === 'host') {
    if (now - lastSnapSendTime >= SNAP_RATE_MS || raceState.events.length > 0) {
      const snap = packSnapshot(raceState);
      net.broadcast(snap);
      lastSnapSendTime = now;
      for (const ev of snap.ev) handleRaceEvent(ev);
    }
  } else {
    const evs = raceState.events.splice(0, raceState.events.length);
    for (const ev of evs) handleRaceEvent(ev);
  }

  if (raceState.phase === 'finished') {
    hostFinalizeRace();
  }
}

function stepClientFrame(dt, now) {
  if (!raceState) return;
  const localMask = getLocalInputMask();
  const risingEdges = (localMask & ~prevLocalMask) & EDGE_BITS_MASK;
  localPendingEdges |= risingEdges;
  prevLocalMask = localMask;

  // Send input immediately on any change or latched pulse + heartbeat every 50ms
  if (localMask !== lastSentMask || localPendingEdges !== 0 || now - lastInputSendTime >= 50) {
    net.sendToHost({ t: 'input', seq: ++inputSeq, m: localMask, e: localPendingEdges });
    lastSentMask = localMask;
    localPendingEdges = 0;
    lastInputSendTime = now;
  }

  // Local 60Hz client prediction on our own bike -> ZERO input lag!
  const me = raceState.racers.find((r) => r.id === net.localId);
  const isRacing = raceState.phase === 'racing';

  if (me && !isSpectator && !me.finished) {
    const wasDrifting = me.drifting;
    const wasWheelie = me.wheelieTimer > 0;
    const effMask = localMask | risingEdges;
    simAccumulator = Math.min(0.1, simAccumulator + dt);
    let steps = 0;
    while (simAccumulator >= FIXED_DT && steps < 4) {
      stepRacerMovement(
        me,
        steps === 0 ? effMask : localMask,
        currentTrack,
        FIXED_DT,
        isRacing,
        raceState.totalLaps,
        raceState.raceTimer,
        null
      );
      simAccumulator -= FIXED_DT;
      steps++;
    }
    if (!wasDrifting && me.drifting) {
      localDriftGraceUntil = now + 220;
    } else if (wasDrifting && !me.drifting) {
      localDriftGraceUntil = now + 220;
    }
    if (!wasWheelie && me.wheelieTimer > 0) {
      localWheelieGraceUntil = now + 220;
    }
  }

  // Smooth dead-reckoning + exponential interpolation for remote racers
  const lerp = 1 - Math.exp(-16 * dt);
  for (const r of raceState.racers) {
    if (r.id === net.localId && !isSpectator && !r.finished) continue;
    const tgt = remoteTargets.get(r.id);
    if (!tgt) continue;
    // Extrapolate target smoothly between 40ms snapshots
    tgt.x += tgt.vx * dt;
    tgt.y += tgt.vy * dt;
    r.x += (tgt.x - r.x) * lerp;
    r.y += (tgt.y - r.y) * lerp;
    r.vx = tgt.vx;
    r.vy = tgt.vy;
    r.angle = wrapAngle(r.angle + wrapAngle(tgt.angle - r.angle) * lerp);
    r.speed = Math.hypot(r.vx, r.vy);
    if (r.spinTimer > 0) r.spinAngle += dt * 13.5;
    else r.spinAngle = 0;
  }

  // Extrapolate missiles visually between snapshots
  for (const m of raceState.missiles) {
    m.x += Math.cos(m.angle) * 780 * dt;
    m.y += Math.sin(m.angle) * 780 * dt;
  }
}

function updateHUD(dt) {
  if (!raceState) return;
  const focusId = getFocusRacerId();
  const focus = raceState.racers.find((r) => r.id === focusId) || raceState.racers[0];

  // 1. Broadcast Standings Tower
  const sorted = [...raceState.racers].sort((a, b) => a.position - b.position);
  const tower = $('hud-standings');
  let html = '';
  for (const r of sorted) {
    const col = getColorById(r.color);
    const veh = getVehicleById(r.vehicle);
    const isMe = r.id === focusId;
    html += `
      <div class="tower-row ${isMe ? 'is-me' : ''}">
        <span class="tr-pos">${r.position}</span>
        <span class="tr-bar" style="background:${col.hex}"></span>
        <span class="tr-name">${veh.emoji} ${escapeHtml(r.name)}</span>
        <span class="tr-lap">${r.finished ? '🏁' : `G${Math.max(1, r.lap)}`}</span>
      </div>
    `;
  }
  tower.innerHTML = html;

  // 2. Lap, Stopwatch & Mobile Compact Rank
  const dispLap = focus ? Math.min(raceState.totalLaps, Math.max(1, focus.lap)) : 1;
  $('hud-lap').textContent = `${dispLap}/${raceState.totalLaps}`;
  $('hud-timer').textContent = formatTime(raceState.raceTimer);
  if (focus) {
    $('hud-mobile-rank').textContent = `${focus.position}°`;
    $('hud-mobile-total').textContent = `/${raceState.racers.length}`;
  }

  // 3. Starting Lights + Launch Rev Sweet-Spot Bar
  const lightsWrap = $('start-lights-wrap');
  const lightsEl = $('start-lights');
  if (raceState.phase === 'countdown') {
    lightsWrap.classList.remove('hidden');
    const tipSpan = lightsWrap.querySelector('.launch-tip span');
    if (tipSpan) {
      tipSpan.innerHTML =
        autoGas && isTouchDevice
          ? '🔥 Tieni <strong>DERAPA</strong> al 3°–4° semaforo per <strong>PARTENZA RAZZO</strong>'
          : '🔥 Tieni GAS al 3°–4° semaforo per <strong>PARTENZA RAZZO</strong>';
    }
    const litCount = Math.min(5, Math.max(0, Math.floor((3.6 - raceState.countdown) / 0.62)));
    const lamps = lightsEl.children;
    for (let i = 0; i < lamps.length; i++) {
      lamps[i].classList.toggle('lit', i < litCount);
    }
    if (focus) {
      const revEl = $('launch-rev-fill');
      revEl.style.width = `${Math.round(focus.revMeter * 100)}%`;
      revEl.style.background =
        focus.revMeter >= 0.38 && focus.revMeter <= 0.93
          ? '#22c55e'
          : focus.revMeter > 0.93
          ? '#ef233c'
          : '#38bdf8';
    }
  } else {
    lightsWrap.classList.add('hidden');
  }

  // 4. Incoming Urgent Mail Missile Alert, Wrong Way & Finish Countdown
  const incomingMissile =
    focus && !focus.finished && raceState.missiles.some((m) => m.targetId === focus.id);
  $('hud-missile-warn').classList.toggle('hidden', !incomingMissile);
  if (incomingMissile) {
    missileWarnTimer -= dt;
    if (missileWarnTimer <= 0) {
      sound.playMissileWarn();
      missileWarnTimer = 0.55;
    }
  } else {
    missileWarnTimer = 0;
  }

  $('hud-wrong-way').classList.toggle('hidden', !(focus && focus.wrongWay));
  const fcEl = $('hud-finish-timer');
  if (raceState.finishCountdown !== null && raceState.phase === 'racing' && raceState.postFinishTimer === null) {
    fcEl.classList.remove('hidden');
    fcEl.textContent = `Bandiera a scacchi tra ${Math.ceil(raceState.finishCountdown)}s...`;
  } else {
    fcEl.classList.add('hidden');
  }

  // 5. Spectator Target Name
  if (isSpectator && focus) {
    $('spec-target-name').textContent = focus.name;
  }

  // 6. Item Slot (Desktop + Dynamic Mobile Touch Pad!)
  if (focus) {
    const slot = $('hud-item-box');
    const emojiEl = $('hud-item-emoji');
    const nameEl = $('hud-item-name');
    const tPad = $('btn-touch-item');
    const tIco = $('touch-item-icon');
    const tLbl = $('touch-item-lbl');

    if (raceState.itemsEnabled && focus.itemRouletteTimer > 0) {
      slot.classList.add('has-item');
      tPad.classList.add('has-item');
      const idx = Math.floor(performance.now() / 75) % ITEM_KEYS.length;
      const it = ITEMS[ITEM_KEYS[idx]];
      emojiEl.textContent = it.emoji;
      nameEl.textContent = 'Sorteggio...';
      tIco.textContent = it.emoji;
      tLbl.textContent = '...';
      rouletteSoundTimer -= dt;
      if (rouletteSoundTimer <= 0) {
        sound.playItemTick();
        rouletteSoundTimer = 0.095;
      }
    } else if (raceState.itemsEnabled && focus.item && ITEMS[focus.item]) {
      const it = ITEMS[focus.item];
      slot.classList.add('has-item');
      tPad.classList.add('has-item');
      emojiEl.textContent = it.emoji;
      nameEl.textContent = it.name;
      tIco.textContent = it.emoji;
      tLbl.textContent = 'USA!';
    } else {
      slot.classList.remove('has-item');
      tPad.classList.remove('has-item');
      emojiEl.textContent = '—';
      nameEl.textContent = 'Nessun oggetto';
      tIco.textContent = '⚡';
      tLbl.textContent = 'IMPENNA';
    }
  }

  // 7. Telemetry (Desktop + Mobile Speed/Drift Strip & Engine Audio!)
  if (focus) {
    const veh = getVehicleById(focus.vehicle);
    const spd = Math.hypot(focus.vx, focus.vy);
    const kmh = Math.round(spd * 0.62);
    $('hud-speed').textContent = String(kmh);
    $('hud-mspeed').textContent = String(kmh);

    const norm = Math.min(1.3, spd / veh.maxSpeed);
    const gear = spd < 15 ? 'N' : String(Math.min(6, 1 + Math.floor(norm * 5.2)));
    $('hud-gear').textContent = gear;

    const rpmPct =
      raceState.phase === 'countdown'
        ? Math.round(focus.revMeter * 100)
        : Math.min(100, Math.round((norm * 0.8 + (focus.boostTimer > 0 ? 0.25 : 0)) * 100));
    $('hud-rpm-fill').style.width = `${rpmPct}%`;

    const driftPct = Math.min(100, Math.round((focus.driftCharge / 2.0) * 100));
    const driftFill = $('hud-drift-fill');
    const mDriftFill = $('hud-mdrift-fill');
    let barPct = driftPct;
    let barCol = '#00f5d4';

    if (focus.driftCharge >= 1.9) {
      barCol = '#ff006e';
      $('hud-drift-label').textContent = '🔥 MEGA TURBO PRONTO!';
    } else if (focus.driftCharge >= 1.2) {
      barCol = '#ff6b00';
      $('hud-drift-label').textContent = '⚡ SUPER TURBO!';
    } else if (focus.driftCharge >= 0.55) {
      barCol = '#00f5d4';
      $('hud-drift-label').textContent = '💨 MINI TURBO';
    } else if (focus.slipstream > 0.4) {
      barPct = Math.round(focus.slipstream * 100);
      barCol = '#00f5d4';
      $('hud-drift-label').textContent = '⚡ SCIA ATTIVA!';
    } else {
      $('hud-drift-label').textContent = 'TURBO DERAPATA';
    }

    driftFill.style.width = `${barPct}%`;
    driftFill.style.background = barCol;
    mDriftFill.style.width = `${barPct}%`;
    mDriftFill.style.background = barCol;

    sound.updateEngine(spd, veh.maxSpeed, focus.drifting, focus.boostTimer > 0, focus.revMeter);
  }
}

function mainLoop(now) {
  requestAnimationFrame(mainLoop);
  const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
  lastFrameTime = now;

  if (currentScreen !== 'race' || !raceState) return;

  if (net.isHost) {
    stepHostFrame(dt, now);
  } else {
    stepClientFrame(dt, now);
  }

  if (currentScreen === 'race' && raceState) {
    renderer.render(raceState, getFocusRacerId(), dt);
    updateHUD(dt);
  }
}

// ==================== BOSS KEY: FAKE EXCEL SHEET (ESC) ====================
function isBossModeOpen() {
  return !$('boss-excel').classList.contains('hidden');
}

function toggleBossExcel() {
  const el = $('boss-excel');
  const open = el.classList.contains('hidden');
  el.classList.toggle('hidden', !open);
  el.setAttribute('aria-hidden', open ? 'false' : 'true');
  sound.setBossMuted(open);
  // Clear held driving keys when panicking
  if (open) {
    keysDown.clear();
    touchBits.clear();
  }
}

function buildFakeExcelGrid() {
  const table = $('excel-grid');
  const cols = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
  const rows = [
    ['Centro di Costo', 'Q1 2026', 'Q2 2026', 'Q3 2026', 'Q4 Forecast', 'Delta YoY', 'Stato'],
    ['Infrastruttura Cloud', '€ 42.180,00', '€ 44.910,00', '€ 43.250,00', '€ 45.800,00', '+4,2%', 'Approvato'],
    ['Licenze Software Enterprise', '€ 18.400,00', '€ 18.400,00', '€ 19.120,00', '€ 19.120,00', '+3,9%', 'Approvato'],
    ['Consulenza IT & Sicurezza', '€ 26.500,00', '€ 21.300,00', '€ 24.800,00', '€ 22.900,00', '-5,1%', 'In verifica'],
    ['Marketing Digitale EMEA', '€ 31.200,00', '€ 34.750,00', '€ 29.900,00', '€ 38.400,00', '+11,4%', 'Approvato'],
    ['Formazione Personale', '€ 6.800,00', '€ 8.200,00', '€ 5.400,00', '€ 9.100,00', '+2,8%', 'Pianificato'],
    ['Manutenzione Sede & Uffici', '€ 12.450,00', '€ 11.980,00', '€ 12.110,00', '€ 13.050,00', '+1,9%', 'Approvato'],
    ['Fornitura Caffè & Break Area', '€ 1.840,00', '€ 2.120,00', '€ 2.490,00', '€ 3.210,00', '+74,5%', 'Critico'],
    ['Logistica & Spedizioni', '€ 14.920,00', '€ 15.340,00', '€ 14.100,00', '€ 16.200,00', '+6,0%', 'Approvato'],
    ['Audit Compliance GDPR', '€ 9.500,00', '€ 4.200,00', '€ 3.800,00', '€ 7.600,00', '-2,4%', 'Completato'],
    ['R&D Progetti Interni', '€ 54.000,00', '€ 56.200,00', '€ 58.900,00', '€ 61.500,00', '+9,8%', 'Approvato'],
    ['Servizi Legali & Contratti', '€ 7.300,00', '€ 6.900,00', '€ 8.100,00', '€ 7.450,00', '+1,1%', 'In verifica'],
    ['Telefonia & Connettività', '€ 4.120,00', '€ 4.120,00', '€ 4.290,00', '€ 4.290,00', '+0,8%', 'Approvato'],
    ['TOTALE OPERATIVO', '€ 229.210,00', '€ 228.420,00', '€ 226.260,00', '€ 248.620,00', '+6,4%', 'Consolidato'],
  ];

  let html = '<thead><tr><th style="width:42px"></th>';
  for (const c of cols) html += `<th>${c}</th>`;
  html += '</tr></thead><tbody>';

  for (let r = 0; r < 22; r++) {
    const data = rows[r] || ['', '', '', '', '', '', ''];
    html += `<tr><td class="row-num">${r + 1}</td>`;
    for (let c = 0; c < cols.length; c++) {
      const val = data[c] || '';
      const isHdr = r === 0 || r === 13;
      const isNum = c >= 1 && c <= 5 && r > 0;
      const isActive = r === 7 && c === 3;
      const cls = [isHdr ? 'hdr-cell' : '', isNum ? 'num' : '', isActive ? 'active-cell' : '']
        .filter(Boolean)
        .join(' ');
      html += `<td class="${cls}">${val}</td>`;
    }
    html += '</tr>';
  }
  html += '</tbody>';
  table.innerHTML = html;
}

// ==================== BOOT ====================
initStaticUI();
requestAnimationFrame(mainLoop);
