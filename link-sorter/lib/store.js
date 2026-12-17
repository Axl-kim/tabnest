import { aiState, classify, normalize } from "./classify.js";

// folders: { id, name, desc, auto }
// items:   { id, url, title, folderId, by, createdAt }
//   by: pending(분류 전) | ai | learned | rule(나중에 AI로 다시 볼 수 있음) | ask(choices 중 사용자가 고를 차례) | user | import
//   excerpt: 본문 읽기를 켰을 때만 있는 페이지 앞부분

export async function load() {
  return { folders: [], items: [], ...(await chrome.storage.local.get(["folders", "items"])) };
}

const PRIVATE_HOSTS = ["mail.google.com", "docs.google.com", "drive.google.com", "mail.naver.com", "mail.daum.net", "mail.kakao.com", "outlook.com", "outlook.live.com", "outlook.office.com", "sharepoint.com", "notion.so", "slack.com", "atlassian.net", "web.whatsapp.com"];
const DEFAULTS = { theme: "system", openIn: "new", sort: "name", autoCreate: true, readPage: false, readHint: true, privateHosts: PRIVATE_HOSTS.join("\n"), geminiKey: "" };

export async function loadSettings() {
  return { ...DEFAULTS, ...(await chrome.storage.local.get("settings")).settings };
}

export const saveSettings = (change) => navigator.locks.request("settings", async () =>
  chrome.storage.local.set({ settings: { ...(await loadSettings()), ...change } }));

// 패널과 서비스 워커가 동시에 쓸 수 있어 잠금을 잡고 읽고-고치고-쓴다
export function update(change) {
  return navigator.locks.request("store", async () => {
    const data = await load();
    const result = change(data);
    await chrome.storage.local.set({ folders: data.folders, items: data.items });
    return result;
  });
}

export const canSave = (url) => /^https?:\/\//i.test(url ?? "");

export function cleanUrl(raw) {
  const url = new URL(raw);
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_.+|fbclid|gclid|igshid)$/i.test(key)) url.searchParams.delete(key);
  }
  if (!/^#(\/|!)/.test(url.hash)) url.hash = ""; // "#/..." 는 실제 페이지 주소일 수 있어 남긴다
  return url.href;
}

const newItem = (url, title, folderId, by, createdAt = Date.now()) =>
  ({ id: crypto.randomUUID(), url, title: title?.trim() || url, folderId, by, createdAt });

export function savePage({ url, title }, excerpt = "") {
  if (!canSave(url)) throw new Error("이 페이지는 저장할 수 없습니다.");
  const clean = cleanUrl(url);
  return update((data) => {
    const existing = data.items.find((i) => i.url === clean);
    if (existing) return { item: existing, duplicate: true };
    const item = newItem(clean, title, null, "pending");
    if (excerpt) item.excerpt = excerpt;
    data.items.push(item);
    return { item, duplicate: false };
  });
}

const findFolder = (data, name) => data.folders.find((f) => normalize(f.name) === normalize(name));

export function ensureFolder(data, name, extra = {}) {
  const found = findFolder(data, name);
  if (found) return found;
  const folder = { id: crypto.randomUUID(), name: name.trim().replace(/\s+/g, " "), desc: "", auto: false, ...extra };
  data.folders.push(folder);
  return folder;
}

export function saveFolder(id, name, desc) {
  return update((data) => {
    if (!name.trim()) throw new Error("폴더 이름을 입력하세요.");
    const same = findFolder(data, name);
    if (same && same.id !== id) throw new Error("같은 이름의 폴더가 있습니다.");
    const folder = data.folders.find((f) => f.id === id) ?? ensureFolder(data, name);
    Object.assign(folder, { name: name.trim().replace(/\s+/g, " "), desc: desc.trim(), auto: false });
    return folder;
  });
}

export function removeFolder(id) {
  return update((data) => {
    data.folders = data.folders.filter((f) => f.id !== id);
    // by를 user로 두어 자동 분류가 곧바로 다시 옮기지 않게 한다
    for (const i of data.items) if (i.folderId === id) Object.assign(i, { folderId: null, by: "user" });
  });
}

export function moveItem(id, folderId) {
  return update((data) => {
    const item = data.items.find((i) => i.id === id);
    if (item) Object.assign(item, { folderId, by: "user" });
    dropEmptyAuto(data);
  });
}

// 애매한 링크의 폴더를 사용자가 골랐다
export function chooseFolder(id, choice) {
  return update((data) => {
    const item = data.items.find((i) => i.id === id);
    if (!item) return;
    const folder = data.folders.find((f) => f.id === choice.folderId) ?? ensureFolder(data, choice.name, { auto: true });
    Object.assign(item, { folderId: folder.id, by: "user" });
    delete item.choices;
    return folder;
  });
}

export function removeItem(id) {
  return update((data) => {
    const at = data.items.findIndex((i) => i.id === id);
    return at < 0 ? null : data.items.splice(at, 1)[0];
  });
}

export const restoreItem = (item) => update((data) => {
  if (data.items.some((i) => i.url === item.url)) return;
  const folderId = data.folders.some((f) => f.id === item.folderId) ? item.folderId : null;
  data.items.push({ ...item, folderId });
});

// 링크와 폴더를 모두 지운다. 설정은 남긴다.
export const clearAll = () => update((data) => { data.folders = []; data.items = []; });

export const retryUnsorted = () => update((data) => {
  for (const i of data.items) if (!i.folderId) i.by = "pending";
});

function dropEmptyAuto(data) {
  const used = new Set(data.items.map((i) => i.folderId));
  data.folders = data.folders.filter((f) => !f.auto || used.has(f.id));
}

// Chrome 북마크 트리를 보관함에 합친다. 폴더에 든 것은 그대로, 밖에 있던 것은 자동 분류 대상이 된다.
export function importTree(tree) {
  return update((data) => {
    const urls = new Set(data.items.map((i) => i.url));
    let added = 0;
    const walk = (node, path) => {
      for (const child of node.children ?? []) {
        if (child.children) walk(child, [...path, child.title.trim() || "이름 없음"]);
        else if (canSave(child.url)) {
          const url = cleanUrl(child.url);
          if (urls.has(url)) continue;
          urls.add(url);
          const folder = path.length ? ensureFolder(data, path.join(" / ")) : null;
          data.items.push(newItem(url, child.title, folder?.id ?? null, folder ? "import" : "pending", child.dateAdded));
          added++;
        }
      }
    };
    // 최상위(북마크바, 기타 북마크 등)는 폴더로 치지 않는다
    for (const root of tree[0]?.children ?? []) walk(root, []);
    return added;
  });
}

const escape = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// 모든 브라우저의 "북마크 가져오기"에서 읽을 수 있는 형식
export function exportHtml({ folders, items }) {
  const links = (id) => items.filter((i) => i.folderId === id)
    .map((i) => `<DT><A HREF="${escape(i.url)}" ADD_DATE="${Math.floor(i.createdAt / 1000)}">${escape(i.title)}</A>`).join("\n");
  return `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
${folders.map((f) => `<DT><H3>${escape(f.name)}</H3>\n<DL><p>\n${links(f.id)}\n</DL><p>`).join("\n")}
${links(null)}
</DL><p>
`;
}

// 분류 대기열을 비운다. 잠금 덕분에 패널과 서비스 워커 중 한쪽만 돈다.
export function processPending() {
  return navigator.locks.request("classify", async () => {
    const tried = new Set();
    const nano = (await aiState()) === "available";
    let geminiFailed = false; // 키가 틀렸거나 한도를 넘었으면 이번에는 다시 부르지 않는다
    for (;;) {
      const data = await load();
      const { autoCreate, geminiKey } = await loadSettings();
      const useAI = nano || (geminiKey && !geminiFailed);
      const item = data.items.find((i) => !tried.has(i.id) && (i.by === "pending" || (useAI && i.by === "rule")));
      if (!item) return;
      tried.add(item.id);
      const { option, choices, by } = await classify(data.folders, data.items, item, {
        nano, create: autoCreate, geminiKey: geminiFailed ? "" : geminiKey,
        onGeminiError: (e) => { geminiFailed = true; chrome.storage.local.set({ aiError: e.message }); },
      });
      if (geminiKey && !geminiFailed && by !== "learned") await chrome.storage.local.remove("aiError");
      await update((now) => {
        const target = now.items.find((i) => i.id === item.id);
        if (!target || target.by !== item.by) return; // 분류하는 사이 사용자가 옮기거나 지웠다
        let folderId = null;
        if (option) {
          const mine = option.folderId && now.folders.find((f) => f.id === option.folderId);
          if (option.folderId && !mine) return; // 그 사이 폴더가 지워졌다. 다음 실행 때 다시 본다.
          folderId = (mine || ensureFolder(now, option.name, { auto: true })).id;
        }
        Object.assign(target, { folderId, by });
        if (choices) target.choices = choices.map((c) => ({ folderId: c.folderId, name: c.name }));
        else delete target.choices;
        dropEmptyAuto(now);
      });
    }
  });
}
