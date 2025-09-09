// ---- Storage helpers ------------------------------------------------------
const store = {
  // cards
  async getCards() { const { cards = [] } = await chrome.storage.local.get("cards"); return cards; },
  async saveCards(cards){ await chrome.storage.local.set({ cards }); },
  async addCard(card){ const cards = await store.getCards(); cards.unshift(card); await store.saveCards(cards); },
  async removeCard(id){ const cards = await store.getCards(); await store.saveCards(cards.filter(c => c.id !== id)); },

  // pages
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
  }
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

async function captureFromTab(tab, fallbackSelectedText){
  if (!tab?.id) return;
  const page = await ensurePageForTab(tab);
  try {
    await ensureContentScript(tab.id);
    // grab anchor AND a page summary (cheap heuristic in content_script)
    const [res, sum] = await Promise.all([
      chrome.tabs.sendMessage(tab.id, { type: "GET_SELECTION_ANCHOR" }),
      chrome.tabs.sendMessage(tab.id, { type: "GET_PAGE_SUMMARY" }).catch(() => null)
    ]);

    if (sum?.summary) await store.setPageSummary(normalizeUrl(tab.url), sum.summary);
    if (sum?.title && (!page.title || page.title === page.url)) {
      await store.upsertPage({ normUrl: normalizeUrl(tab.url), url: tab.url, title: sum.title });
    }

    if (res?.text?.trim()){
      await store.addCard(cardFromAnchor(res, tab, page.id));
      notify("Captured selection with anchor");
      pingSidepanel(tab);
      return;
    }
  } catch {}
  // Fallback: capture plain text (no anchor)
  const text = (fallbackSelectedText || "").trim();
  if (text){
    await store.addCard({
      id: crypto.randomUUID(), pageId: page.id, kind: "basic",
      front: text, back: "", anchor: null,
      sourceUrl: tab?.url || "", sourceTitle: tab?.title || "", createdAt: Date.now()
    });
    notify("Captured selection (no anchor)");
    pingSidepanel(tab);
  } else {
    notify("No selection found");
  }
}

function notify(message){
  try { chrome.notifications?.create({ type: "basic", iconUrl: "icons/icon128.png", title: "Agentic Cards", message }); } catch {}
}
function pingSidepanel(tab){ try { chrome.tabs.sendMessage(tab.id, { type: "CARDS_UPDATED" }); } catch {} }

// ---- Handlers -------------------------------------------------------------
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "capture-selection") await captureFromTab(tab, info.selectionText);
});

chrome.commands?.onCommand.addListener(async (command) => {
  if (command !== "capture-selection") return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab) await captureFromTab(tab);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "AUTO_EXTRACT") {
    (async () => {
      const page = sender?.tab ? await ensurePageForTab(sender.tab) : null;
      const items = msg.payload || [];
      for (const it of items) {
        await store.addCard({
          id: crypto.randomUUID(),
          pageId: page?.id || null, kind: it.kind || "qa",
          front: it.front, back: it.back || "", anchor: null,
          sourceUrl: sender?.tab?.url || "", sourceTitle: sender?.tab?.title || "", createdAt: Date.now()
        });
      }
      notify(`Auto-captured ${items.length} concept(s)`);
      if (sender.tab) pingSidepanel(sender.tab);
      sendResponse?.({ ok: true });
    })();
    return true;
  }

  if (msg?.type === "GET_CARDS") { store.getCards().then(cards => sendResponse({ cards })); return true; }
  if (msg?.type === "GET_PAGES") { store.getPages().then(pages => sendResponse({ pages })); return true; }
  if (msg?.type === "DELETE_CARD") { store.removeCard(msg.id).then(() => sendResponse({ ok: true })); return true; }
});
