// Configuration du nœud, lue depuis l'environnement avec des valeurs par défaut.

export interface Config {
  /** Nom lisible affiché aux autres pairs et dans l'UI. */
  nodeName: string;
  /** Port HTTP/WebSocket pour l'UI web locale. */
  webPort: number;
  /** Port TCP d'écoute libp2p. */
  p2pPort: number;
  /** Multiaddrs de bootstrap pour amorcer la DHT (optionnel). */
  bootstrap: string[];
  /** Répertoire de persistance des clés d'identité. */
  keysDir: string;
  /**
   * Mode serveur DHT. Par défaut false (clientMode) : le nœud n'accepte pas de
   * records DHT, ce qui évite l'exposition à l'avis GHSA-32mq-hpph-xfvr
   * (PUT_VALUE non validés -> saturation disque sur les nœuds serveurs DHT de
   * kad-dht < 16.2.6). Seul le nœud bootstrap interne active le mode serveur.
   */
  dhtServerMode: boolean;
  /**
   * Graine d'identité Ed25519 forcée (64 hex). Utilisée par le nœud bootstrap
   * pour obtenir un peerId déterministe. Sinon, identité aléatoire/persistée.
   */
  identitySeedHex?: string;
}

function int(value: string | undefined, fallback: number): number {
  const n = value ? Number.parseInt(value, 10) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

export function loadConfig(): Config {
  return {
    nodeName: process.env.NODE_NAME ?? `luthen-${Math.random().toString(36).slice(2, 7)}`,
    webPort: int(process.env.WEB_PORT, 3000),
    p2pPort: int(process.env.P2P_PORT, 4001),
    bootstrap: (process.env.BOOTSTRAP ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    keysDir: process.env.KEYS_DIR ?? "./.keys",
    dhtServerMode: process.env.DHT_SERVER === "true",
    identitySeedHex: process.env.IDENTITY_SEED?.trim() || undefined,
  };
}
