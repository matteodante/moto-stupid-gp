// Dual-Transport Multiplayer Manager:
// 1. Default 'relay': Corporate-firewall-friendly TLS WebSocket MQTT (Port 443 primary + automatic fallbacks) — NO P2P / NO UDP!
// 2. Optional 'p2p': Direct WebRTC PeerJS (ideal for home LANs)

import { MAX_PLAYERS } from './constants.js';
import { MqttLiteClient } from './mqtt-lite.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PEER_PREFIX = 'motostupidgp-v1-';

// Public TLS WebSocket MQTT brokers ordered by corporate-firewall compatibility (Port 443 first!)
export const RELAY_BROKERS = [
  { id: 0, label: 'Relay 443 (Anti-Firewall)', url: 'wss://demo.tbmq.io/mqtt', username: 'demo' },
  { id: 1, label: 'Relay Backup #1', url: 'wss://broker.connectmq.com:8084/mqtt', username: null },
  { id: 2, label: 'Relay Backup #2', url: 'wss://broker.emqx.io:8084/mqtt', username: null },
  { id: 3, label: 'Relay Backup #3', url: 'wss://broker.hivemq.com:8884/mqtt', username: null },
];

const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun1.l.google.com:19302' },
    { urls: 'stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
};

export function generateRoomCode() {
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  }
  return code;
}

export class NetworkManager {
  constructor(handlers) {
    this.handlers = handlers || {};
    this.transport = 'relay'; // 'relay' | 'p2p'
    this.brokerIndex = 0;
    this.mode = 'none'; // 'none' | 'solo' | 'host' | 'client'
    this.roomCode = '';
    this.localId = 'local';

    // Relay (MQTT WSS) state
    this.mqtt = null;
    this.clientUid = '';
    this.uidToPlayerId = new Map(); // host: clientUid -> playerId
    this.playerIdToUid = new Map(); // host: playerId -> clientUid
    this.lastSeen = new Map(); // host: playerId -> timestamp
    this.hostLastSeen = 0;

    // P2P (PeerJS) state
    this.peer = null;
    this.connections = new Map(); // host: playerId -> DataConnection
    this.peerToPlayerId = new Map(); // host: peerId -> playerId
    this.hostConn = null;

    this.pingTimer = null;
    this.pings = new Map();
    this.nextPlayerSeq = 2;

    // Notify room on tab close
    window.addEventListener('beforeunload', () => {
      if (this.transport === 'relay' && this.mqtt && this.mqtt.connected) {
        if (this.mode === 'client') {
          this.mqtt.publish(this.topicHost(), JSON.stringify({ f: this.clientUid, t: 'leave' }));
        } else if (this.mode === 'host') {
          this.mqtt.publish(this.topicBroadcast(), JSON.stringify({ to: '*', t: 'host_closed' }));
        }
      }
    });
  }

  get isHost() {
    return this.mode === 'host' || this.mode === 'solo';
  }

  get isOnline() {
    return this.mode === 'host' || this.mode === 'client';
  }

  get transportLabel() {
    if (this.mode === 'solo') return '🤖 SOLO';
    if (this.transport === 'p2p') return '⚡ P2P';
    return this.brokerIndex === 0 ? '☁️ HTTPS 443' : `☁️ Relay #${this.brokerIndex}`;
  }

  topicHost() {
    return `msgp/v1/${this.roomCode}/h`;
  }

  topicBroadcast() {
    return `msgp/v1/${this.roomCode}/b`;
  }

  getInviteQuery() {
    const params = new URLSearchParams();
    params.set('room', this.roomCode);
    if (this.transport === 'p2p') {
      params.set('t', 'p2p');
    } else if (this.brokerIndex > 0) {
      params.set('b', String(this.brokerIndex));
    }
    return '?' + params.toString();
  }

  destroy() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }

    // Graceful leave notice on Relay
    if (this.transport === 'relay' && this.mqtt && this.mqtt.connected) {
      if (this.mode === 'client') {
        this.mqtt.publish(this.topicHost(), JSON.stringify({ f: this.clientUid, t: 'leave' }));
      } else if (this.mode === 'host') {
        this.mqtt.publish(this.topicBroadcast(), JSON.stringify({ to: '*', t: 'host_closed' }));
      }
    }

    try {
      this.mqtt?.close();
    } catch {}
    this.mqtt = null;

    try {
      for (const conn of this.connections.values()) conn.close();
      this.hostConn?.close();
      this.peer?.destroy();
    } catch {}

    this.connections.clear();
    this.peerToPlayerId.clear();
    this.uidToPlayerId.clear();
    this.playerIdToUid.clear();
    this.lastSeen.clear();
    this.pings.clear();
    this.hostConn = null;
    this.peer = null;
    this.mode = 'none';
    this.roomCode = '';
  }

  startSolo() {
    this.destroy();
    this.mode = 'solo';
    this.localId = 'p1';
    this.roomCode = 'SOLO';
  }

  // ==================== CREATE ROOM ====================
  async createRoom(opts = {}) {
    this.destroy();
    const transport = opts.transport || 'relay';
    this.transport = transport;
    if (transport === 'p2p') {
      return this.createRoomP2P(opts.code || null);
    }
    return this.createRoomRelay(opts.code || null);
  }

  async connectAnyRelayBroker(preferredIndex = null) {
    const order =
      preferredIndex !== null && RELAY_BROKERS[preferredIndex]
        ? [RELAY_BROKERS[preferredIndex], ...RELAY_BROKERS.filter((b) => b.id !== preferredIndex)]
        : RELAY_BROKERS;

    let lastErr = null;
    for (const broker of order) {
      const client = new MqttLiteClient(broker.url, { username: broker.username });
      try {
        await client.connect(4800);
        this.brokerIndex = broker.id;
        return client;
      } catch (err) {
        lastErr = err;
        client.close();
      }
    }
    throw new Error(
      'Nessun relay WebSocket raggiungibile (' + (lastErr?.message || 'controlla connessione') + '). Prova la modalità P2P!'
    );
  }

  async createRoomRelay(desiredCode = null) {
    const mqtt = await this.connectAnyRelayBroker(null);
    const code = (desiredCode || generateRoomCode()).toUpperCase();

    this.mqtt = mqtt;
    this.mode = 'host';
    this.roomCode = code;
    this.localId = 'p1';
    this.nextPlayerSeq = 2;

    mqtt.onMessage = (topic, text) => {
      if (topic !== this.topicHost()) return;
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || !msg.f) return;
      this.handleRelayHostMessage(msg.f, msg);
    };

    mqtt.onClose = () => {
      if (this.mode === 'host') {
        this.handlers.onError?.('Connessione al relay persa. Riprova a creare la stanza.');
      }
    };

    mqtt.subscribe(this.topicHost());

    // Heartbeat ping + stale client cleanup (9.5s timeout)
    this.pingTimer = setInterval(() => {
      const now = Date.now();
      this.broadcast({ t: 'ping', ts: now });
      for (const [pid, ts] of Array.from(this.lastSeen.entries())) {
        if (now - ts > 9500) {
          this.dropRelayClient(pid);
        }
      }
    }, 2500);

    return { roomCode: code, playerId: this.localId, transport: 'relay', brokerIndex: this.brokerIndex };
  }

  handleRelayHostMessage(uid, msg) {
    const now = Date.now();
    if (msg.t === 'hello') {
      let pid = this.uidToPlayerId.get(uid);
      if (!pid) {
        if (this.uidToPlayerId.size >= MAX_PLAYERS - 1) {
          this.sendToUid(uid, { t: 'reject', reason: 'Stanza piena (max 6 piloti)!' });
          return;
        }
        pid = 'p' + this.nextPlayerSeq++;
        this.uidToPlayerId.set(uid, pid);
        this.playerIdToUid.set(pid, uid);
      }
      this.lastSeen.set(pid, now);
      this.handlers.onClientHello?.(pid, msg);
      return;
    }

    const pid = this.uidToPlayerId.get(uid);
    if (!pid) return;
    this.lastSeen.set(pid, now);

    if (msg.t === 'leave') {
      this.dropRelayClient(pid);
      return;
    }

    if (msg.t === 'pong' && typeof msg.ts === 'number') {
      const rtt = Math.max(1, Math.min(999, Math.round((now - msg.ts) * 0.5)));
      this.pings.set(pid, rtt);
      this.handlers.onPingUpdate?.(pid, rtt);
      return;
    }

    this.handlers.onClientMessage?.(pid, msg);
  }

  dropRelayClient(pid) {
    const uid = this.playerIdToUid.get(pid);
    if (uid) this.uidToPlayerId.delete(uid);
    this.playerIdToUid.delete(pid);
    this.lastSeen.delete(pid);
    this.pings.delete(pid);
    this.handlers.onClientLeft?.(pid);
  }

  sendToUid(uid, msg) {
    if (!this.mqtt || !this.mqtt.connected) return;
    this.mqtt.publish(this.topicBroadcast(), JSON.stringify({ ...msg, to: uid }));
  }

  // ==================== JOIN ROOM ====================
  async joinRoom(rawCode, profile, opts = {}) {
    this.destroy();
    const code = rawCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length < 3) {
      throw new Error('Inserisci un codice stanza valido (4 caratteri).');
    }
    const transport = opts.transport || 'relay';
    this.transport = transport;
    if (transport === 'p2p') {
      return this.joinRoomP2P(code, profile);
    }
    return this.joinRoomRelay(code, profile, opts.brokerIndex ?? 0);
  }

  async joinRoomRelay(code, profile, brokerIndex = 0) {
    const mqtt = await this.connectAnyRelayBroker(brokerIndex);
    this.mqtt = mqtt;
    this.roomCode = code;
    this.clientUid = 'u_' + Math.random().toString(36).slice(2, 10);

    return new Promise((resolve, reject) => {
      let settled = false;
      let retryTimer = null;

      const fail = (message) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        clearTimeout(retryTimer);
        this.destroy();
        reject(new Error(message));
      };

      const timeout = setTimeout(() => {
        fail(`Stanza "${code}" non trovata! Verifica il codice o che l'host sia nella stanza.`);
      }, 7500);

      mqtt.onMessage = (topic, text) => {
        if (topic !== this.topicBroadcast()) return;
        let msg;
        try {
          msg = JSON.parse(text);
        } catch {
          return;
        }
        if (!msg || typeof msg !== 'object') return;
        // Filter targeted messages
        if (msg.to && msg.to !== '*' && msg.to !== this.clientUid) return;

        this.hostLastSeen = Date.now();

        if (msg.t === 'host_closed') {
          if (!settled) fail('L\'host ha chiuso la stanza.');
          else this.handlers.onHostDisconnected?.();
          return;
        }
        if (msg.t === 'ping') {
          this.sendToHost({ t: 'pong', ts: msg.ts });
          return;
        }
        if (msg.t === 'reject') {
          fail(msg.reason || 'Connessione rifiutata.');
          return;
        }
        if (msg.t === 'welcome' && !settled) {
          settled = true;
          clearTimeout(timeout);
          clearTimeout(retryTimer);
          this.mode = 'client';
          this.localId = msg.playerId;
          this.hostLastSeen = Date.now();

          // Watchdog for host disconnect (12s silent)
          this.pingTimer = setInterval(() => {
            if (Date.now() - this.hostLastSeen > 12000) {
              this.handlers.onHostDisconnected?.();
            }
          }, 3000);

          resolve(msg);
          return;
        }
        if (settled) {
          this.handlers.onHostMessage?.(msg);
        }
      };

      mqtt.onClose = () => {
        if (!settled) fail('Connessione al relay interrotta.');
        else this.handlers.onHostDisconnected?.();
      };

      mqtt.subscribe(this.topicBroadcast());

      const sendHello = () => {
        mqtt.publish(
          this.topicHost(),
          JSON.stringify({
            f: this.clientUid,
            t: 'hello',
            name: profile.name,
            vehicle: profile.vehicle,
            color: profile.color,
          })
        );
      };

      // Brief wait for SUBACK to register, then send hello (and retry once at 1.4s)
      setTimeout(sendHello, 160);
      retryTimer = setTimeout(() => {
        if (!settled) sendHello();
      }, 1500);
    });
  }

  // ==================== OPTIONAL P2P (PEERJS WEBRTC) ====================
  createRoomP2P(desiredCode = null) {
    return new Promise((resolve, reject) => {
      if (!window.Peer) {
        reject(new Error('Libreria PeerJS non caricata. Ricarica la pagina.'));
        return;
      }

      let attempts = 0;
      const tryOpen = (code) => {
        attempts++;
        const peerId = PEER_PREFIX + code;
        const peer = new window.Peer(peerId, { debug: 0, config: ICE_CONFIG });
        this.peer = peer;

        let settled = false;
        const timeout = setTimeout(() => {
          if (!settled) {
            settled = true;
            this.destroy();
            reject(new Error('Timeout P2P (probabilmente bloccato dal firewall aziendale). Usa la modalità Relay HTTPS 443!'));
          }
        }, 10000);

        peer.on('open', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          this.mode = 'host';
          this.roomCode = code;
          this.localId = 'p1';
          this.nextPlayerSeq = 2;
          this.setupHostP2PListeners(peer);
          resolve({ roomCode: code, playerId: this.localId, transport: 'p2p' });
        });

        peer.on('error', (err) => {
          if (!settled) {
            if (err.type === 'unavailable-id' && attempts < 4) {
              clearTimeout(timeout);
              try { peer.destroy(); } catch {}
              tryOpen(generateRoomCode());
              return;
            }
            settled = true;
            clearTimeout(timeout);
            this.destroy();
            reject(new Error(this.friendlyError(err)));
          } else {
            this.handlers.onError?.(this.friendlyError(err));
          }
        });
      };

      tryOpen((desiredCode || generateRoomCode()).toUpperCase());
    });
  }

  setupHostP2PListeners(peer) {
    peer.on('connection', (conn) => {
      conn.on('data', (msg) => {
        if (!msg || typeof msg !== 'object') return;
        this.handleHostP2PMessage(conn, msg);
      });
      const handleDrop = () => {
        const pid = this.peerToPlayerId.get(conn.peer);
        if (pid) {
          this.peerToPlayerId.delete(conn.peer);
          this.connections.delete(pid);
          this.pings.delete(pid);
          this.handlers.onClientLeft?.(pid);
        }
      };
      conn.on('close', handleDrop);
      conn.on('error', handleDrop);
    });

    peer.on('disconnected', () => {
      try {
        if (this.peer && !this.peer.destroyed) this.peer.reconnect();
      } catch {}
    });

    this.pingTimer = setInterval(() => {
      const now = Date.now();
      for (const conn of this.connections.values()) {
        if (conn.open) {
          try { conn.send({ t: 'ping', ts: now }); } catch {}
        }
      }
    }, 2500);
  }

  handleHostP2PMessage(conn, msg) {
    if (msg.t === 'hello') {
      let pid = this.peerToPlayerId.get(conn.peer);
      if (!pid) {
        if (this.connections.size >= MAX_PLAYERS - 1) {
          try { conn.send({ t: 'reject', reason: 'Stanza piena (max 6 piloti)!' }); } catch {}
          setTimeout(() => conn.close(), 250);
          return;
        }
        pid = 'p' + this.nextPlayerSeq++;
        this.peerToPlayerId.set(conn.peer, pid);
        this.connections.set(pid, conn);
      }
      this.handlers.onClientHello?.(pid, msg, conn);
      return;
    }

    const pid = this.peerToPlayerId.get(conn.peer);
    if (!pid) return;

    if (msg.t === 'pong' && typeof msg.ts === 'number') {
      const rtt = Math.max(1, Math.min(999, Math.round((Date.now() - msg.ts) * 0.5)));
      this.pings.set(pid, rtt);
      this.handlers.onPingUpdate?.(pid, rtt);
      return;
    }

    this.handlers.onClientMessage?.(pid, msg);
  }

  joinRoomP2P(code, profile) {
    return new Promise((resolve, reject) => {
      if (!window.Peer) {
        reject(new Error('Libreria PeerJS non caricata. Ricarica la pagina.'));
        return;
      }
      const peer = new window.Peer(undefined, { debug: 0, config: ICE_CONFIG });
      this.peer = peer;

      let settled = false;
      const fail = (message) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        this.destroy();
        reject(new Error(message));
      };

      const timeout = setTimeout(() => {
        fail('Timeout P2P! Se sei su rete aziendale usa la modalità Relay HTTPS 443.');
      }, 10000);

      peer.on('open', () => {
        const conn = peer.connect(PEER_PREFIX + code, { reliable: true });
        this.hostConn = conn;
        conn.on('open', () => {
          conn.send({ t: 'hello', name: profile.name, vehicle: profile.vehicle, color: profile.color });
        });
        conn.on('data', (msg) => {
          if (!msg || typeof msg !== 'object') return;
          if (msg.t === 'ping') {
            try { conn.send({ t: 'pong', ts: msg.ts }); } catch {}
            return;
          }
          if (msg.t === 'reject') {
            fail(msg.reason || 'Connessione rifiutata.');
            return;
          }
          if (msg.t === 'welcome' && !settled) {
            settled = true;
            clearTimeout(timeout);
            this.mode = 'client';
            this.roomCode = code;
            this.localId = msg.playerId;
            resolve(msg);
            return;
          }
          this.handlers.onHostMessage?.(msg);
        });
        conn.on('close', () => {
          if (!settled) fail('Connessione chiusa dall\'host.');
          else this.handlers.onHostDisconnected?.();
        });
        conn.on('error', (err) => {
          if (!settled) fail(this.friendlyError(err));
          else this.handlers.onHostDisconnected?.();
        });
      });

      peer.on('error', (err) => {
        if (!settled) fail(this.friendlyError(err));
        else this.handlers.onError?.(this.friendlyError(err));
      });
    });
  }

  // ==================== UNIFIED SEND METHODS ====================
  sendToHost(msg) {
    if (this.mode !== 'client') return;
    if (this.transport === 'relay') {
      if (this.mqtt && this.mqtt.connected) {
        this.mqtt.publish(this.topicHost(), JSON.stringify({ ...msg, f: this.clientUid }));
      }
    } else if (this.hostConn && this.hostConn.open) {
      try {
        this.hostConn.send(msg);
      } catch {}
    }
  }

  sendToClient(playerId, msg) {
    if (this.mode !== 'host') return;
    if (this.transport === 'relay') {
      const uid = this.playerIdToUid.get(playerId);
      if (uid) this.sendToUid(uid, msg);
    } else {
      const conn = this.connections.get(playerId);
      if (conn && conn.open) {
        try {
          conn.send(msg);
        } catch {}
      }
    }
  }

  broadcast(msg) {
    if (this.mode !== 'host') return;
    if (this.transport === 'relay') {
      if (this.mqtt && this.mqtt.connected) {
        this.mqtt.publish(this.topicBroadcast(), JSON.stringify({ ...msg, to: '*' }));
      }
    } else {
      for (const conn of this.connections.values()) {
        if (conn.open) {
          try {
            conn.send(msg);
          } catch {}
        }
      }
    }
  }

  friendlyError(err) {
    const type = err?.type || '';
    if (type === 'peer-unavailable') {
      return 'Stanza non trovata! Controlla il codice di 4 caratteri.';
    }
    if (type === 'network' || type === 'server-error' || type === 'socket-error') {
      return 'P2P bloccato dalla rete. Usa la modalità "☁️ Relay HTTPS 443"!';
    }
    return err?.message || 'Errore di connessione.';
  }
}
