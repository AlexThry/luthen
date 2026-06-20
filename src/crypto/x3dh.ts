// Handshake X3DH (Extended Triple Diffie-Hellman).
//
// Établit un secret partagé initial (SK) entre un initiateur (Alice) et un
// destinataire (Bob), à partir du bundle public de Bob. SK amorce ensuite le
// Double Ratchet. La clé SPK de Bob sert aussi de première clé de ratchet (DHr
// côté Alice, DHs côté Bob), comme dans la spec Signal.

import { Identity, fromHex, type PreKeyBundle } from "./identity.js";
import {
  concat,
  dh,
  edVerify,
  generateX25519,
  hkdfSha256,
  x25519PublicKey,
} from "./primitives.js";

// Préfixe 0xFF*32 recommandé par X3DH (domaine de séparation pour Curve25519).
const X3DH_PREFIX = new Uint8Array(32).fill(0xff);
const X3DH_INFO = "luthen-x3dh";

/** Paramètres que l'initiateur joint à son premier message (type x3dh-init). */
export interface X3dhInit {
  /** IK publique X25519 de l'initiateur. hex */
  ikPub: string;
  /** EK éphémère publique de l'initiateur. hex */
  ekPub: string;
  /** Id de la SPK de Bob utilisée. */
  spkId: number;
  /** Id de l'OPK de Bob utilisée (si présente). */
  opkId?: number;
}

export interface InitiatorResult {
  sk: Uint8Array;
  ad: Uint8Array;
  init: X3dhInit;
  /** SPK publique de Bob = première clé DHr d'Alice. */
  theirRatchetPub: Uint8Array;
}

export interface ResponderResult {
  sk: Uint8Array;
  ad: Uint8Array;
  /** Paire SPK de Bob = première clé DHs de Bob. */
  ratchetKey: { priv: Uint8Array; pub: Uint8Array };
}

/** Vérifie les signatures Ed25519 du bundle (lie IK/SPK au peerId edPub). */
export function verifyBundle(b: PreKeyBundle): boolean {
  const edPub = fromHex(b.edPub);
  const ikOk = edVerify(fromHex(b.ikSig), fromHex(b.ikPub), edPub);
  const spkOk = edVerify(fromHex(b.spk.sig), fromHex(b.spk.pub), edPub);
  return ikOk && spkOk;
}

function deriveSk(...dhs: Uint8Array[]): Uint8Array {
  const ikm = concat(X3DH_PREFIX, ...dhs);
  return hkdfSha256(ikm, new Uint8Array(32), X3DH_INFO, 32);
}

/** Côté initiateur : à partir du bundle vérifié de Bob, produit SK + init. */
export function x3dhInitiate(me: Identity, bundle: PreKeyBundle): InitiatorResult {
  if (!verifyBundle(bundle)) {
    throw new Error("bundle X3DH : signature invalide");
  }
  const ikB = fromHex(bundle.ikPub);
  const spkB = fromHex(bundle.spk.pub);
  const opkB = bundle.opk ? fromHex(bundle.opk.pub) : undefined;
  const ek = generateX25519();

  const dh1 = dh(me.ik.priv, spkB);
  const dh2 = dh(ek.priv, ikB);
  const dh3 = dh(ek.priv, spkB);
  const dhs = [dh1, dh2, dh3];
  if (opkB) dhs.push(dh(ek.priv, opkB));

  const sk = deriveSk(...dhs);
  const ad = concat(me.ik.pub, ikB); // AD = IK_initiateur || IK_destinataire

  return {
    sk,
    ad,
    init: {
      ikPub: Buffer.from(me.ik.pub).toString("hex"),
      ekPub: Buffer.from(ek.pub).toString("hex"),
      spkId: bundle.spk.id,
      opkId: bundle.opk?.id,
    },
    theirRatchetPub: spkB,
  };
}

/** Côté destinataire : à partir de l'init reçu, recalcule le même SK. */
export function x3dhRespond(me: Identity, init: X3dhInit): ResponderResult {
  const spkPriv = me.getSpkPrivate(init.spkId);
  if (!spkPriv) throw new Error(`SPK inconnue id=${init.spkId}`);
  const ikA = fromHex(init.ikPub);
  const ekA = fromHex(init.ekPub);
  const opkPriv = init.opkId !== undefined ? me.consumeOpk(init.opkId) : undefined;

  const dh1 = dh(spkPriv, ikA);
  const dh2 = dh(me.ik.priv, ekA);
  const dh3 = dh(spkPriv, ekA);
  const dhs = [dh1, dh2, dh3];
  if (opkPriv) dhs.push(dh(opkPriv, ekA));

  const sk = deriveSk(...dhs);
  const ad = concat(ikA, me.ik.pub); // même ordre que l'initiateur

  return {
    sk,
    ad,
    ratchetKey: { priv: spkPriv, pub: x25519PublicKey(spkPriv) },
  };
}
