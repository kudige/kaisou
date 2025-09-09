async function fetchCards() {
  const { cards = [] } = await chrome.storage.local.get("cards");
  return cards;
}

function watchStorage() {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.cards) refresh();
  });
}

function tabsSendMessage(tabId, msg) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, msg, (res) => {
      const err = chrome.runtime.lastError;
      if (err) return reject(err);
      resolve(res);
    });
  });
}

async function sendHighlightWithFallback(tabId, anchor) {
  try {
    const res = await tabsSendMessage(tabId, { type: "HIGHLIGHT_ANCHOR", anchor });
    return !!res?.ok;
  } catch (e) {
    console.log("[Agentic Cards] sendMessage failed; injecting content_script.js and retrying:", e?.message);
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content_script.js"] });
    const res2 = await tabsSendMessage(tabId, { type: "HIGHLIGHT_ANCHOR", anchor });
    return !!res2?.ok;
  }
}

function normalizeUrl(u) {
  try {
    const x = new URL(u);
    return `${x.origin}${x.pathname}`; // ignore query/hash to survive minor changes
  } catch { return u; }
}

async function findExistingTabByUrl(url) {
  const all = await chrome.tabs.query({});
  // 1) exact match
  let t = all.find(tab => tab.url === url);
  if (t) return t;
  // 2) relaxed match (origin+path only)
  const target = normalizeUrl(url);
  t = all.find(tab => tab.url && normalizeUrl(tab.url) === target);
  return t || null;
}

async function openAndHighlight(card) {
  if (!card.sourceUrl) return;
  console.log("[Agentic Cards] open/highlight", { anchor: card.anchor, url: card.sourceUrl });

  // Try to find an existing tab first
  const existing = await findExistingTabByUrl(card.sourceUrl);
  if (existing) {
    // Focus window + activate tab
    try { await chrome.windows.update(existing.windowId, { focused: true }); } catch {}
    await chrome.tabs.update(existing.id, { active: true });

    // Try to highlight immediately; if content script missing, we inject + retry
    if (card.anchor) {
      const ok = await sendHighlightWithFallback(existing.id, card.anchor);
      console.log("[Agentic Cards] highlight (existing tab) →", ok);
    } else {
      console.log("[Agentic Cards] no anchor on this card (re-capture to store one)");
    }
    return;
  }

  // Otherwise create a new tab and wait for load
  const tab = await chrome.tabs.create({ url: card.sourceUrl, active: true });
  const listener = async (tabId, info) => {
    if (tabId === tab.id && info.status === "complete") {
      chrome.tabs.onUpdated.removeListener(listener);
      if (card.anchor) {
        const ok = await sendHighlightWithFallback(tab.id, card.anchor);
        console.log("[Agentic Cards] highlight (new tab) →", ok);
      }
    }
  };
  chrome.tabs.onUpdated.addListener(listener);
}

function render(cards) {
  const container = document.getElementById("list");
  container.innerHTML = "";
  const tpl = document.getElementById("card-tpl");

  for (const c of cards) {
    const node = tpl.content.firstElementChild.cloneNode(true);

    const src = node.querySelector(".src");
    src.textContent = c.sourceTitle || (c.sourceUrl ? new URL(c.sourceUrl).hostname : "Source");
    if (c.sourceUrl) src.href = c.sourceUrl;
    src.addEventListener("click", (e) => { e.preventDefault(); openAndHighlight(c); });

    node.querySelector(".front").textContent = c.front;
    const backEl = node.querySelector(".back");
    backEl.textContent = c.back || "(no back)";

    node.querySelector(".del").addEventListener("click", async () => {
      const { cards = [] } = await chrome.storage.local.get("cards");
      const next = cards.filter(x => x.id !== c.id);
      await chrome.storage.local.set({ cards: next });
    });

    node.querySelector(".flip").addEventListener("click", () => backEl.classList.toggle("hidden"));

    container.appendChild(node);
  }
}

async function refresh() { render(await fetchCards()); }

document.getElementById("refresh").addEventListener("click", refresh);
watchStorage();
refresh();
