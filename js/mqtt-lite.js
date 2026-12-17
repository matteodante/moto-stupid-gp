// Ultra-lightweight, zero-dependency MQTT 3.1.1 over WebSocket (WSS) client
// Supports port 443 corporate-firewall-friendly relays + multi-packet binary framing

const enc = new TextEncoder();
const dec = new TextDecoder();

function encodeVarLen(len) {
  const out = [];
  do {
    let b = len & 0x7f;
    len >>= 7;
    if (len > 0) b |= 0x80;
    out.push(b);
  } while (len > 0);
  return out;
}

function encodeUtf8Str(str) {
  const bytes = enc.encode(str);
  const out = new Uint8Array(2 + bytes.length);
  out[0] = (bytes.length >> 8) & 0xff;
  out[1] = bytes.length & 0xff;
  out.set(bytes, 2);
  return out;
}

function concatBytes(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function buildPacket(headerByte, bodyParts) {
  const body = concatBytes(bodyParts);
  const varLen = new Uint8Array(encodeVarLen(body.length));
  const out = new Uint8Array(1 + varLen.length + body.length);
  out[0] = headerByte;
  out.set(varLen, 1);
  out.set(body, 1 + varLen.length);
  return out;
}

export class MqttLiteClient {
  constructor(url, opts = {}) {
    this.url = url;
    this.username = opts.username || null;
    this.clientId = opts.clientId || 'msgp_' + Math.random().toString(36).slice(2, 11);
    this.ws = null;
    this.connected = false;
    this.closed = false;
    this.msgId = 1;
    this.buf = new Uint8Array(0);
    this.keepAliveTimer = null;
    this.onMessage = null;
    this.onClose = null;
  }

  connect(timeoutMs = 5500) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.close();
        reject(err instanceof Error ? err : new Error(String(err)));
      };

      const timer = setTimeout(() => fail(new Error('Timeout connessione relay WebSocket')), timeoutMs);

      let ws;
      try {
        ws = new WebSocket(this.url, ['mqtt']);
      } catch (e) {
        fail(e);
        return;
      }
      this.ws = ws;
      ws.binaryType = 'arraybuffer';

      ws.onopen = () => {
        const flags = 0x02 | (this.username ? 0x80 : 0);
        const parts = [
          encodeUtf8Str('MQTT'),
          new Uint8Array([4, flags, 0, 50]), // protocol level 4 (3.1.1), keepalive 50s
          encodeUtf8Str(this.clientId),
        ];
        if (this.username) parts.push(encodeUtf8Str(this.username));
        try {
          ws.send(buildPacket(0x10, parts));
        } catch (e) {
          fail(e);
        }
      };

      ws.onmessage = (ev) => {
        const chunk = new Uint8Array(ev.data);
        this.appendAndParse(chunk, (pktType, payload) => {
          if (pktType === 2) {
            // CONNACK
            if (payload.length >= 2 && payload[1] === 0) {
              if (!settled) {
                settled = true;
                clearTimeout(timer);
                this.connected = true;
                this.startKeepAlive();
                resolve();
              }
            } else {
              fail(new Error('Broker ha rifiutato la connessione (code ' + payload[1] + ')'));
            }
          } else if (pktType === 3) {
            // PUBLISH
            this.handlePublish(payload);
          }
        });
      };

      ws.onerror = () => {
        if (!settled) fail(new Error('Impossibile raggiungere il relay ' + this.url));
      };

      ws.onclose = () => {
        this.stopKeepAlive();
        const wasConnected = this.connected;
        this.connected = false;
        if (!settled) {
          fail(new Error('Connessione WebSocket chiusa prima del handshake'));
        } else if (wasConnected && !this.closed) {
          this.onClose?.();
        }
      };
    });
  }

  appendAndParse(chunk, onPacket) {
    if (this.buf.length === 0) {
      this.buf = chunk;
    } else {
      const merged = new Uint8Array(this.buf.length + chunk.length);
      merged.set(this.buf, 0);
      merged.set(chunk, this.buf.length);
      this.buf = merged;
    }

    let offset = 0;
    while (offset + 2 <= this.buf.length) {
      const header = this.buf[offset];
      const pktType = header >> 4;
      const qos = (header >> 1) & 0x03;

      // Decode variable-length Remaining Length
      let mult = 1;
      let remLen = 0;
      let lenBytes = 0;
      let completeVarLen = false;
      for (let i = 0; i < 4; i++) {
        if (offset + 1 + i >= this.buf.length) break;
        const b = this.buf[offset + 1 + i];
        remLen += (b & 0x7f) * mult;
        lenBytes++;
        if ((b & 0x80) === 0) {
          completeVarLen = true;
          break;
        }
        mult *= 128;
      }
      if (!completeVarLen) break;

      const totalPktLen = 1 + lenBytes + remLen;
      if (offset + totalPktLen > this.buf.length) break;

      const body = this.buf.subarray(offset + 1 + lenBytes, offset + totalPktLen);
      offset += totalPktLen;

      if (pktType === 3) {
        this.handlePublish(body, qos);
      } else {
        onPacket(pktType, body);
      }
    }

    if (offset > 0) {
      this.buf = offset === this.buf.length ? new Uint8Array(0) : this.buf.slice(offset);
    }
  }

  handlePublish(body, qos = 0) {
    if (body.length < 2) return;
    const topicLen = (body[0] << 8) | body[1];
    if (2 + topicLen > body.length) return;
    const topic = dec.decode(body.subarray(2, 2 + topicLen));
    let payloadStart = 2 + topicLen;
    if (qos > 0) payloadStart += 2; // skip packet identifier if QoS > 0
    if (payloadStart > body.length) return;
    const text = dec.decode(body.subarray(payloadStart));
    this.onMessage?.(topic, text);
  }

  subscribe(topic) {
    if (!this.connected || !this.ws || this.ws.readyState !== 1) return;
    const id = this.msgId++;
    if (this.msgId > 65000) this.msgId = 1;
    const pkt = buildPacket(0x82, [
      new Uint8Array([(id >> 8) & 0xff, id & 0xff]),
      encodeUtf8Str(topic),
      new Uint8Array([0]), // QoS 0
    ]);
    try {
      this.ws.send(pkt);
    } catch {}
  }

  publish(topic, text) {
    if (!this.connected || !this.ws || this.ws.readyState !== 1) return;
    const pkt = buildPacket(0x30, [encodeUtf8Str(topic), enc.encode(text)]);
    try {
      this.ws.send(pkt);
    } catch {}
  }

  startKeepAlive() {
    this.stopKeepAlive();
    this.keepAliveTimer = setInterval(() => {
      if (this.connected && this.ws && this.ws.readyState === 1) {
        try {
          this.ws.send(new Uint8Array([0xc0, 0x00])); // PINGREQ
        } catch {}
      }
    }, 24000);
  }

  stopKeepAlive() {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }

  close() {
    this.closed = true;
    this.stopKeepAlive();
    if (this.ws) {
      try {
        if (this.ws.readyState === 1) {
          this.ws.send(new Uint8Array([0xe0, 0x00])); // DISCONNECT
        }
        this.ws.close();
      } catch {}
      this.ws = null;
    }
    this.connected = false;
  }
}
