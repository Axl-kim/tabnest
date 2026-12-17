import { readExcerpt } from "./lib/page.js";
import { loadSettings, processPending, savePage } from "./lib/store.js";
import { organizeTabs, skipTab } from "./lib/tabs.js";

// API 키가 든 저장소를 페이지에 끼워 넣은 코드가 읽지 못하게 한다
chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }).catch(console.error);
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "save-page", title: "이 페이지를 링크 정리함에 저장", contexts: ["page"] });
  });
});

async function badge(text, color, tabId) {
  await chrome.action.setBadgeBackgroundColor({ color, tabId });
  await chrome.action.setBadgeText({ text, tabId });
  setTimeout(() => chrome.action.setBadgeText({ text: "", tabId }).catch(() => {}), 2000);
}

async function saveTab(tab) {
  if (!tab) return;
  try {
    await savePage(tab, await readExcerpt(tab, await loadSettings()));
    await badge("✓", "#087443", tab.id);
  } catch (e) {
    console.warn(e);
    await badge("!", "#b42318", tab.id);
    return;
  }
  await processPending();
}

chrome.commands.onCommand.addListener((command, tab) => { if (command === "save-page") saveTab(tab); });
chrome.contextMenus.onClicked.addListener((info, tab) => { if (info.menuItemId === "save-page") saveTab(tab); });
chrome.runtime.onStartup.addListener(() => processPending());

// 탭이 바뀌고 잠깐 조용해지면 그 창을 정리한다. 여러 탭을 한꺼번에 열 때 한 번만 묻기 위해서다.
const QUIET = 3000;
const timers = new Map();
function organizeSoon(windowId) {
  clearTimeout(timers.get(windowId));
  timers.set(windowId, setTimeout(async () => {
    timers.delete(windowId);
    try {
      if ((await chrome.windows.get(windowId)).type === "normal") await organizeTabs(windowId, { auto: true });
    } catch (e) { console.warn("탭 자동 정리 실패", e); }
  }, QUIET));
}
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (change.groupId === -1) skipTab(id);
  if (change.status === "complete" || change.title) organizeSoon(tab.windowId);
});
chrome.storage.onChanged.addListener(async (change, area) => {
  if (area !== "local" || !change.settings?.newValue?.autoGroup || change.settings.oldValue?.autoGroup !== false) return;
  for (const w of await chrome.windows.getAll()) organizeSoon(w.id); // 자동 정리를 다시 켰다
});
