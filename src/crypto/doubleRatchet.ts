// Double Ratchet (d'après la spec Signal).
//
// Garantit :
//  - Forward secrecy : compromettre une clé de message ne révèle pas les
//    messages passés (chaque clé de message est jetée après usage).
//  - Post-compromise security : le "DH ratchet" réintroduit du secret frais à
//    chaque aller-retour, donc l'état finit par se réparer après une fuite.
//
// Deux cliquets imbriqués :
//  - DH ratchet  : nouvelle paire X25519 à chaque changement de sens.
//  - Symmetric ratchet : chaîne d'envoi (CKs) et de réception (CKr) avancées
//    par KDF à chaque message.

import {
  aeadDecrypt,
  aeadEncrypt,
  concat,
  dh,
  generateX25519,
  hkdfSha256,
  hmacSha256,
  uint32be,
  type KeyPair,
} from "./primitives.js";
import { fromHex, toHex } from "./identity.js";

const MAX_SKIP = 1000; // nb max de clés de messages sautées (anti-DoS)

export interface RatchetHeader {
  /** Clé publique X25519 de ratchet de l'émetteur. hex */
  dh: string;
  /** Longueur de la chaîne d'envoi précédente. */
  pn: number;
  /** Numéro du message dans la chaîne courante. */
  n: number;
}

export interface RatchetMessage {
  header: RatchetHeader;
  /** Texte chiffré (AEAD). hex */
  ciphertext: string;
}

function kdfRk(rk: Uint8Array, dhOut: Uint8Array): [Uint8Array, Uint8Array] {
  const out = hkdfSha256(dhOut, rk, "luthen-rk", 64);
  return [out.slice(0, 32), out.slice(32, 64)];
}

function kdfCk(ck: Uint8Array): [Uint8Array, Uint8Array] {
  const mk = hmacSha256(ck, Uint8Array.of(0x01));
  const nextCk = hmacSha256(ck, Uint8Array.of(0x02));
  return [nextCk, mk];
}

function msgKeys(mk: Uint8Array): { key: Uint8Array; nonce: Uint8Array } {
  const out = hkdfSha256(mk, new Uint8Array(32), "luthen-msg", 44);
  return { key: out.slice(0, 32), nonce: out.slice(32, 44) };
}

function headerBytes(h: RatchetHeader): Uint8Array {
  return concat(fromHex(h.dh), uint32be(h.pn), uint32be(h.n));
}

export class DoubleRatchet {
  private DHs!: KeyPair;
  private DHr?: Uint8Array;
  private RK!: Uint8Array;
  private CKs?: Uint8Array;
  private CKr?: Uint8Array;
  private Ns = 0;
  private Nr = 0;
  private PN = 0;
  private skipped = new Map<string, Uint8Array>();
  /** Données associées de session (IK_init || IK_resp), authentifiées par l'AEAD. */
  private readonly ad: Uint8Array;

  private constructor(ad: Uint8Array) {
    this.ad = ad;
  }

  /** Côté initiateur (Alice) : connaît la clé de ratchet initiale de Bob (sa SPK). */
  static initInitiator(sk: Uint8Array, theirRatchetPub: Uint8Array, ad: Uint8Array): DoubleRatchet {
    const dr = new DoubleRatchet(ad);
    dr.DHs = generateX25519();
    dr.DHr = theirRatchetPub;
    const [rk, cks] = kdfRk(sk, dh(dr.DHs.priv, dr.DHr));
    dr.RK = rk;
    dr.CKs = cks;
    return dr;
  }

  /** Côté destinataire (Bob) : sa paire de ratchet initiale est sa SPK. */
  static initResponder(sk: Uint8Array, ratchetKey: KeyPair, ad: Uint8Array): DoubleRatchet {
    const dr = new DoubleRatchet(ad);
    dr.DHs = ratchetKey;
    dr.RK = sk;
    // DHr, CKs, CKr indéfinis jusqu'à la réception du premier message.
    return dr;
  }

  encrypt(plaintext: Uint8Array): RatchetMessage {
    if (!this.CKs) {
      throw new Error("chaîne d'envoi non initialisée (attendre le 1er message du pair)");
    }
    const [cks, mk] = kdfCk(this.CKs);
    this.CKs = cks;
    const header: RatchetHeader = { dh: toHex(this.DHs.pub), pn: this.PN, n: this.Ns };
    this.Ns += 1;
    const { key, nonce } = msgKeys(mk);
    const ct = aeadEncrypt(key, nonce, plaintext, concat(this.ad, headerBytes(header)));
    return { header, ciphertext: toHex(ct) };
  }

  decrypt(msg: RatchetMessage): Uint8Array {
    const fromSkipped = this.trySkipped(msg);
    if (fromSkipped) return fromSkipped;

    const theirDh = fromHex(msg.header.dh);
    if (!this.DHr || !equalBytes(theirDh, this.DHr)) {
      this.skipMessageKeys(msg.header.pn);
      this.dhRatchet(theirDh);
    }
    this.skipMessageKeys(msg.header.n);

    const [ckr, mk] = kdfCk(this.CKr!);
    this.CKr = ckr;
    this.Nr += 1;
    return this.openWith(mk, msg);
  }

  private openWith(mk: Uint8Array, msg: RatchetMessage): Uint8Array {
    const { key, nonce } = msgKeys(mk);
    return aeadDecrypt(key, nonce, fromHex(msg.ciphertext), concat(this.ad, headerBytes(msg.header)));
  }

  private trySkipped(msg: RatchetMessage): Uint8Array | undefined {
    const id = `${msg.header.dh}:${msg.header.n}`;
    const mk = this.skipped.get(id);
    if (!mk) return undefined;
    this.skipped.delete(id);
    return this.openWith(mk, msg);
  }

  private skipMessageKeys(until: number): void {
    if (!this.CKr) return;
    if (this.Nr + MAX_SKIP < until) {
      throw new Error("trop de messages sautés");
    }
    while (this.Nr < until) {
      const [ckr, mk] = kdfCk(this.CKr);
      this.CKr = ckr;
      this.skipped.set(`${toHex(this.DHr!)}:${this.Nr}`, mk);
      this.Nr += 1;
    }
  }

  private dhRatchet(theirDh: Uint8Array): void {
    this.PN = this.Ns;
    this.Ns = 0;
    this.Nr = 0;
    this.DHr = theirDh;
    {
      const [rk, ckr] = kdfRk(this.RK, dh(this.DHs.priv, this.DHr));
      this.RK = rk;
      this.CKr = ckr;
    }
    this.DHs = generateX25519();
    {
      const [rk, cks] = kdfRk(this.RK, dh(this.DHs.priv, this.DHr));
      this.RK = rk;
      this.CKs = cks;
    }
  }
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
