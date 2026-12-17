// Core game constants, vehicles, colors, items, and Italian office humor

export const MAX_PLAYERS = 6;
export const FIXED_DT = 1 / 60;
export const SNAP_RATE_MS = 40; // 25 Hz authoritative snapshots

export const INPUT_BITS = {
  UP: 1 << 0,
  DOWN: 1 << 1,
  LEFT: 1 << 2,
  RIGHT: 1 << 3,
  DRIFT: 1 << 4,
  ITEM: 1 << 5,
  HORN: 1 << 6,
  RESET: 1 << 7,
};

export const VEHICLES = [
  {
    id: 'motogp',
    name: 'Ducazzi 999 GP',
    shortName: 'MotoGP',
    emoji: '🏍️',
    tagline: 'Ginocchio a terra e scintille vere.',
    stats: { speed: 4, accel: 4, drift: 4, weight: 3 },
    maxSpeed: 470,
    accel: 430,
    turnRate: 2.95,
    driftTurnMult: 1.38,
    weight: 1.0,
    engineBaseHz: 115,
    engineType: 'sawtooth',
    hornType: 'sport',
  },
  {
    id: 'vespa',
    name: 'Vespa 50 Truccata',
    shortName: 'Vespa 50',
    emoji: '🛵',
    tagline: 'Marmitta bucata, curva su un francobollo.',
    stats: { speed: 3, accel: 5, drift: 5, weight: 2 },
    maxSpeed: 448,
    accel: 485,
    turnRate: 3.35,
    driftTurnMult: 1.45,
    weight: 0.82,
    engineBaseHz: 165,
    engineType: 'square',
    hornType: 'vespa',
  },
  {
    id: 'chair',
    name: 'Sedia Ufficio Turbo',
    shortName: 'Sedia Turbo',
    emoji: '🪑',
    tagline: 'Con estintore CO2 legato allo schienale.',
    stats: { speed: 4, accel: 5, drift: 4, weight: 2 },
    maxSpeed: 462,
    accel: 475,
    turnRate: 3.25,
    driftTurnMult: 1.52,
    weight: 0.78,
    engineBaseHz: 88,
    engineType: 'triangle',
    hornType: 'squeak',
  },
  {
    id: 'apecar',
    name: 'Ape Car da Pista',
    shortName: 'Ape Car',
    emoji: '🛺',
    tagline: 'Lenta a partire ma sfonda chiunque.',
    stats: { speed: 3, accel: 3, drift: 3, weight: 5 },
    maxSpeed: 454,
    accel: 395,
    turnRate: 2.75,
    driftTurnMult: 1.35,
    weight: 1.55,
    engineBaseHz: 72,
    engineType: 'sawtooth',
    hornType: 'truck',
  },
  {
    id: 'cart',
    name: 'Carrello V12',
    shortName: 'Carrello V12',
    emoji: '🛒',
    tagline: 'Velocità folle, ruotina davanti impazzita.',
    stats: { speed: 5, accel: 4, drift: 3, weight: 3 },
    maxSpeed: 492,
    accel: 425,
    turnRate: 2.82,
    driftTurnMult: 1.32,
    weight: 1.05,
    engineBaseHz: 132,
    engineType: 'sawtooth',
    hornType: 'airhorn',
  },
  {
    id: 'graziella',
    name: 'Graziella Nitro',
    shortName: 'Graziella',
    emoji: '🚴',
    tagline: 'Cestino aerodinamico e campanello letale.',
    stats: { speed: 4, accel: 4, drift: 5, weight: 2 },
    maxSpeed: 460,
    accel: 465,
    turnRate: 3.3,
    driftTurnMult: 1.44,
    weight: 0.85,
    engineBaseHz: 145,
    engineType: 'triangle',
    hornType: 'bell',
  },
];

export const RIDER_COLORS = [
  { id: 'red', name: 'Rosso Corsa', hex: '#ef233c', accent: '#ffffff' },
  { id: 'yellow', name: 'Giallo Vale', hex: '#ffb703', accent: '#1d3557' },
  { id: 'blue', name: 'Blu Sprint', hex: '#0096ff', accent: '#ffffff' },
  { id: 'green', name: 'Verde Kawaz', hex: '#2ec4b6', accent: '#0b132b' },
  { id: 'orange', name: 'Arancio KTM', hex: '#ff6b00', accent: '#111111' },
  { id: 'purple', name: 'Viola Nitro', hex: '#9b5de5', accent: '#ffffff' },
  { id: 'pink', name: 'Rosa Giro', hex: '#ff4d94', accent: '#ffffff' },
  { id: 'lime', name: 'Lime Acido', hex: '#80ed99', accent: '#1b4332' },
];

export const ITEMS = {
  espresso: {
    id: 'espresso',
    name: 'Espresso Triplo',
    emoji: '☕',
    color: '#ff9f1c',
    desc: 'Turbo fiammeggiante per 2.2s!',
  },
  oil: {
    id: 'oil',
    name: 'Macchia di Caffè',
    emoji: '🍌',
    color: '#f7d154',
    desc: 'Lascia una trappola scivolosa dietro di te!',
  },
  mail: {
    id: 'mail',
    name: 'Mail "Rispondi a Tutti"',
    emoji: '📧',
    color: '#ef233c',
    desc: 'Missile a ricerca sul collega davanti!',
  },
  teams: {
    id: 'teams',
    name: 'Call dal Capo!',
    emoji: '📞',
    color: '#6264a7',
    desc: 'Sabota il 1° in classifica con una call Teams!',
  },
  shield: {
    id: 'shield',
    name: 'Scudo "In Ferie"',
    emoji: '🛡️',
    color: '#00bbf9',
    desc: 'Immune a tutto + spallate potenziate!',
  },
  extinguisher: {
    id: 'extinguisher',
    name: 'Estintore CO2',
    emoji: '🧯',
    color: '#e63946',
    desc: 'Super scatto + nuvola di schiuma dietro!',
  },
};

export const ITEM_KEYS = Object.keys(ITEMS);

export const CHAMPIONSHIP_POINTS = [25, 20, 16, 13, 11, 10];

export const FUNNY_NAMES = [
  'Vale Stanco',
  'Marc Mailquez',
  'Pecco Pausa',
  'Jorge Excel',
  'Enea Caffè',
  'Fabio Riunione',
  'Marco Ticket',
  'Luca Ferie',
  'Gigi Stampa',
  'Dani Deploy',
  'Simo Pranzo',
  'Ale Smartwork',
];

export const BOT_NAMES = [
  'BOT Stagista',
  'BOT Il Capo',
  'BOT Risorse Umane',
  'BOT IT Support',
  'BOT Commerciale',
  'BOT Stampante',
];

export const LOBBY_TAUNTS = [
  'Oggi paghi tu il caffè! ☕',
  'Pronto a sverniciarvi 🏍️',
  'Aspetta che chiudo Slack 👀',
  'Metto la freccia e vi passo 💨',
  'Chi arriva ultimo va al bar!',
  'Ho già il ginocchio a terra 🔥',
];

export const HORN_BUBBLES = [
  'BEEP BEEP!',
  'LARGO!',
  'PAGA IL CAFFÈ!',
  'SCUSA CAPO!',
  'PASSO IO!',
  'DRIN DRIN!',
  'IN RITARDO!',
  'OCCHIO!',
];

export const HIT_BUBBLES = [
  'MA CHE FAI?!',
  'CHIAMO LE HR!',
  'AIUTO!',
  'LA MIA SCHIENA!',
  'NON VALE!',
  'SABOTAGGIO!',
];

export const SPONSOR_BANNERS = [
  'CAFFÈ CORRETTINO',
  'EXCEL TURBO 365',
  'RIUNIONE INUTILE SPA',
  'FERIE NON APPROVATE',
  'VENERDÌ ORE 17:59',
  'DUCAZZI CORSE',
  'TICKET URGENTE SRL',
  'PAUSA BAGNO PRO',
  'STAMPANTE INCEPPATA',
  'SMARTWORKING GP',
];

export function getVehicleById(id) {
  return VEHICLES.find((v) => v.id === id) || VEHICLES[0];
}

export function getColorById(id) {
  return RIDER_COLORS.find((c) => c.id === id) || RIDER_COLORS[0];
}

export function randomFrom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}
