// Client léger : WebSocket vers le nœud local. Affiche pairs + conversations.
// Aucune crypto ici — le nœud chiffre/déchiffre. Ce lien est local (localhost).

const ws = new WebSocket(`ws://${location.host}`);

const els = {
  self: document.getElementById("self"),
  status: document.getElementById("status"),
  peers: document.getElementById("peers"),
  messages: document.getElementById("messages"),
  activePeer: document.getElementById("active-peer"),
  input: document.getElementById("input"),
  send: document.getElementById("send"),
  composer: document.getElementById("composer"),
};

let selfPeerId = null;
let activePeer = null;
const peers = new Map(); // peerId -> name
const history = new Map(); // peerId -> [{dir, text, ts}]

function short(pid) {
  return pid.length > 14 ? `${pid.slice(0, 8)}…${pid.slice(-4)}` : pid;
}

function setStatus(online) {
  els.status.textContent = online ? "en ligne" : "hors ligne";
  els.status.className = `status ${online ? "on" : "off"}`;
}

function renderPeers() {
  els.peers.innerHTML = "";
  if (peers.size === 0) {
    els.peers.innerHTML = '<li style="cursor:default;color:var(--muted)">aucun pair…</li>';
    return;
  }
  for (const [pid, name] of peers) {
    const li = document.createElement("li");
    if (pid === activePeer) li.classList.add("active");
    li.innerHTML = `<div class="name">${name ? escapeHtml(name) : "anonyme"}</div><div class="pid">${short(pid)}</div>`;
    li.onclick = () => selectPeer(pid);
    els.peers.appendChild(li);
  }
}

function selectPeer(pid) {
  activePeer = pid;
  els.activePeer.textContent = `${peers.get(pid) || "anonyme"} · ${short(pid)}`;
  els.input.disabled = false;
  els.send.disabled = false;
  renderPeers();
  renderMessages();
  els.input.focus();
}

function renderMessages() {
  els.messages.innerHTML = "";
  const msgs = history.get(activePeer) || [];
  for (const m of msgs) addMessageEl(m);
  els.messages.scrollTop = els.messages.scrollHeight;
}

function addMessageEl(m) {
  const div = document.createElement("div");
  div.className = `msg ${m.dir}`;
  const time = new Date(m.ts).toLocaleTimeString();
  div.innerHTML = `${escapeHtml(m.text)}<span class="ts">${time}</span>`;
  els.messages.appendChild(div);
}

function pushMessage(peer, msg) {
  if (!history.has(peer)) history.set(peer, []);
  history.get(peer).push(msg);
  if (peer === activePeer) {
    addMessageEl(msg);
    els.messages.scrollTop = els.messages.scrollHeight;
  }
}

function sysMessage(text) {
  const div = document.createElement("div");
  div.className = "msg sys";
  div.textContent = text;
  els.messages.appendChild(div);
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

ws.onopen = () => setStatus(true);
ws.onclose = () => setStatus(false);

ws.onmessage = (ev) => {
  const e = JSON.parse(ev.data);
  switch (e.type) {
    case "self":
      selfPeerId = e.peerId;
      els.self.textContent = `${e.name} · ${e.peerId}`;
      break;
    case "peers":
      peers.clear();
      for (const p of e.peers) {
        if (p.peerId !== selfPeerId) peers.set(p.peerId, p.name);
      }
      if (activePeer && !peers.has(activePeer)) {
        // le pair actif s'est déconnecté ; on garde l'historique affiché
      }
      renderPeers();
      break;
    case "message":
      pushMessage(e.peer, { dir: e.dir, text: e.text, ts: e.ts });
      break;
    case "error":
      if (activePeer) sysMessage(`⚠️ ${e.message}`);
      console.warn(e.message);
      break;
  }
};

els.composer.addEventListener("submit", (ev) => {
  ev.preventDefault();
  const text = els.input.value.trim();
  if (!text || !activePeer) return;
  ws.send(JSON.stringify({ type: "send", to: activePeer, text }));
  els.input.value = "";
});

renderPeers();
