// Point d'entrée : charge l'identité, démarre libp2p, lance l'UI web, et
// connecte les trois couches (réseau <-> sessions chiffrées <-> navigateur).

import { loadConfig } from "./config.js";
import { Identity } from "./crypto/identity.js";
import { SessionManager } from "./session/sessionManager.js";
import { LuthenNode } from "./p2p/node.js";
import { WebServer } from "./server/httpServer.js";

const cfg = loadConfig();
const identity = Identity.loadOrCreate(cfg.nodeName, cfg.keysDir, cfg.identitySeedHex);

const web = new WebServer();
const node = new LuthenNode(identity, cfg, () => identity.buildBundle());
const sessions = new SessionManager(identity, (peerId) => node.fetchBundle(peerId));

const peerNames = new Map<string, string>();

function pushPeers(): void {
  const peers = node
    .connectedPeers()
    .map((p) => ({ peerId: p, name: peerNames.get(p) }));
  web.broadcast({ type: "peers", peers });
}

async function learnName(peer: string): Promise<void> {
  if (peerNames.has(peer)) return;
  try {
    const bundle = await node.fetchBundle(peer);
    peerNames.set(peer, bundle.name);
    pushPeers();
  } catch {
    /* le pair ne répond pas à keyx (ex. transitoire) — ignoré */
  }
}

await node.start({
  onWire: (from, wire) => {
    try {
      const text = sessions.decrypt(from, wire);
      web.broadcast({ type: "message", peer: from, dir: "in", text, ts: Date.now() });
    } catch (e) {
      web.broadcast({
        type: "error",
        message: `déchiffrement échoué (${from}) : ${(e as Error).message}`,
      });
    }
  },
  onPeerUp: (peer) => {
    pushPeers();
    void learnName(peer);
  },
  onPeerDown: (peer) => {
    pushPeers();
  },
});

web.onCommand(async (cmd) => {
  if (cmd.type === "send") {
    try {
      const wire = await sessions.encrypt(cmd.to, cmd.text);
      await node.sendWire(cmd.to, wire);
      web.broadcast({ type: "message", peer: cmd.to, dir: "out", text: cmd.text, ts: Date.now() });
    } catch (e) {
      web.broadcast({ type: "error", message: `envoi échoué : ${(e as Error).message}` });
    }
  }
});

await web.start(cfg.webPort);
web.broadcast({
  type: "self",
  peerId: node.peerId(),
  name: cfg.nodeName,
  multiaddrs: node.multiaddrs(),
});

console.log(`[luthen] ${cfg.nodeName}`);
console.log(`  peerId : ${node.peerId()}`);
console.log(`  web    : http://localhost:${cfg.webPort}`);
for (const m of node.multiaddrs()) console.log(`  listen : ${m}`);

const shutdown = async () => {
  await node.stop();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
