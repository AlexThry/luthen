// Orchestration des sessions chiffrées par pair.
//
// Au premier message vers un pair : récupère son bundle, exécute X3DH, et
// initialise un Double Ratchet (initiateur). Le premier message sortant porte
// le type "x3dh-init" avec les paramètres nécessaires au destinataire pour
// recalculer le même secret. Ensuite, simple ratchet.
//
// Ce module ne dépend PAS de libp2p : il reçoit un "fetchBundle" en callback,
// ce qui le rend testable hors réseau.

import { DoubleRatchet, type RatchetHeader } from "../crypto/doubleRatchet.js";
import type { Identity, PreKeyBundle } from "../crypto/identity.js";
import { x3dhInitiate, x3dhRespond, type X3dhInit } from "../crypto/x3dh.js";

export type WireMessage =
  | { type: "x3dh-init"; x3dh: X3dhInit; header: RatchetHeader; ciphertext: string }
  | { type: "ratchet"; header: RatchetHeader; ciphertext: string };

export type BundleFetcher = (peerId: string) => Promise<PreKeyBundle>;

interface Session {
  dr: DoubleRatchet;
  pendingInit?: X3dhInit; // joint au tout premier message sortant
}

export class SessionManager {
  private sessions = new Map<string, Session>();
  private readonly enc = new TextEncoder();
  private readonly dec = new TextDecoder();

  constructor(
    private readonly me: Identity,
    private readonly fetchBundle: BundleFetcher,
  ) {}

  hasSession(peerId: string): boolean {
    return this.sessions.has(peerId);
  }

  /** Chiffre un texte clair pour un pair, en initiant la session si besoin. */
  async encrypt(peerId: string, plaintext: string): Promise<WireMessage> {
    let session = this.sessions.get(peerId);
    if (!session) {
      const bundle = await this.fetchBundle(peerId);
      const { sk, ad, init, theirRatchetPub } = x3dhInitiate(this.me, bundle);
      const dr = DoubleRatchet.initInitiator(sk, theirRatchetPub, ad);
      session = { dr, pendingInit: init };
      this.sessions.set(peerId, session);
    }

    const msg = session.dr.encrypt(this.enc.encode(plaintext));
    if (session.pendingInit) {
      const wire: WireMessage = { type: "x3dh-init", x3dh: session.pendingInit, ...msg };
      session.pendingInit = undefined;
      return wire;
    }
    return { type: "ratchet", ...msg };
  }

  /** Déchiffre un message reçu, en répondant au handshake X3DH si besoin. */
  decrypt(peerId: string, wire: WireMessage): string {
    let session = this.sessions.get(peerId);
    if (!session) {
      if (wire.type !== "x3dh-init") {
        throw new Error("session inconnue et message non-init");
      }
      const { sk, ad, ratchetKey } = x3dhRespond(this.me, wire.x3dh);
      const dr = DoubleRatchet.initResponder(sk, ratchetKey, ad);
      session = { dr };
      this.sessions.set(peerId, session);
    }
    const plaintext = session.dr.decrypt({ header: wire.header, ciphertext: wire.ciphertext });
    return this.dec.decode(plaintext);
  }
}
