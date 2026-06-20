// Dérive le peerId libp2p déterministe d'une graine Ed25519 (hex 64 car.).
// Sert à fixer le peerId du nœud bootstrap pour construire son multiaddr.
//
//   npm run derive-id [seedHex]
//
// Défaut : graine 0x01 * 32 (la même que docker-compose).

import { generateKeyPairFromSeed } from "@libp2p/crypto/keys";
import { peerIdFromPrivateKey } from "@libp2p/peer-id";

const seedHex = (process.argv[2] ?? "01".repeat(32)).trim();
if (!/^[0-9a-fA-F]{64}$/.test(seedHex)) {
  console.error("graine invalide : 64 caractères hexadécimaux attendus");
  process.exit(1);
}

const seed = new Uint8Array(Buffer.from(seedHex, "hex"));
const key = await generateKeyPairFromSeed("Ed25519", seed);
// cast : skew de types @libp2p/interface@2 vs @3 entre crypto et peer-id.
const peerId = peerIdFromPrivateKey(key as unknown as Parameters<typeof peerIdFromPrivateKey>[0]);

console.log(peerId.toString());
