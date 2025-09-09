// Minimal local storage helpers
const store = {
  async getAll() {
    const { cards = [] } = await chrome.storage.local.get("cards");
    return cards;
  },
  async save(cards) {
    await chrome.storage.local.set({ cards });
  },
  async add(card) {
    const cards = await store.getAll();
    cards.unshift(card);
    await store.save(cards);
  },
  async remove(id) {
    const cards = await store.getAll();
    await store.save(cards.filter(c => c.id !== id));
  }
};

// Card anchors

function cardFromAnchor(res, tab) {
  // res = { text, anchor }
  let front = res.text;
  let back = "";
  // Try to split into Q/A heuristically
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
    anchor: res.anchor || null,
    sourceUrl: tab?.url || "",
    sourceTitle: tab?.title || "",
    createdAt: Date.now()
  };
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "capture-selection" && tab?.id) {
    try {
      const [res] = await chrome.tabs.sendMessage(tab.id, { type: "GET_SELECTION_ANCHOR" });
      if (res?.text) {
        await store.add(cardFromAnchor(res, tab));
        notify("Captured selection to cards");
        pingSidepanel(tab);
        return;
      }
    } catch (_) {}
    // Fallback if content script didn't respond
    const text = info.selectionText?.trim();
    if (text) {
      await store.add({ id: crypto.randomUUID(), kind: "basic", front: text, back: "", sourceUrl: tab?.url || "", sourceTitle: tab?.title || "", createdAt: Date.now(), anchor: null });
      notify("Captured selection (no anchor)");
      pingSidepanel(tab);
    }
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  if (command === "capture-selection") {
    try {
      const [res] = await chrome.tabs.sendMessage(tab.id, { type: "GET_SELECTION_ANCHOR" });
      const text = res?.text?.trim();
      if (text) {
        await store.add(cardFromAnchor(res, tab));
        notify("Captured selection to cards");
        pingSidepanel(tab);
      } else {
        notify("No selection found");
      }
    } catch {
      notify("Could not capture selection");
    }
  }
});

// Sidepanel Cards

async function setupSidePanelBehavior() {
  try {
    if (chrome.sidePanel?.setOptions) {
      await chrome.sidePanel.setOptions({ path: "sidepanel.html", enabled: true });
    }
    if (chrome.sidePanel?.setPanelBehavior) {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    } else {
      chrome.action.onClicked.addListener(async (tab) => {
        if (chrome.sidePanel?.open) {
          await chrome.sidePanel.open({ windowId: tab.windowId });
        } else {
          chrome.tabs.create({ url: chrome.runtime.getURL("sidepanel.html") });
        }
      });
    }
  } catch (e) {
    // no-op
  }
}

// run once and also on install/start
setupSidePanelBehavior();
chrome.runtime.onInstalled.addListener(setupSidePanelBehavior);
chrome.runtime.onStartup?.addListener(setupSidePanelBehavior);

// (rest of your onMessage / contextMenus / commands logic unchanged)

// Ensure the side panel opens when you click the extension icon.
// Uses Chrome's sidePanel API when available, otherwise falls back to a tab.
(async function setupSidePanel() {
  try {
    if (chrome.sidePanel?.setOptions) {
      await chrome.sidePanel.setOptions({ path: "sidepanel.html", enabled: true });
    }
    if (chrome.sidePanel?.setPanelBehavior) {
      // Chrome: this makes the toolbar icon open the side panel automatically
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    } else {
      // Fallback: open the panel content in a new tab if sidePanel API isn't present
      chrome.action.onClicked.addListener(async (tab) => {
        if (chrome.sidePanel?.open) {
          await chrome.sidePanel.open({ windowId: tab.windowId });
        } else {
          chrome.tabs.create({ url: chrome.runtime.getURL("sidepanel.html") });
        }
      });
    }
  } catch (e) {
    // noop
  }
})();

// (Optional) also run at install/start, in case the worker was cold-started
chrome.runtime.onInstalled.addListener(() => setupSidePanel?.());
chrome.runtime.onStartup?.addListener(() => setupSidePanel?.());

// On install: set side panel behavior and context menu
chrome.runtime.onInstalled.addListener(async () => {
  if (chrome.sidePanel && chrome.sidePanel.setOptions) {
    await chrome.sidePanel.setOptions({ path: "sidepanel.html", enabled: true });
  }
  chrome.contextMenus.create({
    id: "capture-selection",
    title: "Capture selection as card",
    contexts: ["selection"]
  });
});


// Context-menu capture
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "capture-selection" && tab?.id) {
    const text = info.selectionText?.trim();
    if (text) {
      await store.add(makeCardFromText(text, tab));
      notify("Captured selection to cards");
      pingSidepanel(tab);
    }
  }
});

// Command hotkeys
chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;

  if (command === "capture-selection") {
    // Ask content script for current selection (so we preserve formatting if needed)
    const [res] = await chrome.tabs.sendMessage(tab.id, { type: "GET_SELECTION" });
    const text = res?.text?.trim();
    if (text) {
      await store.add(makeCardFromText(text, tab));
      notify("Captured selection to cards");
      pingSidepanel(tab);
    } else {
      notify("No selection found");
    }
  }

  if (command === "toggle-sidepanel") {
    if (chrome.sidePanel?.open) {
      await chrome.sidePanel.open({ windowId: tab.windowId });
    } else {
      // Fallback: open as tab if side panel API not available
      chrome.tabs.create({ url: chrome.runtime.getURL("sidepanel.html") });
    }
  }
});

// Messages from content script (auto-extraction)
chrome.runtime.onMessage.addListener(async (msg, sender, sendResponse) => {
  if (msg?.type === "AUTO_EXTRACT") {
    const captured = msg.payload || [];
    for (const item of captured) {
      await store.add({
        id: crypto.randomUUID(),
        kind: item.kind || "qa",
        front: item.front,
        back: item.back || "",
        sourceUrl: sender?.tab?.url || "",
        sourceTitle: sender?.tab?.title || "",
        createdAt: Date.now()
      });
    }
    notify(`Auto-captured ${captured.length} concept(s)`);
    if (sender.tab) pingSidepanel(sender.tab);
    sendResponse({ ok: true });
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

function makeCardFromText(text, tab) {
  // Simple heuristic: if “ — ” or ":" split into Q/A; else plain front.
  let front = text, back = "";
  const sep = text.includes(" — ") ? " — " : (text.includes(" - ") ? " - " : (text.includes(":") ? ":" : null));
  if (sep) {
    const [lhs, rhs] = text.split(sep, 2);
    if (lhs && rhs) { front = lhs.trim(); back = rhs.trim(); }
  }
  return {
    id: crypto.randomUUID(),
    kind: back ? "qa" : "basic",
    front, back,
    sourceUrl: tab?.url || "",
    sourceTitle: tab?.title || "",
    createdAt: Date.now()
  };
}

function notify(message) {
  try { chrome.notifications?.create({ type: "basic", iconUrl: "icons/icon128.png", title: "Agentic Cards", message }); } catch {}
}

function pingSidepanel(tab) {
  try { chrome.tabs.sendMessage(tab.id, { type: "CARDS_UPDATED" }); } catch {}
}
