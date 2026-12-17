// PeerJS WebRTC P2P Multiplayer Manager (Host-Authoritative Star Topology, 100% static GitHub Pages compatible)

import { MAX_PLAYERS } from './constants.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PEER_PREFIX = 'motostupidgp-v1-';

const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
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
    this.peer = null;
    this.mode = 'none'; // 'none' | 'solo' | 'host' | 'client'
    this.roomCode = '';
    this.localId = 'local';
    this.connections = new Map(); // host: playerId -> DataConnection
    this.peerToPlayerId = new Map(); // host: peerId -> playerId
    this.hostConn = null; // client -> host DataConnection
    this.pingTimer = null;
    this.pings = new Map(); // playerId -> ms
    this.nextPlayerSeq = 2;
  }

  get isHost() {
    return this.mode === 'host' || this.mode === 'solo';
  }

  get isOnline() {
    return this.mode === 'host' || this.mode === 'client';
  }

  destroy() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    try {
      for (const conn of this.connections.values()) conn.close();
      this.hostConn?.close();
      this.peer?.destroy();
    } catch {}
    this.connections.clear();
    this.peerToPlayerId.clear();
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

  createRoom(desiredCode = null) {
    this.destroy();
    return new Promise((resolve, reject) => {
      if (!window.Peer) {
        reject(new Error('Libreria PeerJS non caricata. Ricarica la pagina.'));
        return;
      }

      let attempts = 0;
      const tryOpen = (code) => {
        attempts++;
        const peerId = PEER_PREFIX + code;
        const peer = new window.Peer(peerId, {
          debug: 0,
          config: ICE_CONFIG,
        });
        this.peer = peer;

        let settled = false;
        const timeout = setTimeout(() => {
          if (!settled) {
            settled = true;
            this.destroy();
            reject(new Error('Timeout connessione al server P2P. Riprova tra un secondo.'));
          }
        }, 12000);

        peer.on('open', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          this.mode = 'host';
          this.roomCode = code;
          this.localId = 'p1';
          this.nextPlayerSeq = 2;
          this.setupHostListeners(peer);
          resolve({ roomCode: code, playerId: this.localId });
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

  setupHostListeners(peer) {
    peer.on('connection', (conn) => {
      conn.on('data', (msg) => {
        if (!msg || typeof msg !== 'object') return;
        this.handleHostMessage(conn, msg);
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
      // Attempt silent signaling reconnect while keeping live WebRTC DataChannels alive!
      try {
        if (this.peer && !this.peer.destroyed) this.peer.reconnect();
      } catch {}
    });

    // Periodic ping for lobby latency readout
    this.pingTimer = setInterval(() => {
      const now = Date.now();
      for (const conn of this.connections.values()) {
        if (conn.open) {
          try { conn.send({ t: 'ping', ts: now }); } catch {}
        }
      }
    }, 2500);
  }

  handleHostMessage(conn, msg) {
    if (msg.t === 'hello') {
      // Check existing or assign new playerId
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

  joinRoom(rawCode, profile) {
    this.destroy();
    const code = rawCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    return new Promise((resolve, reject) => {
      if (code.length < 3) {
        reject(new Error('Inserisci un codice stanza valido (4 caratteri).'));
        return;
      }
      if (!window.Peer) {
        reject(new Error('Libreria PeerJS non caricata. Ricarica la pagina.'));
        return;
      }

      const peer = new window.Peer(undefined, {
        debug: 0,
        config: ICE_CONFIG,
      });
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
        fail('Impossibile connettersi alla stanza "' + code + '". Verifica il codice o che l\'host sia online.');
      }, 11000);

      peer.on('open', () => {
        const hostId = PEER_PREFIX + code;
        const conn = peer.connect(hostId, { reliable: true });
        this.hostConn = conn;

        conn.on('open', () => {
          conn.send({
            t: 'hello',
            name: profile.name,
            vehicle: profile.vehicle,
            color: profile.color,
          });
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
          if (!settled) {
            fail('Connessione chiusa dall\'host.');
          } else {
            this.handlers.onHostDisconnected?.();
          }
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

  sendToHost(msg) {
    if (this.mode === 'client' && this.hostConn && this.hostConn.open) {
      try {
        this.hostConn.send(msg);
      } catch {}
    }
  }

  sendToClient(playerId, msg) {
    const conn = this.connections.get(playerId);
    if (conn && conn.open) {
      try {
        conn.send(msg);
      } catch {}
    }
  }

  broadcast(msg) {
    if (this.mode !== 'host') return;
    for (const conn of this.connections.values()) {
      if (conn.open) {
        try {
          conn.send(msg);
        } catch {}
      }
    }
  }

  friendlyError(err) {
    const type = err?.type || '';
    if (type === 'peer-unavailable') {
      return 'Stanza non trovata! Controlla il codice di 4 caratteri.';
    }
    if (type === 'network' || type === 'server-error' || type === 'socket-error') {
      return 'Errore di rete verso il broker P2P. Controlla la connessione internet o il firewall aziendale.';
    }
    if (type === 'browser-incompatible') {
      return 'Il tuo browser non supporta WebRTC.';
    }
    return err?.message || 'Errore di connessione P2P.';
  }
}
