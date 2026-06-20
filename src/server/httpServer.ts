// Serveur local : sert l'UI web statique + pont WebSocket vers le nœud.
//
// FRONTIÈRE DE CONFIANCE : ce lien navigateur <-> nœud est en clair sur
// localhost. Chaque utilisateur fait tourner SON propre nœud ; le chiffrement
// E2EE protège le lien nœud <-> nœud. Le poste local est hors périmètre.

import express from "express";
import { createServer, type Server } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = join(__dirname, "..", "web");

/** Commande émise par le navigateur. */
export type UiCommand = { type: "send"; to: string; text: string };

/** Événement poussé vers le navigateur. */
export type UiEvent =
  | { type: "self"; peerId: string; name: string; multiaddrs: string[] }
  | { type: "peers"; peers: Array<{ peerId: string; name?: string }> }
  | { type: "message"; peer: string; dir: "in" | "out"; text: string; ts: number }
  | { type: "error"; message: string };

export class WebServer {
  private clients = new Set<WebSocket>();
  private http?: Server;
  private commandHandler?: (cmd: UiCommand) => void;
  private snapshot: UiEvent[] = [];

  onCommand(handler: (cmd: UiCommand) => void): void {
    this.commandHandler = handler;
  }

  async start(port: number): Promise<void> {
    const app = express();
    app.use(express.static(WEB_DIR));
    this.http = createServer(app);

    const wss = new WebSocketServer({ server: this.http });
    wss.on("connection", (ws) => {
      this.clients.add(ws);
      // Rejoue l'état courant (self + peers) au nouvel arrivant.
      for (const e of this.snapshot) ws.send(JSON.stringify(e));
      ws.on("message", (raw) => {
        try {
          const cmd = JSON.parse(raw.toString()) as UiCommand;
          this.commandHandler?.(cmd);
        } catch {
          /* commande invalide ignorée */
        }
      });
      ws.on("close", () => this.clients.delete(ws));
    });

    await new Promise<void>((resolve) => this.http!.listen(port, resolve));
  }

  /** Diffuse un événement à tous les navigateurs connectés. */
  broadcast(event: UiEvent): void {
    // Conserve self/peers pour les rejouer aux nouveaux clients.
    if (event.type === "self" || event.type === "peers") {
      this.snapshot = this.snapshot.filter((e) => e.type !== event.type);
      this.snapshot.push(event);
    }
    const data = JSON.stringify(event);
    for (const ws of this.clients) {
      if (ws.readyState === ws.OPEN) ws.send(data);
    }
  }
}
