import { canSave, cleanUrl, load, newItem, uniqueName, update } from "./store.js";
import { normalize } from "./classify.js";

// 확장의 폴더와 링크는 "초안"이다. commit을 부를 때만 실제 Chrome 북마크가 바뀐다.
//   folder.bookmarkId  실제 북마크 폴더 (없으면 적용할 때 새로 만든다)
//   item.bookmarkId    실제 북마크 (없으면 적용할 때 새로 추가한다)
//   item.base          실제 북마크가 지금 들어 있는 폴더. folderId와 다르면 옮길 예정이다.
//   item.removed       적용할 때 지울 예정
export const BOOKMARKS = { permissions: ["bookmarks"] };
export const isLinked = () => chrome.permissions.contains(BOOKMARKS);

// 회사가 관리하는 북마크는 바꿀 수 없어 뺀다
function flatten(tree) {
  const folders = [], links = [], nodes = new Map();
  for (const root of (tree[0]?.children ?? []).filter((r) => !r.unmodifiable && r.folderType !== "managed")) {
    nodes.set(root.id, { ...root, root });
    const walk = (node, path) => {
      for (const child of node.children ?? []) {
        if (child.unmodifiable) continue;
        nodes.set(child.id, { ...child, root });
        const parentId = node === root ? null : node.id;
        if (child.children) {
          const names = [...path, child.title.trim() || "이름 없음"];
          folders.push({ id: child.id, name: names.join(" / "), root });
          walk(child, names);
        } else if (canSave(child.url)) links.push({ id: child.id, parentId, title: child.title, url: child.url, dateAdded: child.dateAdded, root });
      }
    };
    walk(root, []);
  }
  return { folders, links, nodes, roots: [...nodes.values()].filter((n) => n.root.id === n.id) };
}

// 실제 북마크의 지금 모습을 초안에 맞춘다. 사용자가 초안에서 바꾼 것은 지킨다.
async function pullNow() {
  const chromeNow = flatten(await chrome.bookmarks.getTree());
  await update((data) => {
    const live = new Set(chromeNow.folders.map((f) => f.id));
    for (const f of data.folders) if (f.bookmarkId && !live.has(f.bookmarkId)) delete f.bookmarkId, f.gone = true;
    const byMark = new Map(data.folders.filter((f) => f.bookmarkId).map((f) => [f.bookmarkId, f]));
    for (const c of chromeNow.folders) {
      let f = byMark.get(c.id) ?? data.folders.find((d) => !d.bookmarkId && normalize(d.name) === normalize(c.name));
      if (!f) data.folders.push(f = { id: crypto.randomUUID(), name: "", desc: "", auto: false });
      byMark.set(c.id, f);
      f.name = uniqueName(data, c.name, f, c.root.title);
      Object.assign(f, { bookmarkId: c.id, auto: false });
      delete f.gone;
    }

    const items = new Map(data.items.filter((i) => i.bookmarkId).map((i) => [i.bookmarkId, i]));
    const staged = new Map(data.items.filter((i) => !i.bookmarkId).map((i) => [cleanUrl(i.url), i]));
    for (const c of chromeNow.links) {
      const base = c.parentId ? byMark.get(c.parentId).id : null;
      let i = items.get(c.id);
      if (!i && (i = staged.get(cleanUrl(c.url)))) {
        staged.delete(cleanUrl(c.url));
        Object.assign(i, { bookmarkId: c.id, folderId: i.folderId ?? base });
      } else if (!i) data.items.push(i = newItem(c.url, c.title, base, "import", c.dateAdded));
      else if (i.folderId === i.base) i.folderId = base; // 초안에서 바꾸지 않았으니 실제 위치를 따른다
      Object.assign(i, { bookmarkId: c.id, base, url: c.url, title: c.title || c.url, root: c.root.title });
    }
    const alive = new Set(chromeNow.links.map((c) => c.id));
    data.items = data.items.filter((i) => !i.bookmarkId || alive.has(i.bookmarkId));
    const used = new Set(data.items.map((i) => i.folderId));
    data.folders = data.folders.filter((f) => !f.gone || used.has(f.id));
    for (const f of data.folders) delete f.gone;
  });
  return chromeNow;
}

const locked = (fn) => (...args) => navigator.locks.request("bookmarks", () => fn(...args));
export const pull = locked(pullNow);

// AI에게 맡길 북마크를 고른다. all이면 이미 폴더에 든 것도 다시 본다(직접 옮긴 것은 뺀다).
export const organize = (all) => update((data) => {
  let count = 0;
  for (const i of data.items) {
    if (i.removed || i.by === "ask" || (all ? i.by === "user" && i.folderId : i.folderId)) continue;
    i.by = "pending";
    count++;
  }
  return count;
});

export const stopOrganize = () => update((data) => {
  for (const i of data.items) if (i.by === "pending") i.by = i.bookmarkId ? "import" : "user";
});

// 실제 북마크와 초안의 차이
export function changes({ folders, items }) {
  const name = new Map(folders.map((f) => [f.id, f]));
  const list = [];
  for (const i of items) {
    if (i.by === "pending" || i.by === "ask") { if (!i.removed) continue; }
    const folder = name.get(i.folderId);
    const row = { id: i.id, title: i.title, url: i.url, to: folder?.name ?? null, isNew: !!folder && !folder.bookmarkId, from: i.bookmarkId ? name.get(i.base)?.name ?? i.root : null };
    if (i.removed) list.push({ ...row, type: "remove" });
    else if (!i.bookmarkId) list.push({ ...row, type: "add" });
    else if (i.folderId !== i.base) list.push({ ...row, type: "move" });
  }
  return list;
}

// 고른 변경만 실제 북마크에 적용한다. 되돌릴 수 있게 원래 위치를 먼저 적어 둔다.
export const commit = locked(async (ids) => {
  const chromeNow = await pullNow();
  const data = await load();
  const wanted = changes(data).filter((c) => ids.has(c.id));
  const items = new Map(data.items.map((i) => [i.id, i]));
  const folders = new Map(data.folders.map((f) => [f.id, f]));
  const nodeOf = (item) => chromeNow.nodes.get(item.bookmarkId);
  const log = { moves: [], removed: [], added: [], folders: [] };
  for (const c of wanted) {
    const node = nodeOf(items.get(c.id));
    if (c.type === "move") log.moves.push({ id: node.id, parentId: node.parentId, index: node.index });
    if (c.type === "remove") log.removed.push({ parentId: node.parentId, index: node.index, title: node.title, url: node.url });
  }
  await chrome.storage.local.set({ lastCommit: log });

  const other = (syncing) => chromeNow.roots.find((r) => r.folderType === "other" && r.syncing === syncing) ?? chromeNow.roots.find((r) => r.folderType === "other") ?? chromeNow.roots.at(-1);
  const defaultRoot = other(chromeNow.roots.some((r) => r.syncing)); // 동기화되는 북마크가 있으면 그쪽에 넣는다
  // 새 폴더는 안에 들어갈 북마크가 있던 곳에 만든다. 북마크바에 있던 것이 하나라도 있으면 북마크바에 둔다.
  const rootFor = (folderId) => {
    const roots = wanted.filter((c) => c.type === "move" && items.get(c.id).folderId === folderId).map((c) => nodeOf(items.get(c.id)).root);
    return roots.find((r) => r.folderType === "bookmarks-bar") ?? roots[0] ?? defaultRoot;
  };
  const target = async (item) => {
    const folder = folders.get(item.folderId);
    if (!folder) return (nodeOf(item)?.root ?? defaultRoot).id;
    if (!folder.bookmarkId) {
      const made = await chrome.bookmarks.create({ parentId: rootFor(folder.id).id, title: folder.name });
      folder.bookmarkId = made.id;
      log.folders.push(made.id);
    }
    return folder.bookmarkId;
  };

  let done = 0;
  const failed = [];
  const links = new Map(); // 새로 만든 북마크를 초안의 링크와 잇는다
  for (const c of wanted) {
    const item = items.get(c.id);
    try {
      if (c.type === "remove") await chrome.bookmarks.remove(item.bookmarkId);
      else if (c.type === "move") await chrome.bookmarks.move(item.bookmarkId, { parentId: await target(item) });
      else {
        const made = await chrome.bookmarks.create({ parentId: await target(item), title: item.title, url: item.url });
        log.added.push({ id: made.id, item: item.id });
        links.set(item.id, made.id);
      }
      done++;
    } catch (e) { console.warn("북마크 적용 실패", c, e); failed.push(c.title); }
  }
  await chrome.storage.local.set({ lastCommit: { ...log, count: done } });
  await update((now) => {
    for (const f of now.folders) f.bookmarkId ??= folders.get(f.id)?.bookmarkId;
    for (const i of now.items) if (links.has(i.id)) i.bookmarkId = links.get(i.id);
  });
  await pullNow();
  return { done, failed };
});

export const lastCommit = async () => (await chrome.storage.local.get("lastCommit")).lastCommit ?? null;

// 마지막 적용을 되돌린다. 지웠던 북마크는 새로 만들기 때문에 추가한 날짜는 오늘이 된다.
export const undoCommit = locked(async () => {
  const log = await lastCommit();
  if (!log) return 0;
  let failed = 0;
  const attempt = async (fn) => { try { await fn(); } catch (e) { console.warn("되돌리기 실패", e); failed++; } };
  // 초안의 링크는 남겨 두고 실제 북마크에서만 뺀다
  const added = new Map(log.added.map((a) => [a.item, a.id]));
  await update((data) => { for (const i of data.items) if (added.get(i.id) === i.bookmarkId && i.bookmarkId) { delete i.bookmarkId; delete i.base; } });
  for (const a of log.added) await attempt(() => chrome.bookmarks.remove(a.id));
  // 앞자리부터 되돌려야 원래 순서가 나온다
  const back = [...log.moves.map((m) => ({ ...m, kind: "move" })), ...log.removed.map((r) => ({ ...r, kind: "create" }))].sort((a, b) => a.index - b.index);
  for (const b of back) {
    await attempt(() => b.kind === "move"
      ? chrome.bookmarks.move(b.id, { parentId: b.parentId, index: b.index })
      : chrome.bookmarks.create({ parentId: b.parentId, index: b.index, title: b.title, url: b.url }));
  }
  for (const id of log.folders) {
    if (!(await chrome.bookmarks.getChildren(id).catch(() => [1])).length) await attempt(() => chrome.bookmarks.remove(id));
  }
  await chrome.storage.local.remove("lastCommit");
  await pullNow();
  return failed;
});

// 실제 북마크에 대한 초안만 버린다. 새로 저장한 링크는 남긴다.
export const discard = () => update((data) => {
  for (const i of data.items) {
    if (!i.bookmarkId) continue;
    if (i.folderId !== i.base || i.removed || i.by === "pending" || i.by === "ask") i.by = "import";
    i.folderId = i.base;
    delete i.removed;
    delete i.choices;
  }
  const used = new Set(data.items.map((i) => i.folderId));
  data.folders = data.folders.filter((f) => !f.auto || used.has(f.id));
});
