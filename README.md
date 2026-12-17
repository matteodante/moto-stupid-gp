# 🏍️ Moto Stupid GP — Gran Premio della Pausa Caffè

### 👉 **[GIOCA ORA NEL BROWSER → https://matteodante.github.io/moto-stupid-gp/](https://matteodante.github.io/moto-stupid-gp/)**

Gioco multiplayer di corse MotoGP demenziali da browser per **2–6 colleghi d'ufficio**, ognuno dal proprio PC (o telefono), **100% statico** su GitHub Pages senza alcun server da mantenere.

> **Regola ufficiale:** chi arriva ultimo paga il caffè! ☕

## Funziona anche da PC aziendali (Anti-Firewall!)

Di default il multiplayer usa un **Relay WebSocket HTTPS sulla porta 443** (zero P2P, zero UDP, zero WebRTC bloccato dai firewall d'ufficio!) con fallback automatico su più broker. Per partite su rete domestica/LAN è comunque disponibile anche la modalità opzionale **⚡ P2P Diretto**.

## Ottimizzato per Telefono (iOS & Android)

Perfetto per giocarci in pausa caffè dai telefoni personali (in 4G/5G, zero traffico sulla rete aziendale!):
- **📱 QR Code istantaneo in Lobby:** l'host mostra il QR sullo schermo, i colleghi inquadrano con la fotocamera ed entrano subito nella stanza (oppure **📤 Condividi Link** direttamente su WhatsApp).
- **🤖 Auto-Gas attivo di default:** sui telefoni accelera da solo (attivabile/disattivabile al volo), così guidi comodamente con due pollici.
- **◀ ▶ Sterzo continuo Drag-to-Steer:** fai scorrere il pollice sinistro tra sinistra e destra senza sollevare il dito.
- **🔥 Derapa & ⚡ Oggetto dinamico** sul pollice destro + vibrazione aptica + supporto sia verticale che orizzontale.

## Comandi PC / Tastiera

| Tasto | Azione |
| --- | --- |
| `W A S D` o `↑ ↓ ← →` | Accelera, frena/retromarcia, sterza |
| `SHIFT` (o `Z`) | **Piega & Derapa** — tieni premuto in curva per caricare il Mini-Turbo (Blu → Arancio → Viola) |
| `SPAZIO` (o `E` / `X`) | **Usa Oggetto** (se ne hai uno) oppure **Impennata** (+velocità in rettilineo!) |
| `H` (o `C`) | **Clacson** (suono personalizzato per ogni mezzo + fumetto!) |
| `R` | **Raddrizza Moto** — rimette subito il mezzo dritto in pista se ti giri o finisci contro un muro |
| `ESC` | **📊 Tasto Panico** — trasforma lo schermo in un finto foglio Excel e muta subito l'audio |

*Supporta anche controlli touch automatici se un collega si collega dal telefono!*

## Contenuti

- **6 Mezzi Assurdi:** Ducazzi 999 GP, Vespa 50 Truccata, Sedia Ufficio Turbo con estintore, Ape Car da Pista, Carrello della Spesa V12, Graziella Nitro.
- **4 Circuiti:** *Mugellino dell'Ufficio*, *Pausa Caffè Ring*, *Monza de Noantri* e *Open Space GP*.
- **6 Oggetti Stupidi** (disattivabili per modalità *MotoGP Puro*): Espresso Triplo, Macchia di Caffè, Mail "Rispondi a Tutti" a ricerca (con allarme in arrivo!), Call dal Capo su Teams (rifiutabile al volo!), Scudo "Sono in Ferie", Estintore CO2.
- **Modalità Gara Singola o Campionato 4 Gare** con classifica a punti MotoGP, Giro Veloce e timbro **☕ PAGA IL CAFFÈ** sull'ultimo classificato.
- **Bot d'Ufficio automatici** per riempire la griglia (o giocare subito in solitaria).

## Test in locale

```bash
python3 -m http.server 8080
```
Poi apri `http://localhost:8080` in due o più schede del browser!
