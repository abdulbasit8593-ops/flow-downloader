// Flow Downloader - Popup Script

// Open IndexedDB
function getDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("FlowDownloaderDB", 1);
    request.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains("settings")) {
        db.createObjectStore("settings");
      }
    };
    request.onsuccess = (e) => resolve(e.target.result);
    request.onerror = (e) => reject(request.error);
  });
}

// Save Directory Handle to IndexedDB
async function saveDirectoryHandle(handle) {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("settings", "readwrite");
    const store = tx.objectStore("settings");
    store.put(handle, "directoryHandle");
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// Retrieve Directory Handle from IndexedDB
async function getDirectoryHandle() {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("settings", "readonly");
    const store = tx.objectStore("settings");
    const req = store.get("directoryHandle");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Verify or request directory permission
async function verifyPermission(handle, withPrompt = false) {
  const options = { mode: 'readwrite' };
  const queryStatus = await handle.queryPermission(options);
  if (queryStatus === 'granted') {
    return true;
  }
  if (withPrompt) {
    const requestStatus = await handle.requestPermission(options);
    return requestStatus === 'granted';
  }
  return false;
}

// Reset Download UI Button
function resetUI() {
  const downloadBtn = document.getElementById('btn-download-all');
  downloadBtn.disabled = false;
  downloadBtn.innerHTML = `<i class="material-icons">download_for_offline</i> Download All Liked`;
}

// Initialize popup elements
async function init() {
  // Load fallback subfolder from local storage
  chrome.storage.local.get(['fallbackSubfolder'], (res) => {
    if (res.fallbackSubfolder) {
      document.getElementById('input-subfolder').value = res.fallbackSubfolder;
    }
  });

  // Verify and update directory status
  try {
    const handle = await getDirectoryHandle();
    if (handle) {
      const dirPathEl = document.getElementById('directory-path');
      dirPathEl.textContent = handle.name;
      dirPathEl.classList.remove('empty');

      const isGranted = await verifyPermission(handle, false);
      if (!isGranted) {
        document.getElementById('btn-grant-permission').classList.remove('hidden');
      } else {
        document.getElementById('btn-grant-permission').classList.add('hidden');
      }
    }
  } catch (err) {
    console.error("Error reading directory handle state:", err);
  }

  // Retrieve current page's scan stats
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs[0] && tabs[0].url && tabs[0].url.includes('labs.google')) {
      chrome.tabs.sendMessage(tabs[0].id, { action: 'get_liked_count' }, (res) => {
        if (chrome.runtime.lastError) {
          document.getElementById('stat-liked-count').textContent = "-";
          return;
        }
        if (res && res.count !== undefined) {
          document.getElementById('stat-liked-count').textContent = res.count;
        }
      });
    } else {
      document.getElementById('stat-liked-count').textContent = "-";
    }
  });
}

// Choose new directory button handler
document.getElementById('btn-choose-dir').addEventListener('click', async () => {
  try {
    const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
    await saveDirectoryHandle(handle);
    
    const dirPathEl = document.getElementById('directory-path');
    dirPathEl.textContent = handle.name;
    dirPathEl.classList.remove('empty');
    
    document.getElementById('btn-grant-permission').classList.add('hidden');
  } catch (err) {
    console.warn("Directory picker dialog cancelled:", err);
  }
});

// Grant / Re-authorize permission handler
document.getElementById('btn-grant-permission').addEventListener('click', async () => {
  try {
    const handle = await getDirectoryHandle();
    if (handle) {
      const granted = await verifyPermission(handle, true);
      if (granted) {
        document.getElementById('btn-grant-permission').classList.add('hidden');
      }
    }
  } catch (err) {
    console.error("Failed to request handle permission:", err);
  }
});

// Fallback subfolder change handler
document.getElementById('input-subfolder').addEventListener('input', (e) => {
  chrome.storage.local.set({ fallbackSubfolder: e.target.value.trim() });
});

// Bulk download all liked items handler
document.getElementById('btn-download-all').addEventListener('click', async () => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs[0]) return;
    
    if (!tabs[0].url || !tabs[0].url.includes('labs.google/fx/tools/flow')) {
      alert("Please switch tab to Google Flow timeline project to download!");
      return;
    }

    const downloadBtn = document.getElementById('btn-download-all');
    downloadBtn.disabled = true;
    downloadBtn.innerHTML = `<i class="material-icons">autorenew</i> Sweeping...`;

    const progressCard = document.getElementById('progress-card');
    progressCard.classList.remove('hidden');
    document.getElementById('progress-status').textContent = "Scrolling timeline to start...";
    document.getElementById('progress-count').textContent = "0 items";
    document.getElementById('progress-bar').style.width = "0%";

    chrome.tabs.sendMessage(tabs[0].id, { action: 'start_sweep' }, (res) => {
      if (chrome.runtime.lastError) {
        alert("Failed to communicate with tab. Reload the Google Flow page and try again.");
        resetUI();
      }
    });
  });
});

// Progress update listener from content script
chrome.runtime.onMessage.addListener((message) => {
  if (message.action === 'progress_update') {
    document.getElementById('progress-status').textContent = message.status;
    document.getElementById('progress-count').textContent = `${message.downloaded} items`;
    
    const visibleCount = parseInt(document.getElementById('stat-liked-count').textContent, 10) || 1;
    const pct = Math.min(100, Math.round((message.downloaded / Math.max(visibleCount, 1)) * 100));
    document.getElementById('progress-bar').style.width = `${pct}%`;
  } else if (message.action === 'sweep_finished') {
    if (message.error) {
      document.getElementById('progress-status').textContent = `Error: ${message.error}`;
      document.getElementById('progress-bar').style.background = "#f28b82";
    } else {
      document.getElementById('progress-status').textContent = "All liked files saved successfully!";
      document.getElementById('progress-count').textContent = `Total: ${message.totalDownloaded} items`;
      document.getElementById('progress-bar').style.width = "100%";
      document.getElementById('stat-liked-count').textContent = message.totalDownloaded;
    }
    
    resetUI();
    
    setTimeout(() => {
      document.getElementById('progress-card').classList.add('hidden');
    }, 5000);
  }
});

// Run init on startup
document.addEventListener('DOMContentLoaded', init);
