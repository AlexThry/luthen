// Couche réseau libp2p.
//
// Transport TCP, chiffrement de transport Noise (défense en profondeur — le
// vrai E2EE est applicatif via Double Ratchet), multiplexage yamux, découverte
// par mDNS + DHT Kademlia (+ bootstrap optionnel). Deux protocoles applicatifs :
//   /luthen/keyx/1.0.0  -> renvoie le bundle X3DH du nœud
//   /luthen/chat/1.0.0  -> reçoit un message chiffré (WireMessage)

import { createLibp2p, type Libp2p } from "libp2p";
import { tcp } from "@libp2p/tcp";
import { noise } from "@chainsafe/libp2p-noise";
import { yamux } from "@chainsafe/libp2p-yamux";
import { mdns } from "@libp2p/mdns";
import { bootstrap } from "@libp2p/bootstrap";
import { kadDHT } from "@libp2p/kad-dht";
import { identify } from "@libp2p/identify";
import { ping } from "@libp2p/ping";
import { generateKeyPairFromSeed } from "@libp2p/crypto/keys";
import { peerIdFromString } from "@libp2p/peer-id";
import { pipe } from "it-pipe";
import * as lp from "it-length-prefixed";
import { fromString as u8FromString, toString as u8ToString } from "uint8arrays";

import type { Config } from "../config.js";
import type { Identity, PreKeyBundle } from "../crypto/identity.js";
import type { WireMessage } from "../session/sessionManager.js";

export const CHAT_PROTO = "/luthen/chat/1.0.0";
export const KEYX_PROTO = "/luthen/keyx/1.0.0";

export interface NodeEvents {
  onWire: (fromPeer: string, wire: WireMessage) => void;
  onPeerUp: (peer: string) => void;
  onPeerDown: (peer: string) => void;
}

export class LuthenNode {
  private libp2p!: Libp2p;

  constructor(
    private readonly identity: Identity,
    private readonly config: Config,
    private readonly bundleProvider: () => PreKeyBundle,
  ) {}

  async start(events: NodeEvents): Promise<void> {
    const privateKey = await generateKeyPairFromSeed("Ed25519", this.identity.edSeed);

    this.libp2p = await createLibp2p({
      // cast : @libp2p/crypto@5.1 expose les types @libp2p/interface@3 alors que
      // libp2p@2.10 attend @libp2p/interface@2 (même runtime, types dupliqués).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      privateKey: privateKey as any,
      addresses: { listen: [`/ip4/0.0.0.0/tcp/${this.config.p2pPort}`] },
      transports: [tcp()],
      connectionEncrypters: [noise()],
      streamMuxers: [yamux()],
      peerDiscovery: [
        mdns(),
        ...(this.config.bootstrap.length ? [bootstrap({ list: this.config.bootstrap })] : []),
      ],
      services: {
        identify: identify(),
        ping: ping(),
        // clientMode par défaut (cf. config.dhtServerMode) : ne pas servir la
        // DHT évite l'exposition à GHSA-32mq-hpph-xfvr. Seul le bootstrap sert.
        dht: kadDHT({ clientMode: !this.config.dhtServerMode }),
      },
    });

    // Handler keyx : sert le bundle X3DH courant.
    await this.libp2p.handle(KEYX_PROTO, ({ stream }) => {
      const bundle = this.bundleProvider();
      void pipe([u8FromString(JSON.stringify(bundle))], (s) => lp.encode(s), stream.sink).catch(
        () => stream.abort(new Error("keyx send failed")),
      );
    });

    // Handler chat : lit les messages chiffrés et les remonte.
    await this.libp2p.handle(CHAT_PROTO, ({ stream, connection }) => {
      const from = connection.remotePeer.toString();
      void pipe(stream.source, (s) => lp.decode(s), async (source) => {
        for await (const chunk of source) {
          try {
            const wire = JSON.parse(u8ToString(chunk.subarray())) as WireMessage;
            events.onWire(from, wire);
          } catch {
            /* message malformé ignoré */
          }
        }
      }).catch(() => {});
    });

    // libp2p v2 ne compose pas automatiquement avec les pairs découverts :
    // on les rappelle explicitement (dial idempotent si déjà connecté).
    this.libp2p.addEventListener("peer:discovery", (evt) => {
      const peer = evt.detail.id;
      if (peer.equals(this.libp2p.peerId)) return;
      this.libp2p.dial(peer).catch(() => {});
    });

    this.libp2p.addEventListener("peer:connect", (evt) => {
      events.onPeerUp(evt.detail.toString());
    });
    this.libp2p.addEventListener("peer:disconnect", (evt) => {
      events.onPeerDown(evt.detail.toString());
    });

    await this.libp2p.start();
  }

  peerId(): string {
    return this.libp2p.peerId.toString();
  }

  multiaddrs(): string[] {
    return this.libp2p.getMultiaddrs().map((m) => m.toString());
  }

  connectedPeers(): string[] {
    return this.libp2p.getPeers().map((p) => p.toString());
  }

  /** Récupère le bundle X3DH d'un pair via le protocole keyx. */
  async fetchBundle(peerId: string): Promise<PreKeyBundle> {
    const stream = await this.libp2p.dialProtocol(peerIdFromString(peerId), KEYX_PROTO);
    let bundle: PreKeyBundle | undefined;
    await pipe(stream.source, (s) => lp.decode(s), async (source) => {
      for await (const chunk of source) {
        bundle = JSON.parse(u8ToString(chunk.subarray())) as PreKeyBundle;
        break;
      }
    });
    if (!bundle) throw new Error(`bundle introuvable pour ${peerId}`);
    return bundle;
  }

  /** Envoie un message chiffré à un pair via le protocole chat. */
  async sendWire(peerId: string, wire: WireMessage): Promise<void> {
    const stream = await this.libp2p.dialProtocol(peerIdFromString(peerId), CHAT_PROTO);
    await pipe([u8FromString(JSON.stringify(wire))], (s) => lp.encode(s), stream.sink);
  }

  async stop(): Promise<void> {
    await this.libp2p.stop();
  }
}
