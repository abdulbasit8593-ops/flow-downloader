// Flow Downloader - Content Script

console.log("[Flow Downloader] Content Script initialized.");

// Keep track of row prefix states in-memory to prevent virtualization loss
const rowPrefixStates = {};

function getRowPrefixState(rowIndex) {
  if (!rowPrefixStates[rowIndex]) {
    rowPrefixStates[rowIndex] = {
      p1Text: "H",
      p1Val: 1,
      p2Text: "P",
      p2Val: 1
    };
  }
  return rowPrefixStates[rowIndex];
}

// Helper to scrape prompt text from row
function getRowPrompt(row) {
  const reuseBtn = row.querySelector('.reuse-prompt-button') || Array.from(row.querySelectorAll('button')).find(b => b.textContent.includes('Reuse text prompt'));
  if (reuseBtn) {
    const parent = reuseBtn.closest('div')?.parentElement;
    if (parent) {
      const textContainer = parent.querySelector('div:first-child');
      if (textContainer && !textContainer.querySelector('button') && textContainer !== reuseBtn.parentElement) {
        return textContainer.textContent.trim();
      } else {
        return parent.textContent.replace('Reuse text prompt', '').replace('Expand prompt', '').trim();
      }
    }
  }

  // Fallback: search leaf nodes containing "says"
  const textElements = Array.from(row.querySelectorAll('div, span, p'));
  const candidates = [];
  for (const el of textElements) {
    if (el.children.length > 0) continue;
    const txt = el.textContent.trim();
    if (!txt) continue;
    const lower = txt.toLowerCase();
    if (!lower.includes('says')) continue;
    if (
      lower.startsWith("created ") || 
      lower === "favorite" || 
      lower === "star" || 
      lower === "delete" || 
      lower === "download" || 
      lower === "reuse text prompt" || 
      lower === "expand prompt" ||
      lower.includes("video") ||
      lower.includes("image") ||
      lower.includes("aspect ratio") ||
      lower.includes("duration") ||
      /^\d+x$/.test(lower) ||
      /^\d+s$/.test(lower)
    ) {
      continue;
    }
    candidates.push(txt);
  }
  if (candidates.length > 0) {
    candidates.sort((a, b) => b.length - a.length);
    return candidates[0];
  }
  return "";
}

// Extract spoken text from prompt
function extractSpokenText(prompt) {
  if (!prompt) return null;
  // Match text in quotes after says (case-insensitive)
  const regex = /(?:she|he|she\/he|he\/she)\s+says\s*(?:[^:“”"\n]{0,150})?:?\s*["“«]([^“”"»]+)["”»]/i;
  const match = prompt.match(regex);
  if (match) return match[1].trim();

  // Fallback: match after "says:" without quotes
  const fallbackRegex = /(?:she|he|she\/he|he\/she)\s+says\s*:\s*(.+)/i;
  const fallbackMatch = prompt.match(fallbackRegex);
  if (fallbackMatch) {
    return fallbackMatch[1].trim().replace(/^["“«]+|["”»]+$/g, '').trim();
  }
  return null;
}

// Check if a tile is liked
function isTileLiked(tileEl) {
  if (!tileEl) return false;
  
  const specificIcon = tileEl.querySelector('.google-symbols.bljNFJ, .google-symbols');
  if (specificIcon && specificIcon.textContent.trim().toLowerCase() === 'favorite') {
    return true;
  }
  
  const icons = Array.from(tileEl.querySelectorAll('.google-symbols, .material-symbols, .material-icons, [class*="google-symbols"], [class*="material-symbols"]'));
  for (const icon of icons) {
    const text = icon.textContent.trim().toLowerCase();
    if (text === 'favorite' || text === 'star') {
      return true;
    }
  }
  
  const buttons = Array.from(tileEl.querySelectorAll('button, [role="button"]'));
  for (const btn of buttons) {
    const label = (btn.getAttribute('aria-label') || btn.getAttribute('title') || "").toLowerCase();
    if (label.includes('favorite') || label.includes('like') || label.includes('star')) {
      return true;
    }
  }
  
  return false;
}

// Sanitize filename
function sanitizeFilename(name) {
  if (!name) return "unnamed_file";
  return name.replace(/[\\/:*?"<>|]/g, "_").trim();
}

// Convert Blob to Base64
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = reader.result;
      resolve(dataUrl.split(',')[1]);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

// Fetch media from page context and send to background
async function downloadMediaItem(url, filename) {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP status ${response.status}`);
    const blob = await response.blob();
    const base64Data = await blobToBase64(blob);

    return new Promise((resolve) => {
      chrome.runtime.sendMessage({
        action: 'save_file',
        filename: filename,
        base64Data: base64Data,
        url: url
      }, (res) => {
        resolve(res);
      });
    });
  } catch (err) {
    console.warn(`Direct fetch failed for ${url}, falling back to background download:`, err);
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({
        action: 'chrome_download',
        url: url,
        filename: filename
      }, () => resolve());
    });
  }
}

// Build final filename with H/P prefix prepended, supporting version numbers if multiple items
function buildPrefixedFilename(rowIndex, baseFilename, extension, isMultiple, itemIndex) {
  const state = getRowPrefixState(rowIndex);
  const cleanPref1 = state.p1Text.trim();
  const cleanPref2 = state.p2Text.trim();
  
  // Build prefix part (e.g. "H1-P1-V1-" if multiple, otherwise "H1-P1-")
  let versionPart = "";
  if (isMultiple) {
    versionPart = `V${itemIndex + 1}-`;
  }
  
  const prefix = `${cleanPref1}${state.p1Val}-${cleanPref2}${state.p2Val}-${versionPart}`;
  
  return sanitizeFilename(`${prefix}${baseFilename}`) + extension;
}

// Download all liked items in a single row
async function downloadRowLiked(row) {
  const allTiles = Array.from(row.querySelectorAll('[data-tile-id]'));
  
  // Filter duplicate tiles (keep only one per unique data-tile-id)
  const seenTileIds = new Set();
  const tiles = [];
  for (const t of allTiles) {
    const tid = t.getAttribute('data-tile-id');
    if (tid && !seenTileIds.has(tid)) {
      seenTileIds.add(tid);
      tiles.push(t);
    }
  }

  const filenameInput = row.querySelector('.flow-downloader-filename-input');
  let baseFilename = filenameInput ? filenameInput.value.trim() : "";
  if (!baseFilename) {
    const prompt = getRowPrompt(row);
    baseFilename = extractSpokenText(prompt) || "unnamed_flow";
  }
  baseFilename = sanitizeFilename(baseFilename);

  // Extract media URLs and filter duplicate URLs
  const seenUrls = new Set();
  const likedTiles = [];
  
  for (const tile of tiles) {
    if (isTileLiked(tile)) {
      const videoEl = tile.querySelector('video');
      const imgEl = tile.querySelector('img[alt="Generated image"]') || tile.querySelector('img');
      const mediaUrl = videoEl ? (videoEl.currentSrc || videoEl.src) : (imgEl ? imgEl.src : null);
      const type = videoEl ? 'video' : (imgEl ? 'image' : 'unknown');

      if (mediaUrl && !seenUrls.has(mediaUrl)) {
        seenUrls.add(mediaUrl);
        likedTiles.push({ tile, url: mediaUrl, type });
      }
    }
  }

  if (likedTiles.length === 0) {
    alert("No liked videos or images found in this row!");
    return;
  }

  const btn = row.querySelector('.flow-downloader-row-btn');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i class="google-symbols">autorenew</i>`;
  }

  const rowIndex = row.getAttribute('data-index');
  const isMultiple = likedTiles.length > 1;

  try {
    for (let i = 0; i < likedTiles.length; i++) {
      const item = likedTiles[i];
      const extension = item.type === 'video' ? '.mp4' : '.png';
      
      // Build prefixed filename (adds V1/V2 if multiple)
      const finalFilename = buildPrefixedFilename(rowIndex, baseFilename, extension, isMultiple, i);

      await downloadMediaItem(item.url, finalFilename);
    }
  } catch (err) {
    console.error("Row download failed:", err);
    alert("Download failed: " + err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `<i class="google-symbols">download</i>`;
    }
  }
}

// Injects the custom prefix buttons, text box & download button into the rows
function injectExtension() {
  const rows = Array.from(document.querySelectorAll('div[data-index]'));
  if (rows.length === 0) return;

  for (const row of rows) {
    const prompt = getRowPrompt(row);
    const spokenText = extractSpokenText(prompt);
    const rowIndex = row.getAttribute('data-index');
    const state = getRowPrefixState(rowIndex);

    // Target the specific div: <div data-allow-text-selection="true" class="sc-6a685a4c-2 eAwLBE">
    const targetContainer = row.querySelector('[data-allow-text-selection="true"]');
    if (!targetContainer) continue;

    const currentKey = `row:${rowIndex}:${prompt ? prompt.substring(0, 30) : ""}`;
    const existingExtension = targetContainer.querySelector('.flow-downloader-row-extension');

    if (existingExtension) {
      const boundKey = existingExtension.getAttribute('data-flow-key');
      if (boundKey === currentKey) {
        continue;
      } else {
        existingExtension.remove();
      }
    }

    const extensionEl = document.createElement('div');
    extensionEl.className = 'flow-downloader-row-extension';
    extensionEl.setAttribute('data-flow-key', currentKey);

    // Row 1: Prefix Controls
    const rowTop = document.createElement('div');
    rowTop.className = 'flow-row-top';

    // Prefix 1 Control (H Button)
    const pref1Control = document.createElement('div');
    pref1Control.className = 'flow-prefix-control';
    
    const pref1Input = document.createElement('input');
    pref1Input.type = 'text';
    pref1Input.className = 'flow-prefix-input';
    pref1Input.value = state.p1Text;
    pref1Input.addEventListener('input', (e) => {
      state.p1Text = e.target.value;
    });

    const pref1Dec = document.createElement('button');
    pref1Dec.className = 'flow-counter-btn';
    pref1Dec.textContent = '-';
    pref1Dec.addEventListener('click', (e) => {
      const step = e.shiftKey ? 5 : 1;
      state.p1Val = Math.max(0, state.p1Val - step);
      pref1Num.textContent = state.p1Val;
    });

    const pref1Num = document.createElement('span');
    pref1Num.className = 'flow-prefix-number';
    pref1Num.textContent = state.p1Val;

    const pref1Inc = document.createElement('button');
    pref1Inc.className = 'flow-counter-btn';
    pref1Inc.textContent = '+';
    pref1Inc.addEventListener('click', (e) => {
      const step = e.shiftKey ? 5 : 1;
      state.p1Val += step;
      pref1Num.textContent = state.p1Val;
    });

    pref1Control.appendChild(pref1Input);
    pref1Control.appendChild(pref1Dec);
    pref1Control.appendChild(pref1Num);
    pref1Control.appendChild(pref1Inc);

    // Prefix 2 Control (P Button)
    const pref2Control = document.createElement('div');
    pref2Control.className = 'flow-prefix-control';
    
    const pref2Input = document.createElement('input');
    pref2Input.type = 'text';
    pref2Input.className = 'flow-prefix-input';
    pref2Input.value = state.p2Text;
    pref2Input.addEventListener('input', (e) => {
      state.p2Text = e.target.value;
    });

    const pref2Dec = document.createElement('button');
    pref2Dec.className = 'flow-counter-btn';
    pref2Dec.textContent = '-';
    pref2Dec.addEventListener('click', (e) => {
      const step = e.shiftKey ? 5 : 1;
      state.p2Val = Math.max(0, state.p2Val - step);
      pref2Num.textContent = state.p2Val;
    });

    const pref2Num = document.createElement('span');
    pref2Num.className = 'flow-prefix-number';
    pref2Num.textContent = state.p2Val;

    const pref2Inc = document.createElement('button');
    pref2Inc.className = 'flow-counter-btn';
    pref2Inc.textContent = '+';
    pref2Inc.addEventListener('click', (e) => {
      const step = e.shiftKey ? 5 : 1;
      state.p2Val += step;
      pref2Num.textContent = state.p2Val;
    });

    pref2Control.appendChild(pref2Input);
    pref2Control.appendChild(pref2Dec);
    pref2Control.appendChild(pref2Num);
    pref2Control.appendChild(pref2Inc);

    rowTop.appendChild(pref1Control);
    rowTop.appendChild(pref2Control);

    // Row 2: Name Input & Download Button
    const rowBottom = document.createElement('div');
    rowBottom.className = 'flow-row-bottom';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'flow-downloader-filename-input';
    input.placeholder = "Type custom filename...";
    input.value = spokenText || "";

    const downloadBtn = document.createElement('button');
    downloadBtn.className = 'flow-downloader-row-btn';
    downloadBtn.innerHTML = `<i class="google-symbols">download</i>`;
    downloadBtn.title = "Download Liked";
    downloadBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      downloadRowLiked(row);
    });

    rowBottom.appendChild(input);
    rowBottom.appendChild(downloadBtn);

    extensionEl.appendChild(rowTop);
    extensionEl.appendChild(rowBottom);
    targetContainer.appendChild(extensionEl);
  }
}

// Scans the entire project page by scrolling to download all liked items
async function runDownloadAllLikedSweep() {
  console.log("[Flow Downloader] Starting liked items sweep...");
  
  const scroller = document.querySelector('[data-testid="virtuoso-scroller"]') || document.documentElement;
  
  // Scroll to top
  if (scroller) {
    if (scroller === document.documentElement) window.scrollTo(0, 0);
    else scroller.scrollTop = 0;
  }
  await new Promise(r => setTimeout(r, 1200));

  const downloadedIds = new Set();
  const downloadedUrls = new Set();
  let scrolledBottom = false;
  let lastScrollTop = -1;
  let sweepIteration = 0;

  while (!scrolledBottom && sweepIteration < 60) {
    sweepIteration++;
    
    const rows = Array.from(document.querySelectorAll('div[data-index]'));
    const itemsToDownload = [];

    for (const row of rows) {
      const index = parseInt(row.getAttribute('data-index'), 10);
      if (isNaN(index)) continue;

      const allTiles = Array.from(row.querySelectorAll('[data-tile-id]'));
      
      // Filter duplicate tiles
      const seenTileIds = new Set();
      const tiles = [];
      for (const t of allTiles) {
        const tid = t.getAttribute('data-tile-id');
        if (tid && !seenTileIds.has(tid)) {
          seenTileIds.add(tid);
          tiles.push(t);
        }
      }

      const filenameInput = row.querySelector('.flow-downloader-filename-input');
      let baseFilename = filenameInput ? filenameInput.value.trim() : "";
      if (!baseFilename) {
        const prompt = getRowPrompt(row);
        baseFilename = extractSpokenText(prompt) || `flow_item_${index}`;
      }
      baseFilename = sanitizeFilename(baseFilename);

      // Find liked tiles that haven't been downloaded by tileId or URL
      const likedTiles = [];
      for (const tile of tiles) {
        const tileId = tile.getAttribute('data-tile-id');
        if (isTileLiked(tile) && tileId && !downloadedIds.has(tileId)) {
          const videoEl = tile.querySelector('video');
          const imgEl = tile.querySelector('img[alt="Generated image"]') || tile.querySelector('img');
          const mediaUrl = videoEl ? (videoEl.currentSrc || videoEl.src) : (imgEl ? imgEl.src : null);
          const type = videoEl ? 'video' : (imgEl ? 'image' : 'unknown');

          if (mediaUrl && !downloadedUrls.has(mediaUrl)) {
            likedTiles.push({ tileId, url: mediaUrl, type });
          }
        }
      }

      if (likedTiles.length > 0) {
        const rowIndex = row.getAttribute('data-index');
        const isMultiple = likedTiles.length > 1;
        for (let i = 0; i < likedTiles.length; i++) {
          const item = likedTiles[i];
          const extension = item.type === 'video' ? '.mp4' : '.png';
          
          // Build prefixed filename (adds V1/V2 if multiple)
          const finalFilename = buildPrefixedFilename(rowIndex, baseFilename, extension, isMultiple, i);

          itemsToDownload.push({ tileId: item.tileId, url: item.url, filename: finalFilename });
          downloadedIds.add(item.tileId);
          downloadedUrls.add(item.url);
        }
      }
    }

    for (const item of itemsToDownload) {
      chrome.runtime.sendMessage({
        action: 'progress_update',
        status: `Downloading: ${item.filename}`,
        downloaded: downloadedIds.size
      });

      try {
        await downloadMediaItem(item.url, item.filename);
      } catch (err) {
        console.error(`Failed to download ${item.filename}:`, err);
      }
    }

    let nextScrollTop = lastScrollTop;
    if (scroller) {
      if (scroller === document.documentElement) {
        window.scrollBy(0, 600);
        nextScrollTop = window.scrollY;
      } else {
        scroller.scrollTop += 600;
        nextScrollTop = scroller.scrollTop;
      }
      await new Promise(r => setTimeout(r, 1200));
    }

    if (nextScrollTop === lastScrollTop || nextScrollTop === 0) {
      scrolledBottom = true;
    }
    lastScrollTop = nextScrollTop;
  }

  chrome.runtime.sendMessage({
    action: 'sweep_finished',
    totalDownloaded: downloadedIds.size
  });
}

// Setup periodic scanning and runtime message listener
setInterval(injectExtension, 1000);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'get_liked_count') {
    const rows = Array.from(document.querySelectorAll('div[data-index]'));
    let likedCount = 0;
    const countedIds = new Set();
    const countedUrls = new Set();

    for (const row of rows) {
      const tiles = Array.from(row.querySelectorAll('[data-tile-id]'));
      for (const tile of tiles) {
        if (isTileLiked(tile)) {
          const tileId = tile.getAttribute('data-tile-id');
          const videoEl = tile.querySelector('video');
          const imgEl = tile.querySelector('img[alt="Generated image"]') || tile.querySelector('img');
          const mediaUrl = videoEl ? (videoEl.currentSrc || videoEl.src) : (imgEl ? imgEl.src : null);
          
          if (tileId && mediaUrl && !countedIds.has(tileId) && !countedUrls.has(mediaUrl)) {
            countedIds.add(tileId);
            countedUrls.add(mediaUrl);
            likedCount++;
          }
        }
      }
    }
    sendResponse({ count: likedCount });
  } else if (message.action === 'start_sweep') {
    runDownloadAllLikedSweep().catch(err => {
      console.error("Sweep failed:", err);
      chrome.runtime.sendMessage({
        action: 'sweep_finished',
        error: err.message
      });
    });
    sendResponse({ started: true });
  }
  return true;
});
