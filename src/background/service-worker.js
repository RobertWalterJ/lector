// SPDX-License-Identifier: GPL-3.0-or-later
// Service worker: hotkeys, toolbar click, right-click menus, on-demand injection, message
// validation. It does no long work and holds no page text beyond passing it to the panel.
import { ACTIONS, COMMANDS, PANEL_COMMANDS, MENU_IDS, READ_MODES, FILES, EXTRACTOR_GLOBAL } from '../constants.js';
import { validateMessage, validateExtractResponse, isPanelSender } from '../shared/validate-message.js';
import { t } from '../shared/i18n.js';

const panelUrl = () => chrome.runtime.getURL(FILES.SIDEPANEL);

let requestId = 0;
/** The latest read request, kept in memory only so a panel that is still opening can pick it up. */
let pending = null;
let panelOpen = false;

// ---- Panel lifecycle (Chrome 141+ onOpened, 142+ onClosed) -----------------------------------
chrome.sidePanel.onOpened?.addListener(() => {
  panelOpen = true;
});
chrome.sidePanel.onClosed?.addListener(() => {
  panelOpen = false;
  pending = null;
});

// ---- Install: context menus and the welcome page ---------------------------------------------
chrome.runtime.onInstalled.addListener((details) => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU_IDS.SELECTION, title: t('menuReadSelection'), contexts: ['selection'] });
    chrome.contextMenus.create({ id: MENU_IDS.HERE, title: t('menuReadHere'), contexts: ['selection'] });
    chrome.contextMenus.create({ id: MENU_IDS.PAGE, title: t('menuReadPage'), contexts: ['page', 'selection', 'frame', 'link', 'image', 'video', 'audio', 'editable'] });
  });
  if (details.reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL(FILES.WELCOME) });
});

// ---- Gestures. sidePanel.open() must run synchronously inside the handler (spec 4). ----------
function openReader(tab, mode, selectionText) {
  if (!tab || tab.id === undefined || tab.windowId === undefined) return;
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  pending = { type: ACTIONS.READ_REQUEST, id: ++requestId, mode, tabId: tab.id };
  if (selectionText) pending.selectionText = selectionText.slice(0, 200000);
  const mine = pending;
  sendToPanel(pending);
  // Selected text is held in memory only long enough for the panel to collect it.
  setTimeout(() => {
    if (pending === mine) pending = null;
  }, 10000);
}

function sendToPanel(message) {
  // If the panel is not open yet this rejects; the panel then asks for the pending request.
  chrome.runtime.sendMessage(message).catch(() => {});
}

chrome.action.onClicked.addListener((tab) => openReader(tab, READ_MODES.PAGE));

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_IDS.SELECTION) openReader(tab, READ_MODES.SELECTION, info.selectionText);
  else if (info.menuItemId === MENU_IDS.HERE) openReader(tab, READ_MODES.HERE, info.selectionText);
  else if (info.menuItemId === MENU_IDS.PAGE) openReader(tab, READ_MODES.PAGE);
});

chrome.commands.onCommand.addListener((command, tab) => {
  switch (command) {
    case COMMANDS.READ_PAGE:
      return openReader(tab, READ_MODES.PAGE);
    case COMMANDS.READ_SELECTION:
      return openReader(tab, READ_MODES.SELECTION);
    case COMMANDS.READ_HERE:
      return openReader(tab, READ_MODES.HERE);
    default:
      if (PANEL_COMMANDS.includes(command)) {
        if (tab?.windowId !== undefined && command === COMMANDS.PLAY_PAUSE && !panelOpen) {
          chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
        }
        sendToPanel({ type: ACTIONS.COMMAND, name: command });
      }
  }
});

// ---- Extraction ------------------------------------------------------------------------------
async function extract(tabId, mode, selectionText) {
  // Selected text from the right-click menu works even where nothing can be injected
  // (Chrome's built-in PDF viewer, for example).
  if (mode === READ_MODES.SELECTION && selectionText) {
    const lines = selectionText.split(/\n+/).map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
    if (lines.length) {
      return { ok: true, selectionOnly: true, title: '', source: '', blocks: lines.map((text, id) => ({ id, type: 'paragraph', text })) };
    }
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: [FILES.EXTRACTOR] });
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId },
      func: (name, m) => globalThis[name]?.(m),
      args: [EXTRACTOR_GLOBAL, mode],
    });
    // Remove the entry point again so nothing lingers on the page.
    chrome.scripting.executeScript({ target: { tabId }, func: (name) => { delete globalThis[name]; }, args: [EXTRACTOR_GLOBAL] }).catch(() => {});
    const checked = validateExtractResponse(injection?.result);
    return checked.ok ? checked.value : { ok: false, code: 'unreadable-page' };
  } catch {
    return { ok: false, code: 'inject-failed' };
  }
}

// ---- Messages from the panel -----------------------------------------------------------------
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isPanelSender(sender, chrome.runtime.id, panelUrl())) return false;
  const checked = validateMessage(message);
  if (!checked.ok) return false;
  const msg = checked.value;

  if (msg.type === ACTIONS.PANEL_READY) {
    panelOpen = true;
    sendResponse({ pending });
    pending = null;
    return false;
  }
  if (msg.type === ACTIONS.EXTRACT) {
    extract(msg.tabId, msg.mode, msg.selectionText).then(sendResponse);
    return true; // async response
  }
  return false;
});
