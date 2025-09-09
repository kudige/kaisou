async function fetchCards(){ const { cards = [] } = await chrome.storage.local.get("cards"); return cards; }
async function fetchPages(){ const { pages = [] } = await chrome.storage.local.get("pages"); return pages; }

function watchStorage(){
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.cards || changes.pages) refresh();
  });
}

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

function render(cards, pages){
  const byPageId = new Map();
  for (const c of cards){ if (!byPageId.has(c.pageId)) byPageId.set(c.pageId, []); byPageId.get(c.pageId).push(c); }

  // sort pages by updatedAt desc
  const sortedPages = [...pages].sort((a,b) => (b.updatedAt||0) - (a.updatedAt||0));

  const container = document.getElementById("list");
  container.innerHTML = "";
  const pageTpl = document.getElementById("page-tpl");
  const cardTpl = document.getElementById("card-tpl");

  for (const p of sortedPages){
    const node = pageTpl.content.firstElementChild.cloneNode(true);

    // header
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

    // count + summary
    const children = byPageId.get(p.id) || [];
    node.querySelector(".count").textContent = `${children.length} card${children.length!==1?"s":""}`;
    node.querySelector(".psum").textContent = p.summary || "(No summary yet — capture something on this page to auto-summarize)";

    // collapsible
    const sec = node;
    const chev = node.querySelector(".chev");
    chev.addEventListener("click", () => sec.classList.toggle("collapsed"));

    // children cards
    const wrap = node.querySelector(".cards");
    for (const c of children){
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

    container.appendChild(node);
  }
}

async function refresh(){
  const [cards, pages] = await Promise.all([fetchCards(), fetchPages()]);
  render(cards, pages);
}

document.getElementById("refresh").addEventListener("click", refresh);
watchStorage();
refresh();
