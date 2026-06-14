// Flow Downloader - Background Script

console.log("[Flow Downloader] Service worker initialized.");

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

// Retrieve Directory Handle from IndexedDB
async function getDirectoryHandle() {
  try {
    const db = await getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("settings", "readonly");
      const store = tx.objectStore("settings");
      const req = store.get("directoryHandle");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.error("IndexedDB error:", err);
    return null;
  }
}

// Verify Handle Permission (readwrite) without prompting
async function verifyPermission(handle) {
  try {
    const status = await handle.queryPermission({ mode: 'readwrite' });
    return status === 'granted';
  } catch (err) {
    return false;
  }
}

// Get Fallback Subfolder setting
async function getFallbackSubfolder() {
  return new Promise((resolve) => {
    chrome.storage.local.get(['fallbackSubfolder'], (res) => {
      resolve(res.fallbackSubfolder || "flow-downloader");
    });
  });
}

// Triggers standard chrome downloads API
function triggerChromeDownload(url, filename, subfolder, sendResponse) {
  const finalPath = subfolder ? `${subfolder}/${filename}` : filename;
  chrome.downloads.download({
    url: url,
    filename: finalPath,
    conflictAction: 'uniquify'
  }, (downloadId) => {
    if (chrome.runtime.lastError) {
      sendResponse({ success: false, error: chrome.runtime.lastError.message });
    } else {
      sendResponse({ success: true, downloadId, fallback: true });
    }
  });
}

// Listener for content/popup actions
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'save_file') {
    const { filename, base64Data, url } = message;
    
    getDirectoryHandle().then(async (handle) => {
      const subfolder = await getFallbackSubfolder();
      
      if (handle && (await verifyPermission(handle))) {
        try {
          const fileHandle = await handle.getFileHandle(filename, { create: true });
          const writable = await fileHandle.createWritable();
          const buffer = Uint8Array.from(atob(base64Data), c => c.charCodeAt(0));
          await writable.write(buffer);
          await writable.close();
          
          sendResponse({ success: true });
        } catch (err) {
          console.warn("Writing to directory handle failed, falling back to chrome downloads:", err);
          triggerChromeDownload(url, filename, subfolder, sendResponse);
        }
      } else {
        console.log("No valid directory handle or permission expired. Using chrome.downloads fallback.");
        triggerChromeDownload(url, filename, subfolder, sendResponse);
      }
    }).catch((err) => {
      console.error("Error reading directory handle:", err);
      getFallbackSubfolder().then((subfolder) => {
        triggerChromeDownload(url, filename, subfolder, sendResponse);
      });
    });

    return true; // Keep message channel open for async response
  }

  if (message.action === 'chrome_download') {
    getFallbackSubfolder().then((subfolder) => {
      triggerChromeDownload(message.url, message.filename, subfolder, sendResponse);
    });
    return true;
  }
});
