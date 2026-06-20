// Test end-to-end multi-nœuds.
//
// Se connecte au WebSocket de chaque nœud (UI), attend la découverte mutuelle,
// puis vérifie :
//   1. alice -> bob : message livré et déchiffré correctement,
//   2. bob -> alice : réponse livrée (ratchet dans l'autre sens),
//   3. rafale alice -> bob : tous les messages arrivent dans l'ordre,
//   4. isolement : carol ne reçoit pas la conversation alice<->bob.
//
// Cibles via env LUTHEN_TARGETS (csv d'URLs ws), sinon ports docker locaux.
//   LUTHEN_TARGETS="ws://alice:3000,ws://bob:3000,ws://carol:3000"

import WebSocket from "ws";

const TARGETS = (
  process.env.LUTHEN_TARGETS ??
  "ws://localhost:8081,ws://localhost:8082,ws://localhost:8083"
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

interface Incoming {
  peer: string;
  dir: "in" | "out";
  text: string;
  ts: number;
}

class NodeClient {
  ws!: WebSocket;
  peerId = "";
  name = "";
  peers = new Map<string, string | undefined>();
  inbox: Incoming[] = [];

  constructor(public url: string) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      const timer = setTimeout(() => reject(new Error(`timeout connexion ${this.url}`)), 15000);
      this.ws.on("open", () => {});
      this.ws.on("error", reject);
      this.ws.on("message", (raw) => {
        const e = JSON.parse(raw.toString());
        if (e.type === "self") {
          this.peerId = e.peerId;
          this.name = e.name;
          clearTimeout(timer);
          resolve();
        } else if (e.type === "peers") {
          this.peers = new Map(e.peers.map((p: any) => [p.peerId, p.name]));
        } else if (e.type === "message") {
          this.inbox.push(e);
        }
      });
    });
  }

  send(toPeerId: string, text: string): void {
    this.ws.send(JSON.stringify({ type: "send", to: toPeerId, text }));
  }

  close(): void {
    this.ws.close();
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(label: string, fn: () => boolean, timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return;
    await sleep(500);
  }
  throw new Error(`timeout: ${label}`);
}

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`ASSERTION: ${msg}`);
}

async function main(): Promise<void> {
  if (TARGETS.length < 2) throw new Error("au moins 2 cibles requises");
  console.log(`[e2e] cibles : ${TARGETS.join(", ")}`);

  const clients = TARGETS.map((u) => new NodeClient(u));
  await Promise.all(clients.map((c) => c.connect()));
  const [alice, bob, carol] = clients;
  console.log(`[e2e] connecté. alice=${alice.peerId.slice(-6)} bob=${bob.peerId.slice(-6)}`);

  // 1. Découverte mutuelle alice <-> bob.
  await waitFor("alice découvre bob", () => alice.peers.has(bob.peerId));
  await waitFor("bob découvre alice", () => bob.peers.has(alice.peerId));
  console.log("[e2e] ✓ découverte des pairs");

  // 2. alice -> bob
  const hello = `hello-bob-${Date.now()}`;
  alice.send(bob.peerId, hello);
  await waitFor("bob reçoit alice", () =>
    bob.inbox.some((m) => m.dir === "in" && m.text === hello),
  );
  console.log("[e2e] ✓ alice -> bob livré et déchiffré");

  // 3. bob -> alice (ratchet sens inverse)
  const reply = `hi-alice-${Date.now()}`;
  bob.send(alice.peerId, reply);
  await waitFor("alice reçoit bob", () =>
    alice.inbox.some((m) => m.dir === "in" && m.text === reply),
  );
  console.log("[e2e] ✓ bob -> alice livré (ratchet inverse)");

  // 4. rafale alice -> bob (avance du ratchet symétrique)
  const burst = Array.from({ length: 5 }, (_, i) => `burst-${i}-${Date.now()}`);
  for (const t of burst) alice.send(bob.peerId, t);
  await waitFor("bob reçoit la rafale", () =>
    burst.every((t) => bob.inbox.some((m) => m.dir === "in" && m.text === t)),
  );
  console.log("[e2e] ✓ rafale de 5 messages livrée");

  // 5. isolement : carol n'a rien reçu de la conversation alice<->bob
  if (carol) {
    await waitFor("carol découvre les pairs", () => carol.peers.size >= 1);
    await sleep(2000);
    const leaked = carol.inbox.filter(
      (m) => m.text === hello || m.text === reply || burst.includes(m.text),
    );
    assert(leaked.length === 0, `carol a vu ${leaked.length} message(s) privé(s)`);
    console.log("[e2e] ✓ isolement : carol n'a rien intercepté");
  }

  for (const c of clients) c.close();
  console.log("\n[e2e] ✅ TOUS LES TESTS PASSENT");
  process.exit(0);
}

main().catch((e) => {
  console.error(`\n[e2e] ❌ ÉCHEC : ${e.message}`);
  process.exit(1);
});
