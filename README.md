# 🔐 Luthen

Messagerie **P2P chiffrée de bout en bout**, en Node.js/TypeScript.

- **E2EE** : handshake **X3DH** + **Double Ratchet** (type Signal) — forward
  secrecy et post-compromise security.
- **P2P** : transport [libp2p](https://libp2p.io) (TCP + Noise + yamux),
  découverte des pairs par **mDNS** et **DHT Kademlia**.
- **UI web** : une petite interface chat par nœud, dans le navigateur.
- **Environnement de test** : `docker compose` lance plusieurs nœuds qui se
  découvrent et s'échangent des messages chiffrés, avec un test e2e automatisé.

---

## Architecture

```
Navigateur  ──WS (localhost, clair)──►  Nœud Luthen  ──libp2p (E2EE)──►  Nœud Luthen  ◄──WS──  Navigateur
   (UI)                                  (chiffre)                         (déchiffre)            (UI)
```

```
src/
  crypto/
    primitives.ts   Wrappers @noble (X25519, Ed25519, HKDF, HMAC, ChaCha20-Poly1305)
    identity.ts     Identité persistante : Ed25519 (= peerId) + IK/SPK/OPK X25519
    x3dh.ts         Handshake X3DH (dérive le secret initial depuis un bundle)
    doubleRatchet.ts Double Ratchet (root/chain KDF, DH ratchet, clés sautées)
  session/
    sessionManager.ts  peerId -> session ; orchestre X3DH puis ratchet
  p2p/
    node.ts         Nœud libp2p + protocoles /luthen/keyx et /luthen/chat
  server/
    httpServer.ts   Sert l'UI statique + pont WebSocket vers le navigateur
  web/              UI chat (HTML/CSS/JS vanilla)
  index.ts          Entrypoint : câble les 3 couches
docker/Dockerfile
docker-compose.yml  bootstrap + alice + bob + carol + tester
test/
  ratchet.test.ts   Tests unitaires crypto (X3DH + Double Ratchet)
  e2e.ts            Test end-to-end multi-nœuds (via WebSocket)
```

### Comment le chiffrement fonctionne

1. Chaque nœud a une **identité Ed25519** persistante. Son **peerId libp2p en
   dérive** : contacter un peerId authentifie donc l'identité (pas de PKI à part).
2. Chaque nœud publie un **bundle X3DH** (clé d'identité X25519 `IK`, une
   `signed prekey` `SPK`, une `one-time prekey` `OPK`), toutes signées par
   l'Ed25519. Le bundle est servi à la demande via le protocole `/luthen/keyx`.
3. Pour écrire à un pair, l'initiateur récupère son bundle, **vérifie les
   signatures**, exécute **X3DH** (4 Diffie-Hellman) → secret partagé `SK`.
4. `SK` amorce le **Double Ratchet**. Chaque message a sa propre clé (jetée
   après usage = forward secrecy) ; un nouveau DH est injecté à chaque
   changement de sens (= post-compromise security).
5. Chaque message est chiffré en **ChaCha20-Poly1305**, l'en-tête de ratchet et
   les identités servant de données associées (authentifiées). Rien
   d'exploitable n'est en clair sur le réseau.

> Les primitives viennent uniquement de `@noble/*` (audités). Le code « maison »
> se limite à l'assemblage X3DH / Double Ratchet selon la spec Signal.

---

## Démarrage rapide (Docker)

```bash
# 1. Lancer 4 nœuds (bootstrap + alice + bob + carol)
docker compose up -d --build

# 2. Ouvrir les UIs dans le navigateur
#    Alice : http://localhost:8081
#    Bob   : http://localhost:8082
#    Carol : http://localhost:8083
#    -> cliquer un pair dans la barre latérale, écrire un message.

# 3. Test end-to-end automatisé
docker compose --profile test run --rm tester

# 4. Arrêter
docker compose down
```

Le test e2e vérifie : découverte mutuelle, livraison + déchiffrement
alice→bob, réponse bob→alice (ratchet inverse), rafale de messages, et
**isolement** (carol n'intercepte pas la conversation).

---

## Lancement en un clic (sans Docker)

- **macOS** : double-clic sur **`luthen.command`** (s'ouvre dans Terminal).
- **Windows** : double-clic sur **`luthen.bat`**.
- **Linux** : `bash luthen.command`.

Le launcher installe les dépendances + compile au 1er lancement (long), puis
lance le nœud et ouvre le navigateur. Il demande un nom + un port (défauts
`moi` / `8080`). Pour un 2ᵉ nœud sur la même machine :

```bash
LUTHEN_WEB=8082 LUTHEN_NAME=bob ./luthen.command      # macOS/Linux
```
```bat
set LUTHEN_WEB=8082 && set LUTHEN_NAME=bob && luthen.bat   :: Windows
```

Chaque nœud a son identité (`KEYS_DIR=.keys/<nom>`) ; le port p2p = port web + 10.
> macOS Gatekeeper bloque ? Clic droit → Ouvrir, ou
> `xattr -d com.apple.quarantine luthen.command`.

## Développement local (sans Docker)

```bash
npm install
npm run build

# Tests unitaires crypto
npm test

# Lancer deux nœuds (terminaux séparés)
WEB_PORT=8081 P2P_PORT=4001 NODE_NAME=alice KEYS_DIR=.keys/alice npm start
WEB_PORT=8082 P2P_PORT=4002 NODE_NAME=bob   KEYS_DIR=.keys/bob   npm start

# Test e2e contre des nœuds déjà lancés
LUTHEN_TARGETS="ws://localhost:8081,ws://localhost:8082" npm run test:e2e
```

Découverte locale via mDNS (même réseau/LAN).

### Variables d'environnement

| Variable        | Défaut        | Rôle                                              |
| --------------- | ------------- | ------------------------------------------------- |
| `NODE_NAME`     | aléatoire     | Nom affiché aux pairs                             |
| `WEB_PORT`      | `3000`        | Port HTTP/WebSocket de l'UI                       |
| `P2P_PORT`      | `4001`        | Port TCP libp2p                                   |
| `BOOTSTRAP`     | —             | Multiaddr(s) de bootstrap DHT (csv)               |
| `KEYS_DIR`      | `./.keys`     | Persistance de l'identité                         |
| `DHT_SERVER`    | `false`       | Mode serveur DHT (cf. note sécurité)              |
| `IDENTITY_SEED` | —             | Graine Ed25519 (64 hex) → peerId déterministe     |

Dériver le peerId d'une graine : `npm run derive-id [seedHex]`.

---

## Modèle de menace et notes de sécurité

- **Frontière de confiance.** L'E2EE protège le lien **nœud ↔ nœud**. Le lien
  **navigateur ↔ nœud** est en clair sur `localhost` : chaque utilisateur fait
  tourner *son* nœud, son poste est hors périmètre. (Une vraie distribution
  embarquerait le nœud dans l'app cliente.)
- **Authentification d'identité.** Le peerId = clé Ed25519 ; les clés du bundle
  sont signées par cette clé. Un MITM ne peut pas substituer un bundle sans
  casser la signature. Reste la **vérification initiale du peerId** (TOFU) — à
  confirmer hors-bande pour une garantie forte.
- **DHT — avis GHSA-32mq-hpph-xfvr.** `@libp2p/kad-dht < 16.2.6` accepte des
  records `PUT_VALUE` non validés (saturation disque possible sur les *serveurs*
  DHT). Le correctif (kad-dht ≥ 16.2.6) appartient à la génération libp2p v3 et
  imposerait une migration complète. Mitigation ici : les nœuds de chat tournent
  en **mode client DHT** (ils ne servent pas de records → pas la cible de
  l'avis) ; seul le nœud `bootstrap`, sur un réseau Docker **interne et isolé**,
  est serveur. Pour une exposition publique : migrer vers libp2p v3.
- **Démo / éducatif.** Pas d'audit formel. Ne pas utiliser tel quel pour des
  communications réellement sensibles.

---

## Tests

| Commande                            | Couvre                                            |
| ----------------------------------- | ------------------------------------------------- |
| `npm test`                          | X3DH + Double Ratchet (ordre, hors-ordre, falsification, isolement des identités) |
| `npm run test:e2e`                  | Échange réel entre nœuds via libp2p + WebSocket   |
| `docker compose --profile test run --rm tester` | e2e dans l'environnement multi-conteneurs |
# luthen
