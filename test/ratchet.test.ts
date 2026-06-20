// Tests crypto : X3DH + Double Ratchet via SessionManager (sans réseau).
// Lancement : npm test  (tsx --test)

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Identity } from "../src/crypto/identity.js";
import { SessionManager } from "../src/session/sessionManager.js";

function makeIdentity(name: string): Identity {
  const dir = mkdtempSync(join(tmpdir(), `luthen-${name}-`));
  return Identity.loadOrCreate(name, dir);
}

function pair() {
  const alice = makeIdentity("alice");
  const bob = makeIdentity("bob");
  // Chaque manager récupère le bundle de l'autre via le callback.
  const aliceSM = new SessionManager(alice, async () => bob.buildBundle());
  const bobSM = new SessionManager(bob, async () => alice.buildBundle());
  return { aliceSM, bobSM };
}

test("handshake X3DH + aller-retour ratchet", async () => {
  const { aliceSM, bobSM } = pair();

  const m1 = await aliceSM.encrypt("bob", "salut Bob");
  assert.equal(m1.type, "x3dh-init", "le 1er message doit porter le handshake");
  assert.equal(bobSM.decrypt("alice", m1), "salut Bob");

  const m2 = await bobSM.encrypt("alice", "salut Alice");
  assert.equal(m2.type, "ratchet");
  assert.equal(aliceSM.decrypt("bob", m2), "salut Alice");

  // Plusieurs allers-retours -> DH ratchet à chaque changement de sens.
  for (let i = 0; i < 5; i++) {
    const a = await aliceSM.encrypt("bob", `A${i}`);
    assert.equal(bobSM.decrypt("alice", a), `A${i}`);
    const b = await bobSM.encrypt("alice", `B${i}`);
    assert.equal(aliceSM.decrypt("bob", b), `B${i}`);
  }
});

test("messages hors-ordre (clés sautées)", async () => {
  const { aliceSM, bobSM } = pair();

  const a = await aliceSM.encrypt("bob", "msg-a"); // x3dh-init, n=0
  const b = await aliceSM.encrypt("bob", "msg-b"); // ratchet,   n=1
  const c = await aliceSM.encrypt("bob", "msg-c"); // ratchet,   n=2

  // Livraison désordonnée : init d'abord (obligatoire), puis c, puis b.
  assert.equal(bobSM.decrypt("alice", a), "msg-a");
  assert.equal(bobSM.decrypt("alice", c), "msg-c"); // saute n=1
  assert.equal(bobSM.decrypt("alice", b), "msg-b"); // récupère n=1 sauté
});

test("message falsifié -> rejet", async () => {
  const { aliceSM, bobSM } = pair();
  const m1 = await aliceSM.encrypt("bob", "intègre");
  bobSM.decrypt("alice", m1);

  const m2 = await aliceSM.encrypt("bob", "à corrompre");
  // Inverse un octet du ciphertext.
  const bytes = Buffer.from(m2.ciphertext, "hex");
  bytes[0] ^= 0xff;
  const tampered = { ...m2, ciphertext: bytes.toString("hex") };

  assert.throws(() => bobSM.decrypt("alice", tampered), "AEAD doit rejeter le ciphertext modifié");
});

test("AD lie les identités : mauvais destinataire échoue", async () => {
  // Alice initie vers Bob, mais Carol tente de déchiffrer avec sa propre identité.
  const alice = makeIdentity("alice");
  const bob = makeIdentity("bob");
  const carol = makeIdentity("carol");

  const aliceSM = new SessionManager(alice, async () => bob.buildBundle());
  const carolSM = new SessionManager(carol, async () => alice.buildBundle());

  const m1 = await aliceSM.encrypt("bob", "secret pour Bob");
  // Carol reçoit le message destiné à Bob : le handshake X3DH utilise les clés
  // de Carol -> SK différent -> déchiffrement impossible.
  assert.throws(() => carolSM.decrypt("alice", m1));
});
