async function fetchCards() {
  const { cards = [] } = await chrome.storage.local.get("cards");
  return cards;
}

function watchStorage() {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.cards) {
      refresh();
    }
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
    console.log("[Agentic Cards] sendMessage failed, injecting content_script.js then retrying:", e?.message);
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content_script.js"] });
    const res2 = await tabsSendMessage(tabId, { type: "HIGHLIGHT_ANCHOR", anchor });
    return !!res2?.ok;
  }
}

async function openAndHighlight(card) {
  if (!card.sourceUrl) return;
  console.log("[Agentic Cards] opening source & highlighting", { anchor: card.anchor, url: card.sourceUrl });

  const tab = await chrome.tabs.create({ url: card.sourceUrl, active: true });

  const listener = async (tabId, info) => {
    if (tabId === tab.id && info.status === "complete") {
      chrome.tabs.onUpdated.removeListener(listener);
      if (card.anchor) {
        const ok = await sendHighlightWithFallback(tab.id, card.anchor);
        console.log("[Agentic Cards] highlight result:", ok);
      } else {
        console.log("[Agentic Cards] no anchor on this card (re-capture to store one)");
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

    // Intercept click to do open+highlight
    src.addEventListener("click", (e) => {
      e.preventDefault();
      openAndHighlight(c);
    });

    node.querySelector(".front").textContent = c.front;
    const backEl = node.querySelector(".back");
    backEl.textContent = c.back || "(no back)";

    node.querySelector(".del").addEventListener("click", async () => {
      const { cards = [] } = await chrome.storage.local.get("cards");
      const next = cards.filter(x => x.id !== c.id);
      await chrome.storage.local.set({ cards: next });
    });

    node.querySelector(".flip").addEventListener("click", () => {
      backEl.classList.toggle("hidden");
    });

    container.appendChild(node);
  }
}

async function refresh() {
  render(await fetchCards());
}

document.getElementById("refresh").addEventListener("click", refresh);
watchStorage();
refresh();
