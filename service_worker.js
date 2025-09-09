// ---- Storage helpers ------------------------------------------------------
const store = {
  async getAll() {
    const { cards = [] } = await chrome.storage.local.get("cards");
    return cards;
  },
  async save(cards) { await chrome.storage.local.set({ cards }); },
  async add(card) { const cards = await store.getAll(); cards.unshift(card); await store.save(cards); },
  async remove(id) { const cards = await store.getAll(); await store.save(cards.filter(c => c.id !== id)); }
};

// ---- Side panel wiring (fixed) --------------------------------------------
async function setupSidePanelBehavior() {
  try {
    if (chrome.sidePanel?.setOptions) {
      await chrome.sidePanel.setOptions({ path: "sidepanel.html", enabled: true });
    }
    if (chrome.sidePanel?.setPanelBehavior) {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    } else {
      chrome.action.onClicked.addListener(async (tab) => {
        if (chrome.sidePanel?.open) await chrome.sidePanel.open({ windowId: tab.windowId });
        else chrome.tabs.create({ url: chrome.runtime.getURL("sidepanel.html") });
      });
    }
  } catch (e) { /* no-op */ }
}
setupSidePanelBehavior();
chrome.runtime.onInstalled.addListener(setupSidePanelBehavior);
chrome.runtime.onStartup?.addListener(setupSidePanelBehavior);

// ---- Context menu ---------------------------------------------------------
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "capture-selection",
    title: "Capture selection as card",
    contexts: ["selection"]
  });
});

// ---- Utilities ------------------------------------------------------------
async function ensureContentScript(tabId) {
  try {
    // quick ping to see if it exists
    await chrome.tabs.sendMessage(tabId, { type: "PING" });
    return true;
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content_script.js"] });
    return true;
  }
}

function cardFromAnchor(res, tab) {
  // res = { text, anchor }
  let front = (res?.text || "").trim();
  let back = "";
  const sep = front.includes(" — ") ? " — " :
             (front.includes(" - ") ? " - " :
             (front.includes(":") ? ":" : null));
  if (sep) {
    const [lhs, rhs] = front.split(sep, 2);
    if (lhs && rhs) { front = lhs.trim(); back = rhs.trim(); }
  }
  return {
    id: crypto.randomUUID(),
    kind: back ? "qa" : "basic",
    front, back,
    anchor: res?.anchor || null,
    sourceUrl: tab?.url || "",
    sourceTitle: tab?.title || "",
    createdAt: Date.now()
  };
}

async function captureFromTab(tab, fallbackSelectedText) {
  if (!tab?.id) return;
  try {
    await ensureContentScript(tab.id);
    const res = await chrome.tabs.sendMessage(tab.id, { type: "GET_SELECTION_ANCHOR" });
    if (res?.text?.trim()) {
      await store.add(cardFromAnchor(res, tab));
      notify("Captured selection with anchor");
      pingSidepanel(tab);
      return;
    }
  } catch (e) {
    // fall through to plain text capture
  }
  const text = (fallbackSelectedText || "").trim();
  if (text) {
    await store.add({
      id: crypto.randomUUID(),
      kind: "basic",
      front: text, back: "",
      anchor: null,
      sourceUrl: tab?.url || "",
      sourceTitle: tab?.title || "",
      createdAt: Date.now()
    });
    notify("Captured selection (no anchor)");
    pingSidepanel(tab);
  } else {
    notify("No selection found");
  }
}

function notify(message) {
  try {
    chrome.notifications?.create({
      type: "basic", iconUrl: "icons/icon128.png",
      title: "Agentic Cards", message
    });
  } catch {}
}
function pingSidepanel(tab) {
  try { chrome.tabs.sendMessage(tab.id, { type: "CARDS_UPDATED" }); } catch {}
}

// ---- Context menu + hotkey handlers --------------------------------------
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "capture-selection") {
    await captureFromTab(tab, info.selectionText);
  }
});

chrome.commands?.onCommand.addListener(async (command) => {
  if (command !== "capture-selection") return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab) await captureFromTab(tab);
});

// ---- Messages from content scripts/panel ----------------------------------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "AUTO_EXTRACT") {
    (async () => {
      const items = msg.payload || [];
      for (const it of items) {
        await store.add({
          id: crypto.randomUUID(),
          kind: it.kind || "qa",
          front: it.front,
          back: it.back || "",
          anchor: null, // auto-extract doesn't anchor yet
          sourceUrl: sender?.tab?.url || "",
          sourceTitle: sender?.tab?.title || "",
          createdAt: Date.now()
        });
      }
      notify(`Auto-captured ${items.length} concept(s)`);
      if (sender.tab) pingSidepanel(sender.tab);
      sendResponse?.({ ok: true });
    })();
    return true;
  }

  if (msg?.type === "GET_CARDS") {
    store.getAll().then(cards => sendResponse({ cards }));
    return true;
  }

  if (msg?.type === "DELETE_CARD") {
    store.remove(msg.id).then(() => sendResponse({ ok: true }));
    return true;
  }
});
