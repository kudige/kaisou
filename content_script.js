const LOG = (...a) => console.log("[Agentic Cards]", ...a);

function isSearchResultsPage() {
  const h = location.hostname;
  const p = location.pathname;
  if (/google\./.test(h) && p === "/search") return true;
  if (/bing\./.test(h) && (p === "/search" || p === "/")) return true;
  if (/yandex\./.test(h) && (p === "/search" || p === "/")) return true;
  if (/duckduckgo\.com/.test(h)) return true;
  return false;
}
function adOrSponsored(el) {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    const cls = (n.className || "").toString();
    const id  = (n.id || "").toString();
    const lab = (n.getAttribute?.("aria-label") || "").toLowerCase();
    if (/ad[s]?|ads|sponsored|promoted/.test(cls) || /ad|ads|sponsored/.test(id)) return true;
    if (lab.includes("ads") || lab.includes("sponsored")) return true;
    if (n.matches?.("#tads, #bottomads, .b_ad, .results--ads, [data-text-ad], [data-ad]")) return true;
  }
  return false;
}
function mainContentRoots() {
  // Prefer main/article/role=main; fall back to body
  const roots = Array.from(document.querySelectorAll("main, article, [role='main'], #main, .article, .content, #content"));
  return roots.length ? roots : [document.body];
}


// --- Selection → anchor ----------------------------------------------------
function nearestBlockAncestor(node) {
  let el = node.nodeType === 1 ? node : node.parentElement;
  while (el && el !== document.body) {
    const tag = el.tagName.toLowerCase();
    if (["p","li","blockquote","pre","article","section","h1","h2","h3","h4","h5","h6","div"].includes(tag)) return el;
    el = el.parentElement;
  }
  return document.body;
}
function cssPath(el) {
  if (!el || el.nodeType !== 1) return "";
  const path = [];
  let n = el;
  while (n && n.nodeType === 1 && n !== document.documentElement) {
    const name = n.tagName.toLowerCase();
    let ix = 1, sib = n;
    while ((sib = sib.previousElementSibling)) if (sib.tagName === n.tagName) ix++;
    path.unshift(`${name}:nth-of-type(${ix})`);
    n = n.parentElement;
  }
  return path.join(" > ");
}
function getSelectionAnchor() {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  const textRaw = sel.toString();
  const text = textRaw?.trim();
  if (!text) return null;

  const block = nearestBlockAncestor(range.commonAncestorContainer);
  const blockText = block.textContent || "";
  // context windows
  const idx = blockText.indexOf(textRaw);
  const PRE = 40, SUF = 40;
  const prefix = idx >= 0 ? blockText.slice(Math.max(0, idx - PRE), idx) : "";
  const suffix = idx >= 0 ? blockText.slice(idx + textRaw.length, Math.min(blockText.length, idx + textRaw.length + SUF)) : "";

  const anchor = {
    textQuote: { exact: textRaw, prefix, suffix },
    cssPath: cssPath(block)
  };
  return { text, anchor };
}

// --- Highlighting ----------------------------------------------------------
function ensureHighlightStyles() {
  if (document.getElementById("agentic-highlight-style")) return;
  const style = document.createElement("style");
  style.id = "agentic-highlight-style";
  style.textContent = `
    .agentic-highlight {
      background: #fff59d;
      box-shadow: 0 0 0 2px rgba(255,235,59,.35) inset;
      border-radius: 3px;
      padding: 0 .1em;
      transition: background .6s ease-out;
    }`;
  document.head.appendChild(style);
}
function clearOldHighlights(root = document) {
  for (const el of root.querySelectorAll(".agentic-highlight")) {
    const parent = el.parentNode;
    while (el.firstChild) parent.insertBefore(el.firstChild, el);
    parent.removeChild(el);
    parent.normalize?.();
  }
}
function rangeFromTextOffsets(root, start, end) {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let pos = 0, sN = null, sO = 0, eN = null, eO = 0, n;
  while ((n = w.nextNode())) {
    const len = n.nodeValue.length;
    if (sN === null && pos + len >= start) { sN = n; sO = start - pos; }
    if (pos + len >= end) { eN = n; eO = end - pos; break; }
    pos += len;
  }
  if (!sN || !eN) return null;
  const r = document.createRange();
  r.setStart(sN, Math.max(0, Math.min(sO, sN.nodeValue.length)));
  r.setEnd(eN, Math.max(0, Math.min(eO, eN.nodeValue.length)));
  return r;
}
function findOffsetWithContext(text, exact, prefix, suffix) {
  if (!exact) return -1;
  let from = 0, idx;
  while ((idx = text.indexOf(exact, from)) !== -1) {
    const pre = text.slice(Math.max(0, idx - (prefix?.length || 0)), idx);
    const suf = text.slice(idx + exact.length, idx + exact.length + (suffix?.length || 0));
    const preOk = prefix ? pre.endsWith(prefix) : true;
    const sufOk = suffix ? suf.startsWith(suffix) : true;
    if (preOk && sufOk) return idx;
    from = idx + 1;
  }
  return -1;
}
function highlightAnchor(anchor) {
  if (!anchor?.textQuote?.exact) { LOG("No exact text in anchor"); return false; }
  ensureHighlightStyles();
  clearOldHighlights();
  const root = anchor.cssPath ? document.querySelector(anchor.cssPath) || document.body : document.body;
  const text = root.textContent || "";
  const { exact, prefix, suffix } = anchor.textQuote;
  LOG("highlightAnchor on", anchor.cssPath || "<document>", "text len:", text.length);
  let start = findOffsetWithContext(text, exact, prefix, suffix);
  if (start < 0) {
    LOG("Context match failed; falling back to document search");
    const docText = document.body.textContent || "";
    start = findOffsetWithContext(docText, exact, prefix, suffix);
    if (start < 0) return false;
    const r = rangeFromTextOffsets(document.body, start, start + exact.length);
    if (!r) return false;
    const m = document.createElement("mark"); m.className = "agentic-highlight"; m.appendChild(r.extractContents()); r.insertNode(m);
    m.scrollIntoView({ behavior: "smooth", block: "center" });
    return true;
  }
  const r = rangeFromTextOffsets(root, start, start + exact.length);
  if (!r) return false;
  const mark = document.createElement("mark"); mark.className = "agentic-highlight"; mark.appendChild(r.extractContents()); r.insertNode(mark);
  mark.scrollIntoView({ behavior: "smooth", block: "center" });
  LOG("Highlight OK");
  return true;
}

// --- Messaging -------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
  if (msg?.type === "PING") { sendResponse({ ok: true }); }
  if (msg?.type === "GET_SELECTION") {
    const sel = window.getSelection(); sendResponse({ text: sel ? sel.toString() : "" });
  }
  if (msg?.type === "GET_SELECTION_ANCHOR") {
    const a = getSelectionAnchor(); LOG("GET_SELECTION_ANCHOR →", a); sendResponse(a);
  }
  if (msg?.type === "HIGHLIGHT_ANCHOR") {
    LOG("HIGHLIGHT_ANCHOR request", msg.anchor);
    const ok = highlightAnchor(msg.anchor);
    sendResponse?.({ ok });
  }
});

// ---------- Auto Extract ------------
// --- helpers ---
function isSearchResultsPage(){const h=location.hostname,p=location.pathname;
  if(/google\./.test(h)&&p==="/search")return true;
  if(/bing\./.test(h)&&(p==="/search"||p==="/"))return true;
  if(/duckduckgo\.com/.test(h))return true; return false;}
function hasLetters(s){ return /[A-Za-z\u00C0-\u024F]/.test(s||""); }
function pageMainTitle(){
  const h1 = document.querySelector("main h1, article h1, h1");
  let t = (h1?.innerText || document.title || "").trim();
  if (!t) return "";
  // Split common delimiters and take the most informative chunk
  const parts = t.split(/\s*[|–—\-:·•]\s*/).filter(Boolean);
  if (parts.length > 1) {
    // prefer the longest chunk with letters that doesn't look like the site name
    const host = location.hostname.replace(/^www\./,'').split(".")[0];
    parts.sort((a,b) => b.length - a.length);
    const pick = parts.find(x => hasLetters(x) && !x.toLowerCase().includes(host)) || parts[0];
    t = pick.trim();
  }
  return t;
}
function extractPageSummary() {
  const meta = document.querySelector('meta[name="description"]')?.content?.trim();
  if (meta && meta.length >= 40) return meta.slice(0, 400);
  // fallback: first 2–3 sentences from largest content block
  let best="", L=0;
  for (const el of document.querySelectorAll("article, main, .content, #content, p")) {
    const txt=(el.innerText||"").replace(/\s+/g," ").trim();
    if (txt.length > L){ best=txt; L=txt.length; }
  }
  if (!best) best=(document.body?.innerText||"").replace(/\s+/g," ").trim();
  const m=best.match(/(.+?[.!?])\s+(.+?[.!?])\s*(.+?[.!?])?/);
  const s=(m?[m[1],m[2],m[3]].filter(Boolean).join(" "):best).slice(0,400);
  return s;
}

// --- run once per page load, respect toggles/flags ---
(function autoExtractMainOnce() {
  if (window.__agentic_auto_extract_ran) return;
  window.__agentic_auto_extract_ran = true;

  if (window.__AGENTIC_DISABLE_AUTOEXTRACT) return;   // set by highlighter injection
  if (isSearchResultsPage()) return;

  chrome.storage.local.get(
    { autoExtractEnabled: true, autoExtractBlock: [] },
    ({ autoExtractEnabled, autoExtractBlock }) => {
      if (!autoExtractEnabled) return;
      const host = location.hostname.replace(/^www\./,'');
      if (autoExtractBlock.includes(host)) return;

      const front = pageMainTitle();
      const back  = extractPageSummary();
      // strict validation: require a good title
      if (!hasLetters(front) || front.length < 5) return;

      // Optional: allow summary to be empty; we still create a single main-topic card
      const payload = { kind: "basic", front, back };
      chrome.runtime.sendMessage({ type: "AUTO_EXTRACT_MAIN", payload });
    }
  );
})();

// --- Page summary (cheap heuristic) ---------------------------------------
function extractPageSummary() {
  // 1) <meta name="description">
  const meta = document.querySelector('meta[name="description"]')?.content?.trim();
  if (meta && meta.length > 40) return meta.slice(0, 400);

  // 2) largest text block
  let best = "", maxLen = 0;
  for (const el of document.querySelectorAll("article, main, .content, #content, p")) {
    const t = (el.innerText || "").replace(/\s+/g, " ").trim();
    if (t.length > maxLen) { maxLen = t.length; best = t; }
  }
  if (!best) best = (document.body?.innerText || "").replace(/\s+/g, " ").trim();

  // 3) first 2–3 sentences, cap length
  const m = best.match(/(.+?[.!?])\s+(.+?[.!?])\s*(.+?[.!?])?/);
  const summary = (m ? [m[1], m[2], m[3]].filter(Boolean).join(" ") : best).slice(0, 400);
  return summary;
}

chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
  if (msg?.type === "GET_PAGE_SUMMARY") {
    sendResponse({ title: document.title || "", summary: extractPageSummary() });
  }
});
