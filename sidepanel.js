// --- per-session open/closed state for cards ---
let OPEN_CARD_IDS = new Set(JSON.parse(sessionStorage.getItem("open_card_ids") || "[]"));

function saveOpenState() {
  sessionStorage.setItem("open_card_ids", JSON.stringify([...OPEN_CARD_IDS]));
}
function isCardOpen(id) { return OPEN_CARD_IDS.has(id); }
function setCardOpen(id, open) {
  if (open) OPEN_CARD_IDS.add(id); else OPEN_CARD_IDS.delete(id);
  saveOpenState();
}

// --- keyword search state ---
let kwQuery = "";
let kwTokens = [];

function debounce(fn, ms) {
  let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

// Parse "quoted phrases" and words; AND across tokens
function parseQuery(q) {
  const out = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m;
  while ((m = re.exec(q))) out.push((m[1] || m[2]).toLowerCase());
  return out;
}

// Normalize text for robust searching (case/diacritics insensitive)
function norm(s) {
  return (s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, ""); // strip diacritics
}

// Check if a card matches all tokens (front/back/source + page title/summary)
function cardMatches(card, page, tokens) {
  if (!tokens.length) return true;
  const hay = norm([
    card.front, card.back, card.sourceTitle, card.sourceUrl,
    page?.title, page?.summary
  ].filter(Boolean).join(" "));
  return tokens.every(t => hay.includes(norm(t)));
}

// ---------- data fetch -----------------------------------------------------
async function fetchCards(){ const { cards = [] } = await chrome.storage.local.get("cards"); return cards; }
async function fetchPages(){ const { pages = [] } = await chrome.storage.local.get("pages"); return pages; }
async function fetchGraph(){ const { concepts = [], edges = [] } = await chrome.storage.local.get(["concepts","edges"]); return { concepts, edges }; }

function watchStorage(){
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.cards || changes.pages) refreshLibrary();
    if (changes.concepts || changes.edges) refreshGraph();
  });
}

// ---------- tabs -----------------------------------------------------------
const tabLib = document.getElementById("tab-library");
const tabGraph = document.getElementById("tab-graph");
const libraryEl = document.getElementById("library");
const graphEl = document.getElementById("graphview");

tabLib.addEventListener("click", () => { tabLib.classList.add("active"); tabGraph.classList.remove("active"); libraryEl.classList.remove("hidden"); graphEl.classList.add("hidden"); });
tabGraph.addEventListener("click", () => { tabGraph.classList.add("active"); tabLib.classList.remove("active"); libraryEl.classList.add("hidden"); graphEl.classList.remove("hidden"); refreshGraph(); });

// ---------- utils from earlier -------------------------------------------
function normalizeUrl(u){ try{ const x = new URL(u); return `${x.origin}${x.pathname}`; } catch { return u; } }
async function findExistingTabByUrl(url){
  const all = await chrome.tabs.query({});
  let t = all.find(tab => tab.url === url);
  if (t) return t;
  const target = normalizeUrl(url);
  t = all.find(tab => tab.url && normalizeUrl(tab.url) === target);
  return t || null;
}
function tabsSendMessage(tabId, msg){
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, msg, (res) => {
      const err = chrome.runtime.lastError; if (err) return reject(err); resolve(res);
    });
  });
}
async function sendHighlightWithFallback(tabId, anchor){
  try { const res = await tabsSendMessage(tabId, { type: "HIGHLIGHT_ANCHOR", anchor }); return !!res?.ok; }
  catch (e){ await chrome.scripting.executeScript({ target: { tabId }, files: ["content_script.js"] });
    const res2 = await tabsSendMessage(tabId, { type: "HIGHLIGHT_ANCHOR", anchor }); return !!res2?.ok; }
}
async function openAndHighlight(card){
  if (!card.sourceUrl) return;
  const existing = await findExistingTabByUrl(card.sourceUrl);
  if (existing){
    try { await chrome.windows.update(existing.windowId, { focused: true }); } catch {}
    await chrome.tabs.update(existing.id, { active: true });
    if (card.anchor){ const ok = await sendHighlightWithFallback(existing.id, card.anchor);
      console.log("[Agentic Cards] highlight (existing) →", ok); }
    return;
  }
  const tab = await chrome.tabs.create({ url: card.sourceUrl, active: true });
  const listener = async (tabId, info) => {
    if (tabId === tab.id && info.status === "complete") {
      chrome.tabs.onUpdated.removeListener(listener);
      if (card.anchor){ const ok = await sendHighlightWithFallback(tab.id, card.anchor);
        console.log("[Agentic Cards] highlight (new) →", ok); }
    }
  };
  chrome.tabs.onUpdated.addListener(listener);
}

// ---------- render: Library (page-grouped) ---------------------------------
function renderLibrary(cards, pages) {
  // Map pages by id for fast lookup
  const pageById = new Map(pages.map(p => [p.id, p]));

  // Filter cards by keywords
  const filtered = kwTokens.length
    ? cards.filter(c => cardMatches(c, pageById.get(c.pageId), kwTokens))
    : cards;

  // Group by page *after* filtering
  const byPageId = new Map();
  for (const c of filtered) {
    if (!byPageId.has(c.pageId)) byPageId.set(c.pageId, []);
    byPageId.get(c.pageId).push(c);
  }

  // Sort pages (only those that have matches if searching)
  const visiblePages = kwTokens.length
    ? pages.filter(p => byPageId.has(p.id))
    : pages;
  const sortedPages = [...visiblePages].sort((a,b) => (b.updatedAt||0) - (a.updatedAt||0));

  for (const c of cards){ if (!byPageId.has(c.pageId)) byPageId.set(c.pageId, []); byPageId.get(c.pageId).push(c); }

  libraryEl.innerHTML = "";
  const pageTpl = document.getElementById("page-tpl");
  const cardTpl = document.getElementById("card-tpl");

  for (const p of sortedPages){
    const node = pageTpl.content.firstElementChild.cloneNode(true);
    const titleA = node.querySelector(".ptitle");
    titleA.textContent = p.title || (p.url ? new URL(p.url).hostname : "Untitled page");
    titleA.href = p.url || p.normUrl || "#";
    titleA.addEventListener("click", async (e) => {
      e.preventDefault();
      const existing = await findExistingTabByUrl(p.url || p.normUrl);
      if (existing){
        try { await chrome.windows.update(existing.windowId, { focused: true }); } catch {}
        await chrome.tabs.update(existing.id, { active: true });
      } else {
        chrome.tabs.create({ url: p.url || p.normUrl, active: true });
      }
    });

    const children = byPageId.get(p.id) || [];
    node.querySelector(".count").textContent = `${children.length} card${children.length!==1?"s":""}`;
    node.querySelector(".psum").textContent = p.summary || "(No summary yet)";

    const sec = node;
    const chev = node.querySelector(".chev");
    chev.addEventListener("click", () => sec.classList.toggle("collapsed"));

    const wrap = node.querySelector(".cards");
    for (const c of children){
	  if (c.autoMain) continue; // hide the auto-generated page card
      const ci = cardTpl.content.firstElementChild.cloneNode(true);
      const src = ci.querySelector(".src");
      src.textContent = c.sourceTitle || (c.sourceUrl ? new URL(c.sourceUrl).hostname : "Source");
      src.href = c.sourceUrl || "#";
      src.addEventListener("click", (e) => { e.preventDefault(); openAndHighlight(c); });

      ci.querySelector(".front").textContent = c.front;
      const backEl = ci.querySelector(".back");
      backEl.textContent = c.back || "(no back)";
      ci.querySelector(".flip").addEventListener("click", () => backEl.classList.toggle("hidden"));
      ci.querySelector(".del").addEventListener("click", async () => {
        const { cards = [] } = await chrome.storage.local.get("cards");
        await chrome.storage.local.set({ cards: cards.filter(x => x.id !== c.id) });
      });

      wrap.appendChild(ci);
    }

    libraryEl.appendChild(node);
  }
}

async function refreshLibrary(){
  const [cards, pages] = await Promise.all([fetchCards(), fetchPages()]);
  renderLibrary(cards, pages);
}

async function refreshGraph(){
}

/*
// ---------- render: Graph ---------------------------------------------------
const gCanvas = document.getElementById("gcanvas");
const gCtx = gCanvas.getContext("2d");
const gStats = document.getElementById("gstats");
const gDetail = document.getElementById("gdetail");
const gSearch = document.getElementById("gsearch");

let G = { nodes: [], edges: [] }; // working layout state
let animationId = null;

function buildLayout(concepts, edges){
  const W = gCanvas.width, H = gCanvas.height;
  const nodes = concepts.map((c, i) => ({
    id: c.id, label: c.name, canonical: c.canonical, degree: 0,
    cardIds: c.cardIds || [],
    x: (Math.random()*0.8+0.1)*W, y: (Math.random()*0.8+0.1)*H,
    vx:0, vy:0, mass: 1 + Math.min(6, Math.log((c.cardIds?.length||1)+1))
  }));
  const index = new Map(nodes.map((n,i)=>[n.id,i]));
  const edges2 = edges.map(e => ({ a:index.get(e.a), b:index.get(e.b), w: e.weight || 1 })).filter(e => e.a!=null && e.b!=null);
  for (const e of edges2){ nodes[e.a].degree++; nodes[e.b].degree++; }
  return { nodes, edges: edges2 };
}

function stepLayout(state){
  const W = gCanvas.width, H = gCanvas.height;
  const { nodes, edges } = state;
  const repulsion = 2000; // tune
  const springK = 0.02;
  const springLen = 60;

  // repulsion
  for (let i=0;i<nodes.length;i++){
    for (let j=i+1;j<nodes.length;j++){
      const a = nodes[i], b = nodes[j];
      let dx = a.x - b.x, dy = a.y - b.y;
      let dist2 = dx*dx + dy*dy + 0.01;
      let force = repulsion / dist2;
      let fx = force * dx, fy = force * dy;
      a.vx += fx/a.mass; a.vy += fy/a.mass;
      b.vx -= fx/b.mass; b.vy -= fy/b.mass;
    }
  }
  // springs
  for (const e of edges){
    const a = nodes[e.a], b = nodes[e.b];
    let dx = b.x - a.x, dy = b.y - a.y;
    let d = Math.sqrt(dx*dx + dy*dy) || 0.0001;
    let f = springK * (d - springLen * Math.log(1+e.w));
    let fx = f * dx/d, fy = f * dy/d;
    a.vx += fx/a.mass; a.vy += fy/a.mass;
    b.vx -= fx/b.mass; b.vy -= fy/b.mass;
  }
  // integrate + bounds
  for (const n of nodes){
    n.vx *= 0.85; n.vy *= 0.85;
    n.x = Math.max(10, Math.min(W-10, n.x + n.vx));
    n.y = Math.max(10, Math.min(H-10, n.y + n.vy));
  }
}

function drawGraph(state, highlightCanonical = ""){
  const { nodes, edges } = state;
  const W = gCanvas.width, H = gCanvas.height;
  gCtx.clearRect(0,0,W,H);

  // edges
  gCtx.lineWidth = 1;
  gCtx.strokeStyle = "#cbd5e1";
  for (const e of edges){
    const a = nodes[e.a], b = nodes[e.b];
    gCtx.globalAlpha = Math.min(1, 0.4 + 0.15 * Math.log(1+e.w));
    gCtx.beginPath(); gCtx.moveTo(a.x,a.y); gCtx.lineTo(b.x,b.y); gCtx.stroke();
  }
  gCtx.globalAlpha = 1;

  // nodes
  for (const n of nodes){
    const r = 4 + Math.min(16, Math.log((n.cardIds?.length||1)+1) * 5);
    const isHL = highlightCanonical && n.canonical.includes(highlightCanonical);
    gCtx.beginPath();
    gCtx.fillStyle = isHL ? "#f59e0b" : "#0ea5e9";
    gCtx.arc(n.x, n.y, r, 0, Math.PI*2); gCtx.fill();

    // labels
    gCtx.fillStyle = "#111";
    gCtx.font = "12px system-ui";
    gCtx.fillText(n.label.slice(0,30), n.x + r + 3, n.y + 4);
  }
}

function animate(){
  stepLayout(G);
  drawGraph(G, (gSearch.value || "").toLowerCase().trim());
  animationId = requestAnimationFrame(animate);
}

function hitNode(x,y){
  for (let i=G.nodes.length-1;i>=0;i--){
    const n = G.nodes[i];
    const r = 6 + Math.min(16, Math.log((n.cardIds?.length||1)+1) * 5);
    const dx = x-n.x, dy = y-n.y;
    if (dx*dx + dy*dy <= r*r + 80) return n;
  }
  return null;
}

function renderConceptDetail(node, cards){
  const related = cards.filter(c => node.cardIds?.includes(c.id));
  gDetail.innerHTML = "";
  const h = document.createElement("h3");
  h.textContent = node.label; gDetail.appendChild(h);

  const small = document.createElement("div");
  small.innerHTML = `<small>${related.length} card${related.length!==1?"s":""}</small>`;
  gDetail.appendChild(small);

  const list = document.createElement("div"); list.id = "gd-cards";
  for (const c of related){
    const div = document.createElement("div");
    div.className = "card";
    div.innerHTML = `
      <div class="meta">
        <a class="src" target="_blank">${c.sourceTitle || (c.sourceUrl ? new URL(c.sourceUrl).hostname : "Source")}</a>
      </div>
      <div class="front">${c.front}</div>
      <div class="back">${c.back || ""}</div>
      <div><button class="open">Open & highlight</button></div>
    `;
    div.querySelector(".src").addEventListener("click", (e) => { e.preventDefault(); openAndHighlight(c); });
    div.querySelector(".open").addEventListener("click", () => openAndHighlight(c));
    list.appendChild(div);
  }
  gDetail.appendChild(list);
  const ignoreBtn = document.createElement("button");
  ignoreBtn.textContent = "Ignore this concept";
  ignoreBtn.onclick = async () => {
	await chrome.runtime.sendMessage({ type: "ADD_STOPWORD", word: node.canonical });
	await refreshGraph();
  };
  gDetail.appendChild(ignoreBtn);
  
}

async function refreshGraph(){
  const [{ concepts, edges }, cards] = await Promise.all([fetchGraph(), fetchCards()]);
  document.getElementById("gstats").textContent = `${concepts.length} concepts • ${edges.length} links`;
  G = buildLayout(concepts, edges);
  if (animationId) cancelAnimationFrame(animationId);
  animate();

  // interactions
  gCanvas.onmousemove = (ev) => {
    const rect = gCanvas.getBoundingClientRect();
    const x = (ev.clientX - rect.left) * (gCanvas.width / rect.width);
    const y = (ev.clientY - rect.top) * (gCanvas.height / rect.height);
    const node = hitNode(x,y);
    gCanvas.style.cursor = node ? "pointer" : "default";
  };
  gCanvas.onclick = async (ev) => {
    const rect = gCanvas.getBoundingClientRect();
    const x = (ev.clientX - rect.left) * (gCanvas.width / rect.width);
    const y = (ev.clientY - rect.top) * (gCanvas.height / rect.height);
    const node = hitNode(x,y);
    if (node){ renderConceptDetail(node, cards); }
  };
}

gSearch.addEventListener("input", () => drawGraph(G, (gSearch.value||"").toLowerCase().trim()));
*/

// Auto extract toggle
const autoTgl = document.getElementById("autoExtractToggle");
(async function initPrefs(){
  const { autoExtractEnabled = true } = await chrome.storage.local.get("autoExtractEnabled");
  autoTgl.checked = !!autoExtractEnabled;
})();
autoTgl.addEventListener("change", () => chrome.storage.local.set({ autoExtractEnabled: autoTgl.checked }));

// ---------- boot -----------------------------------------------------------
async function refresh(){
  await Promise.all([refreshLibrary(), refreshGraph()]);
}
document.getElementById("refresh").addEventListener("click", refresh);
watchStorage();
refresh();

document.getElementById("rebuild")?.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "REBUILD_GRAPH" });
  await Promise.all([refreshGraph(), refreshLibrary()]);
});

const kwTA = document.getElementById("kw");
const kwClear = document.getElementById("kwclear");

async function loadSavedQuery() {
  const { ui_kw_query = "" } = await chrome.storage.local.get("ui_kw_query");
  kwTA.value = ui_kw_query;
  kwQuery = ui_kw_query;
  kwTokens = parseQuery(ui_kw_query);
}

function setQuery(q) {
  kwQuery = q;
  kwTokens = parseQuery(q);
  chrome.storage.local.set({ ui_kw_query: q });
  refreshLibrary(); // only re-render Library view
}

kwTA.addEventListener("input", debounce(() => setQuery(kwTA.value), 150));
kwClear.addEventListener("click", () => { kwTA.value = ""; setQuery(""); });
document.getElementById("clearAll").addEventListener("click", async () => {
  const ok = confirm("Clear ALL Agentic Cards data (cards, pages, graph, stopwords, search)? This cannot be undone.");
  if (!ok) return;

  // Clear per-session UI state
  OPEN_CARD_IDS?.clear?.();
  sessionStorage.removeItem("open_card_ids");

  // Ask the worker to wipe storage (with fallbacks)
  try {
    const res = await chrome.runtime.sendMessage({ type: "CLEAR_ALL" });
    if (!res?.ok) console.warn("CLEAR_ALL error:", res?.error);
  } catch {
    // Fallback if worker unreachable
    await chrome.storage.local.clear();
  }

  // Reset local UI bits (keyword box, graph details)
  try { kwTA.value = ""; setQuery(""); } catch {}
  try {
    if (typeof cancelAnimationFrame !== "undefined" && animationId) cancelAnimationFrame(animationId);
    gDetail && (gDetail.innerHTML = "");
  } catch {}

  // Re-render everything
  await Promise.all([refreshLibrary(), refreshGraph?.()]);
});

// Initialize
loadSavedQuery();
