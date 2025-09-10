const UNIGRAM_MIN_DF = 2; // tweak: drop singletons like "one" if they only appear once

// --- Stopwords & helpers ---------------------------------------------------
const STATIC_STOP = new Set(`
a an the and or of in on for to with by as at is are was were be been being
from that this these those into than then over under about via vs not no do does did done
can could should would may might have has had will just up down out off per each any all most
some more less between across within without but however therefore because so though although
i you he she we they it its your our their my mine yours ours theirs oneself himself herself itself themselves
one two three four five six seven eight nine ten hundred thousand million billion
first second third another other others
`.trim().split(/\s+/));

async function getDynamicStop() {
  const { conceptStop = [] } = await chrome.storage.local.get("conceptStop");
  return new Set(conceptStop);
}
async function addToStop(word) {
  const { conceptStop = [] } = await chrome.storage.local.get("conceptStop");
  if (!conceptStop.includes(word)) conceptStop.push(word);
  await chrome.storage.local.set({ conceptStop });
}
async function removeFromStop(word) {
  const { conceptStop = [] } = await chrome.storage.local.get("conceptStop");
  await chrome.storage.local.set({ conceptStop: conceptStop.filter(w => w !== word) });
}

function canonical(str){
  return str.toLowerCase()
    .replace(/[`~!@#$%^&*()_+=\[\]{}|;'",.<>/?\\]+/g, " ")
    .replace(/\s+/g," ").trim()
    .replace(/’/g,"'");
}
function isGoodToken(w, STOP){
  if (!w || w.length < 3) return false;
  if (STOP.has(w)) return false;
  if (/^\d+$/.test(w)) return false;
  return true;
}

// ---- Storage helpers ------------------------------------------------------
const store = {
  async getCards() { const { cards = [] } = await chrome.storage.local.get("cards"); return cards; },
  async saveCards(cards){ await chrome.storage.local.set({ cards }); },
  async addCard(card){ const cards = await store.getCards(); cards.unshift(card); await store.saveCards(cards); },
  async removeCard(id){ const cards = await store.getCards(); await store.saveCards(cards.filter(c => c.id !== id)); },

  async getPages(){ const { pages = [] } = await chrome.storage.local.get("pages"); return pages; },
  async savePages(pages){ await chrome.storage.local.set({ pages }); },
  async upsertPage(p){ const pages = await store.getPages();
    const i = pages.findIndex(x => x.normUrl === p.normUrl);
    if (i >= 0) { pages[i] = { ...pages[i], ...p, updatedAt: Date.now() }; }
    else { pages.unshift({ id: crypto.randomUUID(), createdAt: Date.now(), updatedAt: Date.now(), ...p }); }
    await store.savePages(pages); return pages.find(x => x.normUrl === p.normUrl);
  },
  async setPageSummary(normUrl, summary){
    const pages = await store.getPages();
    const i = pages.findIndex(x => x.normUrl === normUrl);
    if (i >= 0) { pages[i].summary = summary; pages[i].updatedAt = Date.now(); await store.savePages(pages); }
  },

  // graph
  async getGraph(){ const { concepts = [], edges = [] } = await chrome.storage.local.get(["concepts","edges"]); return { concepts, edges }; },
  async saveGraph(concepts, edges){ await chrome.storage.local.set({ concepts, edges }); }
};

// ---- Side panel wiring ----------------------------------------------------
async function setupSidePanelBehavior() {
  try {
    if (chrome.sidePanel?.setOptions) await chrome.sidePanel.setOptions({ path: "sidepanel.html", enabled: true });
    if (chrome.sidePanel?.setPanelBehavior) await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    else chrome.action.onClicked.addListener(async (tab) => {
      if (chrome.sidePanel?.open) await chrome.sidePanel.open({ windowId: tab.windowId });
      else chrome.tabs.create({ url: chrome.runtime.getURL("sidepanel.html") });
    });
  } catch {}
}
setupSidePanelBehavior();
chrome.runtime.onInstalled.addListener(setupSidePanelBehavior);
chrome.runtime.onStartup?.addListener(setupSidePanelBehavior);

// ---- Context menu ---------------------------------------------------------
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: "capture-selection", title: "Capture selection as card", contexts: ["selection"] });
});

// ---- Utilities ------------------------------------------------------------
function normalizeUrl(u){ try{ const x = new URL(u); return `${x.origin}${x.pathname}`; } catch { return u; } }

async function ensureContentScript(tabId){
  try { await chrome.tabs.sendMessage(tabId, { type: "PING" }); return true; }
  catch { await chrome.scripting.executeScript({ target: { tabId }, files: ["content_script.js"] }); return true; }
}

async function ensurePageForTab(tab){
  const url = tab?.url || "";
  const normUrl = normalizeUrl(url);
  return await store.upsertPage({ normUrl, url, title: tab?.title || url });
}

function cardFromAnchor(res, tab, pageId){
  let front = (res?.text || "").trim(); let back = "";
  const sep = front.includes(" — ") ? " — " : (front.includes(" - ") ? " - " : (front.includes(":") ? ":" : null));
  if (sep){ const [lhs, rhs] = front.split(sep, 2); if (lhs && rhs){ front = lhs.trim(); back = rhs.trim(); } }
  return {
    id: crypto.randomUUID(),
    pageId,
    kind: back ? "qa" : "basic",
    front, back,
    anchor: res?.anchor || null,
    sourceUrl: tab?.url || "",
    sourceTitle: tab?.title || "",
    createdAt: Date.now()
  };
}

function notify(message){
  try { chrome.notifications?.create({ type: "basic", iconUrl: "icons/icon128.png", title: "Agentic Cards", message }); } catch {}
}
function pingSidepanel(tab){ try { chrome.tabs.sendMessage(tab.id, { type: "CARDS_UPDATED" }); } catch {} }

async function extractConceptsFromText(text){
  if (!text) return [];
  const STOP = new Set([ ...STATIC_STOP, ...(await getDynamicStop()) ]);

  const raw = canonical(text);
  const words = raw.split(" ").filter(w => isGoodToken(w, STOP));

  // Heuristics:
  // - keep unigrams >= 4 chars unless they look too generic
  // - keep bigrams/trigrams; they’re usually higher-signal
  // - tiny plural stemmer: systems->system, studies->study, policies->policy
  const stem = (w) => w.replace(/(ies)$/,'y').replace(/(sses|xes|zes|ches|shes)$/,'$1'.slice(1))
                       .replace(/(s)$/,''); // naive but useful

  const grams = new Set();

  // unigrams
  for (const w of words) {
    if (w.length >= 4 /*&& df.get(w) >= UNIGRAM_MIN_DF*/) grams.add(stem(w));
  }

  // bi/tri-grams
  for (let n of [2,3]) {
    for (let i=0;i+n<=words.length;i++) {
      const g = words.slice(i,i+n).join(" ");
      if (g.length >= 5) grams.add(g);
    }
  }

  // Optional DF threshold: if a unigram occurs only once across ALL cards, drop the super-short ones
  // (We’ll compute DF quickly below)
  return [...grams].slice(0, 30);
}

// ---- Graph build (rebuild entire graph for simplicity) --------------------
async function rebuildGraphFromCards(){
  const cards = await store.getCards();
  const conceptsMap = new Map(); // canonical -> node
  const edgesMap = new Map();    // "a|b" (sorted ids) -> edge

  // before building conceptsMap
  const df = new Map();
  for (const c of cards) {
	const toks = new Set((canonical(`${c.front} ${c.back}`)).split(" "));
	for (const t of toks) {
      if (t && t.length >= 3) df.set(t, (df.get(t)||0)+1);
	}
  }

  // pass 1: nodes + per-card concepts
  const cardConcepts = new Map(); // cardId -> [conceptIds]
  for (const c of cards){
    const terms = extractConceptsFromText(`${c.front} ${c.back}`);
    const ids = [];
    for (const name of terms){
      const key = canonical(name);
      let node = conceptsMap.get(key);
      if (!node){
        node = {
          id: crypto.randomUUID(),
          name,        // first-seen variant
          canonical: key,
          aliases: new Set([name]),
          cardIds: new Set(),
          pageIds: new Set(),
          count: 0,
          createdAt: Date.now(),
          updatedAt: Date.now()
        };
        conceptsMap.set(key, node);
      } else {
        node.aliases.add(name);
        node.updatedAt = Date.now();
      }
      node.count++;
      if (c.pageId) node.pageIds.add(c.pageId);
      node.cardIds.add(c.id);
      ids.push(node.id);
    }
    cardConcepts.set(c.id, Array.from(new Set(ids)));
  }

  // pass 2: edges by co-occurrence within each card
  const idByCanonical = new Map(); for (const n of conceptsMap.values()) idByCanonical.set(n.canonical, n.id);
  for (const ids of cardConcepts.values()){
    for (let i=0;i<ids.length;i++){
      for (let j=i+1;j<ids.length;j++){
        const a = ids[i], b = ids[j];
        const k = a < b ? `${a}|${b}` : `${b}|${a}`;
        let e = edgesMap.get(k);
        if (!e){ e = { id: k, a: a < b ? a : b, b: a < b ? b : a, weight: 0, updatedAt: Date.now() }; edgesMap.set(k, e); }
        e.weight += 1;
        e.updatedAt = Date.now();
      }
    }
  }

  // serialize sets
  const concepts = [...conceptsMap.values()].map(n => ({
    id: n.id, name: n.name, canonical: n.canonical,
    aliases: [...n.aliases].slice(0,12),
    cardIds: [...n.cardIds],
    pageIds: [...n.pageIds],
    count: n.count, createdAt: n.createdAt, updatedAt: n.updatedAt
  }));
  const edges = [...edgesMap.values()];

  await store.saveGraph(concepts, edges);
}

// ---- Capture flow (now rebuilds graph) ------------------------------------
async function captureFromTab(tab, fallbackSelectedText){
  if (!tab?.id) return;
  const page = await ensurePageForTab(tab);
  try {
    await ensureContentScript(tab.id);
    const [res, sum] = await Promise.all([
      chrome.tabs.sendMessage(tab.id, { type: "GET_SELECTION_ANCHOR" }),
      chrome.tabs.sendMessage(tab.id, { type: "GET_PAGE_SUMMARY" }).catch(() => null)
    ]);

    if (sum?.summary) await store.setPageSummary(normalizeUrl(tab.url), sum.summary);
    if (sum?.title && (!page.title || page.title === page.url)) {
      await store.upsertPage({ normUrl: normalizeUrl(tab.url), url: tab.url, title: sum.title });
    }

    if (res?.text?.trim()){
      const card = cardFromAnchor(res, tab, page.id);
      await store.addCard(card);
      await rebuildGraphFromCards();
      notify("Captured selection with anchor");
      pingSidepanel(tab);
      return;
    }
  } catch {}
  const text = (fallbackSelectedText || "").trim();
  if (text){
    await store.addCard({
      id: crypto.randomUUID(), pageId: page.id, kind: "basic",
      front: text, back: "", anchor: null,
      sourceUrl: tab?.url || "", sourceTitle: tab?.title || "", createdAt: Date.now()
    });
    await rebuildGraphFromCards();
    notify("Captured selection (no anchor)");
    pingSidepanel(tab);
  } else {
    notify("No selection found");
  }
}

// ---- Events ---------------------------------------------------------------
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "capture-selection") await captureFromTab(tab, info.selectionText);
});
chrome.commands?.onCommand.addListener(async (command) => {
  if (command !== "capture-selection") return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab) await captureFromTab(tab);
});
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "AUTO_EXTRACT_MAIN") {
	(async () => {
      try {
		const page = sender?.tab ? await ensurePageForTab(sender.tab) : null;
		if (!page) { sendResponse?.({ ok:false, reason:"no page" }); return; }
		const norm = s => (s||"").replace(/\s+/g," ").trim();
		const hasLetters = s => /[A-Za-z\u00C0-\u024F]/.test(s||"");

		const front = norm(msg.payload?.front);
		const back  = norm(msg.payload?.back);
		if (!hasLetters(front) || front.length < 5) { sendResponse?.({ ok:false, reason:"weak front" }); return; }

		// Use the summary as the page summary too (if present)
		if (back && hasLetters(back)) {
          await store.setPageSummary(normalizeUrl(page.url || sender?.tab?.url || ""), back);
		}

		// Upsert: keep a single autoMain card per page
		const cards = await store.getCards();
		const i = cards.findIndex(c => c.pageId === page.id && c.autoMain === true);
		if (i >= 0) {
          cards[i] = {
			...cards[i],
			front,
			back: back || cards[i].back || "",
			sourceUrl: sender?.tab?.url || cards[i].sourceUrl || "",
			sourceTitle: sender?.tab?.title || cards[i].sourceTitle || "",
			updatedAt: Date.now()
          };
          await store.saveCards(cards);
		} else {
          await store.addCard({
			id: crypto.randomUUID(),
			pageId: page.id,
			kind: "basic",
			front,
			back: back || "",
			anchor: null,
			autoMain: true,
			sourceUrl: sender?.tab?.url || "",
			sourceTitle: sender?.tab?.title || "",
			createdAt: Date.now()
          });
		}

		// If you have a graph rebuild, you can call it here safely
		if (typeof rebuildGraphFromCards === "function") { try { await rebuildGraphFromCards(); } catch {} }

		if (sender.tab) pingSidepanel(sender.tab);
		sendResponse?.({ ok: true });
      } catch (e) {
		sendResponse?.({ ok:false, error: e?.message || String(e) });
      }
	})();
	return true;
  }
  if (msg?.type === "GET_CARDS") { store.getCards().then(cards => sendResponse({ cards })); return true; }
  if (msg?.type === "GET_PAGES") { store.getPages().then(pages => sendResponse({ pages })); return true; }
  if (msg?.type === "GET_GRAPH") { store.getGraph().then(g => sendResponse(g)); return true; }
  if (msg?.type === "DELETE_CARD") {
    (async () => { await store.removeCard(msg.id); await rebuildGraphFromCards(); sendResponse({ ok: true }); })();
    return true;
  }
  if (msg?.type === "ADD_STOPWORD") {
	(async () => { await addToStop(msg.word); await rebuildGraphFromCards(); sendResponse({ ok:true }); })();
	return true;
  }
  if (msg?.type === "REMOVE_STOPWORD") {
	(async () => { await removeFromStop(msg.word); await rebuildGraphFromCards(); sendResponse({ ok:true }); })();
	return true;
  }
  if (msg?.type === "REBUILD_GRAPH") {
    (async () => { await rebuildGraphFromCards(); sendResponse({ ok: true }); })();
    return true;
  }
  if (msg?.type === "CLEAR_ALL") {
	(async () => {
      try {
		await chrome.storage.local.clear();
		// Re-seed empty structures so the UI has stable keys
		await chrome.storage.local.set({
          cards: [], pages: [], concepts: [], edges: [],
          conceptStop: [], ui_kw_query: ""
		});
		try { await chrome.alarms?.clearAll?.(); } catch {}
		sendResponse({ ok: true });
      } catch (e) {
		sendResponse({ ok: false, error: e?.message || String(e) });
      }
	})();
	return true;
  }

});

// Rebuild graph on install/start (safety)
(async () => { try { await rebuildGraphFromCards(); } catch {} })();
