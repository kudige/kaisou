// --- Utilities -------------------------------------------------------------

// Add near top
const LOG = (...a) => console.log("[Agentic Cards]", ...a);

function nearestBlockAncestor(node) {
  let el = node.nodeType === 1 ? node : node.parentElement;
  while (el && el !== document.body) {
    const tag = el.tagName.toLowerCase();
    if (["p","li","blockquote","pre","article","section","h1","h2","h3","h4","h5","h6","div"].includes(tag)) {
      return el;
    }
    el = el.parentElement;
  }
  return document.body;
}

function cssPath(el) {
  if (!el || el.nodeType !== 1) return "";
  const path = [];
  let node = el;
  while (node && node.nodeType === 1 && node !== document.documentElement) {
    const name = node.tagName.toLowerCase();
    let ix = 1, sib = node;
    while ((sib = sib.previousElementSibling)) {
      if (sib.tagName === node.tagName) ix++;
    }
    path.unshift(`${name}:nth-of-type(${ix})`);
    node = node.parentElement;
  }
  return path.length ? path.join(" > ") : "";
}

function getSelectionAnchor() {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  const text = sel.toString();
  if (!text || !text.trim()) return null;

  const block = nearestBlockAncestor(range.commonAncestorContainer);
  const blockText = (block.textContent || "").replace(/\s+/g, " ");
  const exact = text.replace(/\s+/g, " ");
  let idx = blockText.indexOf(exact);
  // If not found (whitespace quirks), try raw
  if (idx < 0) {
    idx = (block.textContent || "").indexOf(text);
  }
  // Build small context windows (prefix/suffix) for robust anchoring
  const PRE = 40, SUF = 40;
  const srcTxt = block.textContent || "";
  const start = Math.max(0, idx);
  const prefix = idx >= 0 ? srcTxt.slice(Math.max(0, idx - PRE), idx) : "";
  const suffix = idx >= 0 ? srcTxt.slice(idx + text.length, Math.min(srcTxt.length, idx + text.length + SUF)) : "";

  return {
    text,
    anchor: {
      textQuote: { exact: text, prefix, suffix },
      cssPath: cssPath(block)
    }
  };
}

// Highlight helpers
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
    }
  `;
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

// Map text offsets within a root element to a DOM Range
function rangeFromTextOffsets(root, start, end) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
  let pos = 0, startNode = null, startOffset = 0, endNode = null, endOffset = 0;
  let n;
  while ((n = walker.nextNode())) {
    const len = n.nodeValue.length;
    if (startNode === null && pos + len >= start) {
      startNode = n;
      startOffset = start - pos;
    }
    if (pos + len >= end) {
      endNode = n;
      endOffset = end - pos;
      break;
    }
    pos += len;
  }
  if (startNode && endNode) {
    const r = document.createRange();
    r.setStart(startNode, Math.max(0, Math.min(startOffset, startNode.nodeValue.length)));
    r.setEnd(endNode, Math.max(0, Math.min(endOffset, endNode.nodeValue.length)));
    return r;
  }
  return null;
}

function findOffsetWithContext(text, exact, prefix, suffix) {
  if (!exact) return -1;
  let idx = -1, from = 0;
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

// Return selection + anchor and LOG it
chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
  if (msg?.type === "GET_SELECTION_ANCHOR") {
    const anchor = getSelectionAnchor();
    LOG("GET_SELECTION_ANCHOR →", anchor);
    sendResponse(anchor);
  }
});

// Try highlight; LOG anchor & failures; fallback to whole-document search
chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
  if (msg?.type === "HIGHLIGHT_ANCHOR") {
    LOG("HIGHLIGHT_ANCHOR request", msg.anchor);
    const ok = highlightAnchor(msg.anchor);
    if (!ok) {
      LOG("Primary highlight failed; trying full-document fallback");
      const fb = highlightAnchor({ textQuote: msg.anchor?.textQuote, cssPath: "" });
      sendResponse?.({ ok: !!fb });
    } else {
      sendResponse?.({ ok: true });
    }
  }
});

// Inside highlightAnchor(), add a few debug logs
function highlightAnchor(anchor) {
  if (!anchor?.textQuote?.exact) { LOG("No exact text in anchor"); return false; }
  ensureHighlightStyles();
  clearOldHighlights();

  const root = anchor.cssPath ? document.querySelector(anchor.cssPath) || document.body : document.body;
  const text = root.textContent || "";
  const { exact, prefix, suffix } = anchor.textQuote;

  LOG("highlightAnchor root:", anchor.cssPath || "<document>", "len(text)=", text.length);

  const start = findOffsetWithContext(text, exact, prefix, suffix);
  if (start < 0) {
    LOG("findOffsetWithContext failed", { exact, prefix, suffix });
    return false;
  }

  const end = start + exact.length;
  const r = rangeFromTextOffsets(root, start, end);
  if (!r) { LOG("rangeFromTextOffsets failed"); return false; }

  const mark = document.createElement("mark");
  mark.className = "agentic-highlight";
  mark.appendChild(r.extractContents());
  r.insertNode(mark);
  mark.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
  LOG("Highlight inserted OK");
  return true;
}

// --- Messaging -------------------------------------------------------------

// Old: GET_SELECTION (kept for backward-compat)
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "GET_SELECTION") {
    const sel = window.getSelection();
    sendResponse({ text: sel ? sel.toString() : "" });
  }
});

// New: return selection text + robust anchor (textQuote + cssPath)
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "GET_SELECTION_ANCHOR") {
    sendResponse(getSelectionAnchor());
  }
});

// Highlight on request
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "HIGHLIGHT_ANCHOR") {
    const ok = highlightAnchor(msg.anchor);
    sendResponse?.({ ok });
  }
});

// --- Light auto-extraction (unchanged) ------------------------------------
(function autoExtractOnce() {
  try {
    const candidates = [];
    const elems = document.querySelectorAll("p, li");
    for (const el of elems) {
      const b = el.querySelector("b, strong");
      if (!b) continue;
      const boldText = b.textContent?.trim();
      const full = el.textContent?.trim() || "";
      if (!boldText || !full) continue;

      const idx = full.indexOf(boldText);
      if (idx >= 0) {
        const after = full.slice(idx + boldText.length).trim();
        const sep = after.match(/^[:\-–—]\s*(.+)$/);
        if (sep && sep[1] && boldText.length > 1 && sep[1].length > 3) {
          candidates.push({ kind: "qa", front: boldText, back: sep[1] });
        }
      }
      if (candidates.length >= 5) break;
    }
    if (candidates.length) {
      chrome.runtime.sendMessage({ type: "AUTO_EXTRACT", payload: candidates });
    }
  } catch (_) {}
})();
