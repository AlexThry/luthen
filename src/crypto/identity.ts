// Identité cryptographique persistante d'un nœud.
//
// La clé Ed25519 long-terme EST l'identité du nœud : elle sert à la fois à
// dériver le peerId libp2p (le peerId d'un pair Ed25519 dérive de sa clé
// publique) et à signer les clés du bundle X3DH. Conséquence : le peerId que
// l'on contacte authentifie l'identité — pas de PKI séparée à gérer.
//
// On maintient en plus :
//  - IK : une clé X25519 long-terme (Diffie-Hellman d'identité pour X3DH),
//    signée par la clé Ed25519 pour la lier au peerId.
//  - SPK : une "signed prekey" X25519, signée par Ed25519, tournée périodiquement.
//  - OPK : un pool de "one-time prekeys" X25519, consommées une par handshake.

import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  ed25519PublicKey,
  edSign,
  generateX25519,
  randomBytes,
  x25519PublicKey,
  type KeyPair,
} from "./primitives.js";

const OPK_POOL_SIZE = 20;

function toHex(b: Uint8Array): string {
  return Buffer.from(b).toString("hex");
}
function fromHex(s: string): Uint8Array {
  return new Uint8Array(Buffer.from(s, "hex"));
}

interface StoredIdentity {
  edSeed: string;
  ikPriv: string;
  spkId: number;
  spkPriv: string;
  opks: Array<{ id: number; priv: string }>;
}

/** Bundle public X3DH publié aux pairs qui veulent initier une session. */
export interface PreKeyBundle {
  /** Nom lisible du nœud. */
  name: string;
  /** Clé publique Ed25519 (identité, = peerId). hex */
  edPub: string;
  /** Clé publique X25519 long-terme (IK). hex */
  ikPub: string;
  /** Signature Ed25519 de ikPub. hex */
  ikSig: string;
  /** Signed prekey. */
  spk: { id: number; pub: string; sig: string };
  /** One-time prekey (optionnelle). */
  opk?: { id: number; pub: string };
}

export class Identity {
  readonly edSeed: Uint8Array;
  readonly edPub: Uint8Array;
  readonly ik: KeyPair; // X25519 long-terme
  private spk: { id: number; key: KeyPair };
  private opks: Map<number, KeyPair>;
  private name: string;
  private readonly path: string;

  private constructor(name: string, path: string, stored: StoredIdentity) {
    this.name = name;
    this.path = path;
    this.edSeed = fromHex(stored.edSeed);
    this.edPub = ed25519PublicKey(this.edSeed);
    const ikPriv = fromHex(stored.ikPriv);
    this.ik = { priv: ikPriv, pub: x25519PublicKey(ikPriv) };
    const spkPriv = fromHex(stored.spkPriv);
    this.spk = { id: stored.spkId, key: { priv: spkPriv, pub: x25519PublicKey(spkPriv) } };
    this.opks = new Map();
    for (const o of stored.opks) {
      const priv = fromHex(o.priv);
      this.opks.set(o.id, { priv, pub: x25519PublicKey(priv) });
    }
  }

  /** Charge l'identité depuis keysDir, ou en génère une nouvelle et la persiste. */
  static loadOrCreate(name: string, keysDir: string, seedHex?: string): Identity {
    mkdirSync(keysDir, { recursive: true });
    const path = join(keysDir, "identity.json");

    if (existsSync(path) && !seedHex) {
      const stored = JSON.parse(readFileSync(path, "utf8")) as StoredIdentity;
      return new Identity(name, path, stored);
    }

    const edSeed = seedHex ? fromHex(seedHex) : randomBytes(32);
    const ik = generateX25519();
    const spkKey = generateX25519();
    const opks = Array.from({ length: OPK_POOL_SIZE }, (_, i) => ({
      id: i + 1,
      priv: toHex(generateX25519().priv),
    }));
    const stored: StoredIdentity = {
      edSeed: toHex(edSeed),
      ikPriv: toHex(ik.priv),
      spkId: 1,
      spkPriv: toHex(spkKey.priv),
      opks,
    };
    writeFileSync(path, JSON.stringify(stored, null, 2));
    return new Identity(name, path, stored);
  }

  getName(): string {
    return this.name;
  }

  /** Construit un bundle public, en réservant une OPK fraîche si disponible. */
  buildBundle(): PreKeyBundle {
    const ikSig = edSign(this.edSeed, this.ik.pub);
    const spkSig = edSign(this.edSeed, this.spk.key.pub);

    let opk: { id: number; pub: string } | undefined;
    const next = this.opks.entries().next();
    if (!next.done) {
      const [id, key] = next.value;
      opk = { id, pub: toHex(key.pub) };
    }

    return {
      name: this.name,
      edPub: toHex(this.edPub),
      ikPub: toHex(this.ik.pub),
      ikSig: toHex(ikSig),
      spk: { id: this.spk.id, pub: toHex(this.spk.key.pub), sig: toHex(spkSig) },
      opk,
    };
  }

  /** Récupère la clé privée d'une SPK par id (ici une seule SPK active). */
  getSpkPrivate(id: number): Uint8Array | undefined {
    return this.spk.id === id ? this.spk.key.priv : undefined;
  }

  /** Consomme (et supprime) une OPK par id ; renvoie sa clé privée. */
  consumeOpk(id: number): Uint8Array | undefined {
    const key = this.opks.get(id);
    if (!key) return undefined;
    this.opks.delete(id);
    this.persist();
    return key.priv;
  }

  private persist(): void {
    const stored: StoredIdentity = {
      edSeed: toHex(this.edSeed),
      ikPriv: toHex(this.ik.priv),
      spkId: this.spk.id,
      spkPriv: toHex(this.spk.key.priv),
      opks: [...this.opks.entries()].map(([id, k]) => ({ id, priv: toHex(k.priv) })),
    };
    writeFileSync(this.path, JSON.stringify(stored, null, 2));
  }
}

export { toHex, fromHex };
