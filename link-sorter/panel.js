import { NANO_OPTIONS, aiState, hostOf, normalize } from "./lib/classify.js";
import { PRESETS } from "./lib/presets.js";
import { checkKey } from "./lib/gemini.js";
import { PAGE_ACCESS, readExcerpt } from "./lib/page.js";
import * as marks from "./lib/bookmarks.js";
import * as store from "./lib/store.js";
import { chromeColor, dismissMaybe, isWeb, loadGroups, moveTab, organizeTabs, removeGroup, renameChromeGroup, saveGroup, toChromeGroup } from "./lib/tabs.js";

const $ = (id) => document.getElementById(id);
const SEARCH_LIMIT = 200;
const UNSORTED = "unsorted";
const open = new Set(JSON.parse(localStorage.getItem("open") ?? `["${UNSORTED}"]`)); // 펼친 폴더
let data = { folders: [], items: [] };
let settings = await store.loadSettings();
let all = data; // 지울 예정인 링크까지 포함한 전체
let linked = false; // Chrome 북마크를 불러왔는가
let windowId;
let moving = null;
let editing = null;
let toastTimer;
let watching = null; // 방금 저장한 링크. 분류가 끝나면 결과를 알려준다.
let fresh = null; // 잠깐 강조할 링크
let dragging = null;
let page = null; // 지금 보는 탭
let canUndo = false;
let nanoState = "available"; // 확인하기 전에는 안내를 띄우지 않는다

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function toast(text, action, run) {
  clearTimeout(toastTimer);
  $("toastText").textContent = text;
  $("toastAction").hidden = !action;
  $("toastAction").textContent = action ?? "";
  $("toastAction").onclick = () => { $("toast").hidden = true; run?.(); };
  $("toast").hidden = false;
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, action ? 8000 : 3500);
}

// 실패를 조용히 넘기지 않는다
const guard = (fn) => async (...args) => {
  try { return await fn(...args); } catch (e) { console.error(e); toast(e.message || "문제가 생겼습니다."); }
};

const folderName = (id) => data.folders.find((f) => f.id === id)?.name ?? "미분류";

function favicon(url) {
  const src = new URL(chrome.runtime.getURL("/_favicon/"));
  src.searchParams.set("pageUrl", url);
  src.searchParams.set("size", "32");
  return src.href;
}

function icon(name, className = "") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", `icon ${className}`);
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

function folderIcon(folder, opened = false) {
  if (!folder) return icon("tray", "plain");
  const svg = icon(opened ? "open" : "folder", "folderIcon");
  svg.style.setProperty("--hue", folderHue(folder.name));
  return svg;
}

// 이름이 같으면 언제나 같은 색이 나온다. 기본 주제는 서로 겹치지 않게 고르게 나눈다.
function folderHue(name) {
  const at = PRESETS.findIndex((p) => p.name === name);
  const n = at >= 0 ? at : [...name].reduce((sum, c) => (sum * 31 + c.codePointAt(0)) >>> 0, 7);
  return Math.round((n * 137.5 + 40) % 360);
}

function sortedFolders() {
  const rank = new Map();
  for (const i of data.items) {
    const now = rank.get(i.folderId) ?? 0;
    rank.set(i.folderId, settings.sort === "count" ? now + 1 : Math.max(now, i.createdAt));
  }
  const byName = (a, b) => a.name.localeCompare(b.name, "ko");
  return [...data.folders].sort(settings.sort === "name" ? byName
    : (a, b) => (rank.get(b.id) ?? 0) - (rank.get(a.id) ?? 0) || byName(a, b));
}
const image = (url) => el("img", { src: favicon(url), alt: "", loading: "lazy", draggable: false });

function button(key, label, name, onclick) {
  const node = el("button", { className: "iconButton", title: label, ariaLabel: label, onclick }, icon(name));
  node.dataset.key = key;
  return node;
}

function itemRow(item, showFolder) {
  const changed = linked && item.by !== "pending" && item.by !== "ask" && (!item.bookmarkId || item.folderId !== item.base);
  const note = !changed ? "" : item.bookmarkId ? `${item.base ? folderName(item.base) : item.root}에서 옮길 예정` : "북마크에 추가할 예정";
  const meta = item.by === "pending" ? "폴더 고르는 중" : item.by === "ask" ? "어느 폴더가 맞나요?" : [showFolder && folderName(item.folderId), note || hostOf(item.url)].filter(Boolean).join(" · ");
  const link = el("a", { href: item.url, target: "_blank", rel: "noopener", draggable: false, title: `${item.title}\n${item.url}` },
    image(item.url),
    el("span", { className: "text" }, el("span", { className: "title", textContent: item.title }), el("span", { className: "meta", textContent: meta })));
  link.onclick = guard(async (e) => {
    if (settings.openIn !== "current" || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    await chrome.tabs.update({ url: item.url });
  });
  link.dataset.key = `link:${item.id}`;
  const move = button(`move:${item.id}`, `${item.title} 이동`, "move", () => openMove(item));
  const remove = button(`remove:${item.id}`, `${item.title} 삭제`, "trash", guard(async () => {
    const gone = await store.removeItem(item.id);
    if (gone) toast(gone.bookmarkId ? "지울 예정입니다. 미리보기에서 적용하세요." : "링크를 삭제했습니다.", "되돌리기", guard(() => store.restoreItem(gone)));
  }));
  const row = el("li", { draggable: true }, el("div", { className: "row-line" }, link, el("div", { className: "actions" }, move, remove)));
  if (item.by === "ask") {
    row.append(el("div", { className: "choices" }, ...item.choices.map((choice) => {
      const pick = el("button", { onclick: guard(async () => {
        const folder = await store.chooseFolder(item.id, choice);
        if (folder) toast(`'${folder.name}' 폴더에 넣었습니다. 다음 분류에 참고합니다.`);
      }) }, folderIcon(choice), choice.name);
      pick.dataset.key = `pick:${item.id}:${choice.name}`;
      return pick;
    })));
  }
  row.dataset.item = item.id;
  row.classList.toggle("pending", item.by === "pending" || item.by === "ask");
  row.classList.toggle("moved", changed);
  row.classList.toggle("fresh", item.id === fresh);
  row.ondragstart = (e) => {
    dragging = item;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/uri-list", item.url);
    row.classList.add("dragging");
  };
  row.ondragend = () => { dragging = null; render(); };
  return row;
}

function folderSection(key, folder, name, items, action) {
  const opened = open.has(key);
  const peek = el("span", { className: "peek", ariaHidden: "true" });
  if (!opened) {
    const perSite = new Map(items.map((i) => [hostOf(i.url), i.url])); // 같은 사이트 아이콘은 한 번만
    peek.append(...[...perSite.values()].slice(0, 3).map(image));
  }
  const toggle = el("button", { className: "toggle", title: name, ariaExpanded: String(opened), onclick: () => setOpen([key], !opened) },
    icon("chevron", "chevron"), folderIcon(folder, opened), el("span", { className: "name", textContent: name }), peek,
    el("span", { className: "count", textContent: items.length, ariaLabel: `링크 ${items.length}개` }));
  toggle.dataset.key = `folder:${key}`;
  const line = el("div", { className: "row-line" }, toggle);
  if (action) line.append(el("div", { className: "actions" }, action));
  const section = el("section", { className: "folder", ariaLabel: name }, line);
  // 펼친 폴더만 그려 링크가 많아도 느려지지 않게 한다
  if (opened) section.append(el("ul", {}, ...(items.length ? items.map((i) => itemRow(i, false)) : [el("li", { className: "none", textContent: "비어 있습니다. 링크를 끌어다 놓으세요." })])));

  const target = folder?.id ?? null;
  const accepts = () => dragging && dragging.folderId !== target;
  section.ondragover = (e) => { if (accepts()) { e.preventDefault(); section.classList.add("drop"); } };
  section.ondragleave = (e) => { if (!section.contains(e.relatedTarget)) section.classList.remove("drop"); };
  section.ondrop = guard(async (e) => {
    if (!accepts()) return;
    e.preventDefault();
    await moveTo(dragging, target);
  });
  return section;
}

function setOpen(keys, value) {
  for (const key of keys) value ? open.add(key) : open.delete(key);
  localStorage.setItem("open", JSON.stringify([...open]));
  render();
}

async function moveTo(item, folderId) {
  const name = folderName(folderId);
  await store.moveItem(item.id, folderId);
  toast(`'${name}' 폴더로 옮겼습니다.`);
}

function render() {
  if (dragging) return; // 끄는 중에 다시 그리면 끌기가 끊긴다. 놓을 때 그린다.
  const key = document.activeElement?.dataset?.key;
  $("list").replaceChildren(...listContent());
  if (key) document.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  renderPage();
}

function listContent() {
  const query = normalize($("search").value);
  const newest = [...data.items].sort((a, b) => b.createdAt - a.createdAt);
  if (!data.items.length && !data.folders.length) {
    return [el("div", { className: "empty" },
      el("h2", { textContent: "저장하면 폴더로 정리됩니다" }),
      el("p", { textContent: "보고 있는 페이지를 위에서 저장해 보세요." })), linkCard()];
  }
  if (query) {
    const found = newest.filter((i) => normalize(`${i.title} ${i.url} ${folderName(i.folderId)}`).includes(query));
    const note = !found.length ? "찾는 링크가 없습니다."
      : found.length > SEARCH_LIMIT ? `${found.length}개 중 ${SEARCH_LIMIT}개만 보여줍니다.` : `${found.length}개를 찾았습니다.`;
    return [el("p", { className: "note", textContent: note }), el("ul", {}, ...found.slice(0, SEARCH_LIMIT).map((i) => itemRow(i, true)))];
  }
  const groups = Map.groupBy(newest, (i) => i.folderId ?? UNSORTED);
  const sections = linked ? [] : [linkCard()];
  const loose = groups.get(UNSORTED) ?? [];
  if (loose.length) {
    const pending = loose.filter((i) => i.by === "pending").length;
    const waiting = loose.filter((i) => i.by !== "ask").length;
    if (!pending && waiting) sections.push(el("div", { className: "callout" },
      el("p", { textContent: `폴더에 없는 링크가 ${waiting}개 있습니다.` }),
      el("button", { className: "primary", textContent: "AI로 정리하기", onclick: () => organize(false) })));
    sections.push(folderSection(UNSORTED, null, "미분류", loose));
  }
  for (const f of sortedFolders()) {
    sections.push(folderSection(f.id, f, f.name, groups.get(f.id) ?? [], button(`edit:${f.id}`, `${f.name} 폴더 편집`, "edit", () => openFolder(f))));
  }
  return sections;
}

const savedPage = () => page && store.canSave(page.url) ? data.items.find((i) => store.cleanUrl(i.url) === store.cleanUrl(page.url)) : null;

function renderPage() {
  const able = store.canSave(page?.url);
  const saved = savedPage();
  $("pageIcon").hidden = !able;
  if (able && $("pageIcon").dataset.url !== page.url) {
    $("pageIcon").dataset.url = page.url;
    $("pageIcon").src = favicon(page.url);
  }
  $("pageTitle").textContent = able ? page.title || page.url : "저장할 수 없는 페이지";
  const meta = !able ? "웹 페이지를 열면 저장할 수 있습니다."
    : !saved ? hostOf(page.url)
    : saved.by === "pending" ? "저장됨 · 폴더 고르는 중"
    : saved.by === "ask" ? "저장됨 · 아래에서 폴더를 골라 주세요"
    : `${folderName(saved.folderId)}에 저장됨`;
  if ($("pageMeta").textContent !== meta) $("pageMeta").textContent = meta;
  $("save").disabled = !able || saved?.by === "pending";
  $("save").textContent = saved && saved.by !== "pending" ? "옮기기" : "저장";
  $("save").classList.toggle("primary", !saved);
}

async function refreshPage() {
  [page] = await chrome.tabs.query({ active: true, currentWindow: true });
  renderPage();
}

// 분류가 끝난 링크의 폴더를 펼쳐 어디로 갔는지 보여준다
function linkCard() {
  return el("div", { className: "callout" },
    el("p", { textContent: "Chrome 북마크를 불러오면 AI가 폴더 정리안을 만들어 줍니다. 미리 보고 적용하기 전에는 실제 북마크가 바뀌지 않습니다." }),
    el("button", { className: "primary", textContent: "Chrome 북마크 불러오기", onclick: guard(async () => {
      if (!await chrome.permissions.request(marks.BOOKMARKS)) return toast("북마크 권한이 없어 불러오지 못했습니다.");
      await connect();
      const count = all.items.filter((i) => i.bookmarkId).length;
      toast(`북마크 ${count}개를 불러왔습니다.`);
    }) }));
}

// 실제 북마크가 다른 곳에서 바뀌면 따라간다
let pullTimer;
async function connect() {
  linked = await marks.isLinked();
  if (!linked) return;
  const soon = () => { clearTimeout(pullTimer); pullTimer = setTimeout(guard(() => marks.pull()), 500); };
  for (const name of ["onCreated", "onRemoved", "onChanged", "onMoved"]) chrome.bookmarks[name].addListener(soon);
  await marks.pull();
  await refresh();
}

const organize = guard(async (everything) => {
  if (!await marks.organize(everything)) return toast("정리할 링크가 없습니다.");
  await classifyAll();
});

function renderDraft() {
  const pending = data.items.filter((i) => i.by === "pending").length;
  const count = linked ? marks.changes(all).length : 0;
  $("draft").hidden = !pending && !count;
  $("draftText").textContent = pending ? `폴더 고르는 중, ${pending}개 남음` : `적용 전 변경 ${count}개`;
  $("draftStop").hidden = pending < 2;
  $("draftOpen").hidden = !count || pending > 0;
}
$("draftStop").onclick = guard(() => marks.stopOrganize());

function openPreview() {
  const list = marks.changes(all);
  const boxes = new Map();
  const count = () => {
    const n = [...boxes.values()].filter((b) => b.checked).length;
    $("commit").textContent = n ? `${n}개를 북마크에 적용` : "적용할 것을 고르세요";
    $("commit").disabled = !n;
    $("previewAll").checked = n === boxes.size;
    $("previewAll").indeterminate = n > 0 && n < boxes.size;
  };
  const groups = Map.groupBy(list, (c) => c.type === "remove" ? "remove" : c.to ?? "");
  $("previewList").replaceChildren(...[...groups].sort(([a], [b]) => (a === "remove") - (b === "remove") || a.localeCompare(b, "ko")).map(([name, rows]) => {
    const remove = name === "remove";
    const head = el("h3", {}, remove ? icon("trash", "plain") : folderIcon(name ? { name } : null), remove ? "삭제" : name || "폴더 없이", el("small", { textContent: `${rows.length}개` }));
    if (rows[0].isNew) head.append(el("span", { className: "tag", textContent: "새 폴더" }));
    return el("section", {}, head, ...rows.map((c) => {
      const box = el("input", { type: "checkbox", checked: true, onchange: count });
      boxes.set(c.id, box);
      const meta = c.type === "add" ? "새로 추가" : remove ? `${c.from}에서 삭제` : `${c.from}에서 이동`;
      return el("label", { className: "check", title: `${c.title}\n${c.url}` }, box, el("span", { className: "text" }, el("span", { className: "title", textContent: c.title }), el("span", { className: "meta", textContent: meta })));
    }));
  }));
  $("previewAll").onchange = () => { for (const b of boxes.values()) b.checked = $("previewAll").checked; count(); };
  $("commit").onclick = guard(async () => {
    const ids = new Set([...boxes].filter(([, b]) => b.checked).map(([id]) => id));
    $("commit").disabled = true;
    $("commit").textContent = "적용하는 중";
    try {
      const { done, failed } = await marks.commit(ids);
      await refresh();
      toast(failed.length ? `${done}개를 적용했고 ${failed.length}개는 실패했습니다.` : `북마크 ${done}개를 적용했습니다.`, "되돌리기", undoCommit);
    } finally { $("preview").close(); }
  });
  count();
  $("preview").showModal();
}
$("draftOpen").onclick = openPreview;
$("previewClose").onclick = () => $("preview").close();

const undoCommit = guard(async () => {
  const failed = await marks.undoCommit();
  await refresh();
  toast(failed ? `되돌렸지만 ${failed}개는 되돌리지 못했습니다.` : "적용하기 전으로 되돌렸습니다.");
});
$("undoCommit").onclick = undoCommit;
$("organizeAll").onclick = () => organize(true);
$("discard").onclick = guard(async () => { await marks.discard(); toast("정리안을 버렸습니다. 실제 북마크는 그대로입니다."); });

// ---- 그룹탭: 열린 탭을 사이드바 안에서만 폴더처럼 묶는다
const LOOSE = "loose";
const closedGroups = new Set();
let groupDrag = null;
let editingGroup = null;
let autoState = "done";

function tabRow(tab, groupId, maybe = []) {
  const open = el("button", { className: "tabRow", title: `${tab.title}\n${tab.url}`, onclick: guard(() => chrome.tabs.update(tab.id, { active: true })) },
    el("img", { src: favicon(tab.url), alt: "", draggable: false }),
    el("span", { className: "text" }, el("span", { className: "title", textContent: tab.title || tab.url }), el("span", { className: "meta", textContent: maybe.length ? "어느 묶음에 넣을까요?" : hostOf(tab.url) })));
  open.setAttribute("aria-current", String(tab.active));
  open.dataset.key = `tab:${tab.id}`;
  const close = button(`close:${tab.id}`, `${tab.title} 탭 닫기`, "close", guard(() => chrome.tabs.remove(tab.id)));
  const row = el("li", { draggable: true }, el("div", { className: "row-line" }, open, el("div", { className: "actions" }, close)));
  if (maybe.length) {
    row.classList.add("pending");
    const pick = (g) => {
      const b = el("button", { onclick: guard(() => moveTab(windowId, tab.id, g.id)) }, folderIcon({ name: g.name }), g.name);
      b.dataset.key = `pick:${tab.id}:${g.id}`;
      return b;
    };
    const no = el("button", { textContent: "아님", title: "어느 묶음도 아닙니다", onclick: guard(() => dismissMaybe(windowId, tab.id)) });
    row.append(el("div", { className: "choices" }, ...maybe.map(pick), no));
  }
  row.ondragstart = (e) => { groupDrag = { tab: tab.id, from: groupId }; e.dataTransfer.effectAllowed = "move"; row.classList.add("dragging"); };
  row.ondragend = () => { groupDrag = null; renderTabsSoon(); };
  return row;
}

function groupBlock(group, tabs, maybe = {}, groups = [], chromeId = null) {
  const id = group?.id ?? LOOSE;
  const name = group?.name ?? "묶지 않은 탭";
  const opened = !closedGroups.has(id);
  const toggle = el("button", { className: "toggle", title: group?.desc ? `${name}\n${group.desc}` : name, ariaExpanded: String(opened), onclick: () => { opened ? closedGroups.add(id) : closedGroups.delete(id); renderTabs(); } },
    icon("chevron", "chevron"), folderIcon(group ? { name } : null, opened), el("span", { className: "name", textContent: name }),
    ...(group?.preset ? [el("span", { className: "tag", textContent: "고정" })] : []),
    ...(chromeId !== null ? [el("span", { className: "tag", title: "같은 이름의 Chrome 탭 그룹이 있습니다", textContent: "탭 그룹" })] : []),
    el("span", { className: "count", textContent: tabs.length, ariaLabel: `탭 ${tabs.length}개` }));
  toggle.dataset.key = `group:${id}`;
  const line = el("div", { className: "row-line" }, toggle);
  if (group) line.append(el("div", { className: "actions" },
    ...(outside(tabs, chromeId).length ? [button(`gchrome:${id}`, chromeId !== null ? `${name} 탭 그룹에 ${outside(tabs, chromeId).length}개 더 넣기` : `${name}을(를) Chrome 탭 그룹으로 만들기`, "group", guard(() => groupInChrome([{ name, tabs }])))] : []),
    button(`gedit:${id}`, `${name} 편집`, "edit", () => openGroup(group)),
    ...(tabs.length ? [button(`gclose:${id}`, `${name} 탭 모두 닫기`, "close", guard(async () => {
      await chrome.tabs.remove(tabs.map((t) => t.id));
      toast(`탭 ${tabs.length}개를 닫았습니다. 다시 열려면 ⌘⇧T(Windows는 Ctrl+Shift+T)를 누르세요.`);
    }))] : [])));
  const section = el("section", { className: "folder", ariaLabel: name }, line);
  if (opened) {
    const rows = tabs.map((t) => tabRow(t, id, (maybe[t.id] ?? []).map((g) => groups.find((x) => x.id === g)).filter(Boolean)));
    section.append(el("ul", {}, ...(rows.length ? rows : [el("li", { className: "none", textContent: "비어 있습니다. 탭을 끌어다 놓거나 AI가 채우기를 기다리세요." })])));
  }
  const accepts = () => groupDrag && groupDrag.from !== id;
  section.ondragover = (e) => { if (accepts()) { e.preventDefault(); section.classList.add("drop"); } };
  section.ondragleave = (e) => { if (!section.contains(e.relatedTarget)) section.classList.remove("drop"); };
  section.ondrop = guard(async (e) => {
    if (!accepts()) return;
    e.preventDefault();
    await moveTab(windowId, groupDrag.tab, group?.id ?? null);
  });
  return section;
}

// 아직 Chrome 탭 그룹에 들어가지 않은 탭 (고정 탭은 그룹에 넣지 않는다)
const outside = (tabs, chromeId) => tabs.filter((t) => !t.pinned && t.groupId !== chromeId);

// 누른 묶음만 실제 Chrome 탭 그룹으로 만든다. 같은 이름의 그룹이 있으면 거기에 더한다.
async function groupInChrome(list) {
  const done = [];
  for (const { name, tabs } of list) {
    const made = await toChromeGroup(windowId, name, tabs.map((t) => t.id), chromeColor(folderHue(name)));
    if (made.tabIds.length) done.push(made);
  }
  const moved = done.flatMap((d) => d.tabIds);
  renderTabsSoon();
  if (!moved.length) return toast("이미 모두 탭 그룹에 들어 있습니다.");
  toast(done.length > 1 ? `탭 그룹 ${done.length}개로 탭 ${moved.length}개를 묶었습니다.` : `'${list.find((l) => l.tabs.some((t) => t.id === moved[0]))?.name}' 탭 그룹에 탭 ${moved.length}개를 넣었습니다.`,
    "되돌리기", guard(async () => { await chrome.tabs.ungroup(moved); toast("탭 그룹에서 뺐습니다."); }));
}

function openGroup(group) {
  editingGroup = group;
  $("groupTitle").textContent = group ? "묶음 편집" : "묶음 만들기";
  $("groupName").value = group?.name ?? "";
  $("groupDesc").value = group?.desc ?? "";
  $("groupKeep").checked = group ? !!group.preset : true;
  $("groupError").textContent = "";
  $("groupDelete").hidden = !group;
  $("groupDialog").showModal();
}

let tabTimer;
const renderTabsSoon = () => { clearTimeout(tabTimer); tabTimer = setTimeout(guard(renderTabs), 80); };
async function renderTabs() {
  if (groupDrag) return;
  const tabs = (await chrome.tabs.query({ windowId })).filter(isWeb);
  const byId = new Map(tabs.map((t) => [t.id, t]));
  const [state, chromeGroups] = await Promise.all([loadGroups(windowId), chrome.tabGroups.query({ windowId })]);
  const chromeIdOf = (name) => chromeGroups.find((c) => c.title === name)?.id ?? null;
  const grouped = new Set();
  const pending = [];
  const blocks = state.groups.map((g) => {
    const list = g.tabs.map((id) => byId.get(id)).filter(Boolean);
    list.forEach((t) => grouped.add(t.id));
    const chromeId = chromeIdOf(g.name);
    if (outside(list, chromeId).length) pending.push({ name: g.name, tabs: list });
    return list.length || g.preset ? groupBlock(g, list, {}, [], chromeId) : null;
  }).filter(Boolean);
  groupAllList = pending;
  $("groupAll").hidden = !pending.length;
  $("groupAll").title = `사이드바 묶음 ${pending.length}개를 Chrome 탭 그룹으로 만듭니다`;
  // 물어볼 탭을 위로 올린다
  const loose = tabs.filter((t) => !grouped.has(t.id)).sort((a, b) => !!state.maybe[b.id] - !!state.maybe[a.id]);
  const asking = loose.filter((t) => state.maybe[t.id]).length;
  const key = document.activeElement?.dataset?.key;
  $("tabList").replaceChildren(...(loose.length ? [groupBlock(null, loose, state.maybe, state.groups)] : []), ...blocks,
    ...(tabs.length ? [] : [el("p", { className: "note", textContent: "열린 웹 페이지가 없습니다." })]));
  if (key) document.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  $("tabCount").textContent = asking ? `골라 줄 탭 ${asking}개` : `열린 탭 ${tabs.length}개 · 묶음 ${blocks.length}개`;
  $("tabNote").textContent = autoState === "busy" ? "탭을 살펴보는 중입니다."
    : autoState instanceof Error ? `탭을 묶지 못했습니다. (${autoState.message})`
    : settings?.autoGroup === false ? "자동 묶기가 꺼져 있습니다. 지금 묶기를 누르면 정리합니다."
    : nanoState !== "available" ? "내장 AI를 쓸 수 없어 주제별 규칙으로 묶습니다." : "";
  $("groupNow").textContent = settings?.autoGroup === false ? "지금 묶기" : "다시 묶기";
  $("groupNow").title = settings?.autoGroup === false ? "열린 탭을 지금 묶습니다" : "직접 옮긴 기록까지 지우고 처음부터 다시 묶습니다";
  $("tabNote").hidden = !$("tabNote").textContent;
}

// 탭이 바뀌고 잠깐 조용해지면 묶는다. 실제 탭은 움직이지 않으니 물어보지 않고 바로 한다.
// 자동 묶기를 끄면 사용자가 버튼을 누를 때(now)만 묶는다.
let autoTimer;
function autoSoon(options = {}) {
  clearTimeout(autoTimer);
  autoTimer = setTimeout(async () => {
    const { now, ...rest } = options;
    options = rest;
    if (!now && !options.fresh && !(settings ?? await store.loadSettings()).autoGroup) return;
    try {
      await organizeTabs(windowId, { ...options, onBusy: () => { autoState = "busy"; renderTabsSoon(); } });
      autoState = "done";
    } catch (e) { console.warn("탭 묶기 실패", e); autoState = e; }
    renderTabsSoon();
  }, options.fresh ? 0 : 1500);
}
for (const e of [chrome.tabs.onCreated, chrome.tabs.onRemoved, chrome.tabs.onMoved, chrome.tabs.onActivated, chrome.tabs.onAttached, chrome.tabs.onDetached]) e.addListener(renderTabsSoon);
chrome.tabs.onUpdated.addListener((_, change, tab) => {
  if (tab.windowId !== windowId) return;
  renderTabsSoon();
  if (change.status === "complete" || change.url) autoSoon();
});
chrome.tabs.onRemoved.addListener(() => autoSoon());
chrome.storage.onChanged.addListener((change, area) => { if (area === "session" && change[`groups${windowId}`]) renderTabsSoon(); });

let groupAllList = [];
$("groupNow").onclick = () => autoSoon(settings?.autoGroup === false ? { now: true } : { fresh: true });
$("groupAll").onclick = guard(() => groupInChrome(groupAllList));
for (const e of [chrome.tabGroups.onCreated, chrome.tabGroups.onUpdated, chrome.tabGroups.onRemoved]) e.addListener(renderTabsSoon);
$("newGroup").onclick = () => openGroup(null);
$("groupClose").onclick = () => $("groupDialog").close();
$("groupDelete").onclick = guard(async () => {
  await removeGroup(windowId, editingGroup.id);
  $("groupDialog").close();
  toast("묶음을 지웠습니다. 안에 있던 탭은 묶지 않은 탭에 있습니다.");
});
$("groupForm").onsubmit = async (e) => {
  e.preventDefault();
  try {
    const saved = await saveGroup(windowId, editingGroup?.id ?? null, { name: $("groupName").value, desc: $("groupDesc").value, keep: $("groupKeep").checked });
    if (editingGroup && saved?.name) await renameChromeGroup(windowId, editingGroup.name, saved.name);
    $("groupDialog").close();
    autoSoon(); // 새 묶음이나 바뀐 설명에 맞는 탭을 찾는다
  } catch (error) { $("groupError").textContent = error.message; }
};

function showView(view) {
  for (const b of document.querySelectorAll("[data-view]")) {
    const on = b.dataset.view === view;
    b.ariaSelected = String(on);
    b.tabIndex = on ? 0 : -1;
    $(`view-${b.dataset.view}`).hidden = !on;
  }
  localStorage.setItem("view", view);
  refreshAI();
}
const viewTabs = document.querySelector("[role=tablist]");
viewTabs.onclick = (e) => { if (e.target.dataset.view) showView(e.target.dataset.view); };
viewTabs.onkeydown = (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  const other = viewTabs.querySelector("[aria-selected=false]");
  showView(other.dataset.view);
  other.focus();
};

function announce() {
  const item = watching && data.items.find((i) => i.id === watching);
  if (!item || item.by === "pending") return;
  watching = null;
  fresh = item.id;
  setOpen([item.folderId ?? UNSORTED], true);
  document.querySelector(`[data-item="${item.id}"]`)?.scrollIntoView({ block: "nearest" });
  setTimeout(() => { fresh = null; }, 2400);
  if (item.by === "ask") return toast("폴더가 애매합니다. 맞는 쪽을 골라 주세요.");
  toast(item.folderId ? `'${folderName(item.folderId)}' 폴더에 넣었습니다.` : "맞는 폴더를 찾지 못해 미분류에 두었습니다.", item.folderId ? "바꾸기" : "폴더 고르기", () => openMove(item));
}

async function refresh() {
  [all, settings] = await Promise.all([store.load(), store.loadSettings()]);
  data = { ...all, items: all.items.filter((i) => !i.removed) };
  applySettings();
  render();
  renderDraft();
  announce();
  await refreshAI();
  canUndo = !!await marks.lastCommit();
}

const classifyAll = guard(() => store.processPending());

$("save").onclick = guard(async () => {
  await refreshPage();
  const saved = savedPage();
  if (saved) return openMove(saved);
  const { item } = await store.savePage(page ?? {}, await readExcerpt(page, settings));
  watching = item.id;
  await classifyAll();
});

function openMove(item) {
  moving = item;
  $("moveItem").textContent = item.title;
  $("moveName").value = "";
  const option = (folder) => {
    const id = folder?.id ?? null;
    const here = id === item.folderId;
    return el("button", { disabled: here, onclick: guard(async () => { $("moveDialog").close(); await moveTo(item, id); }) },
      folderIcon(folder), here ? `${folderName(id)} (지금 폴더)` : folderName(id));
  };
  $("moveList").replaceChildren(...sortedFolders().map(option), ...(item.folderId ? [option(null)] : []));
  $("moveDialog").showModal();
}
$("moveClose").onclick = () => $("moveDialog").close();
$("moveNew").onsubmit = guard(async (e) => {
  e.preventDefault();
  const name = $("moveName").value;
  const same = data.folders.find((f) => normalize(f.name) === normalize(name));
  const folder = same ?? await store.saveFolder(null, name, "");
  await store.moveItem(moving.id, folder.id);
  $("moveDialog").close();
  toast(`'${folder.name}' 폴더로 옮겼습니다.`);
});

function openFolder(folder) {
  editing = folder;
  $("folderTitle").textContent = folder ? "폴더 편집" : "새 폴더";
  $("folderName").value = folder?.name ?? "";
  $("folderDesc").value = folder?.desc ?? "";
  $("folderError").textContent = "";
  // 실제 북마크 폴더의 이름과 삭제는 Chrome 북마크 관리자에 맡긴다
  const real = !!folder?.bookmarkId;
  $("folderName").readOnly = real;
  $("folderDelete").hidden = !folder || real;
  $("folderDeleteNote").hidden = !folder;
  $("folderDeleteNote").textContent = real ? "이름을 바꾸거나 폴더를 지우려면 Chrome 북마크 관리자를 이용하세요." : "폴더를 지워도 안에 있던 링크는 미분류에 남습니다.";
  $("folderDialog").showModal();
}
$("addFolder").onclick = () => openFolder(null);
$("folderClose").onclick = () => $("folderDialog").close();
$("folderForm").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await store.saveFolder(editing?.id ?? null, $("folderName").value, $("folderDesc").value);
    $("folderDialog").close();
  } catch (error) { $("folderError").textContent = error.message; }
};
$("folderDelete").onclick = guard(async () => {
  await store.removeFolder(editing.id);
  $("folderDialog").close();
  toast("폴더를 삭제했습니다. 링크는 미분류에 있습니다.");
});

const allKeys = () => [UNSORTED, ...data.folders.map((f) => f.id)];
const anyOpen = () => data.folders.some((f) => open.has(f.id));
$("menu").onbeforetoggle = () => {
  $("organizeAll").hidden = $("discard").hidden = !linked;
  $("undoCommit").hidden = !linked || !canUndo;
  $("toggleAll").textContent = anyOpen() ? "폴더 모두 접기" : "폴더 모두 펼치기";
};
$("toggleAll").onclick = () => setOpen(allKeys(), !anyOpen());
$("menu").onclick = () => $("menu").hidePopover();

function applySettings() {
  document.documentElement.dataset.theme = settings.theme;
  const form = $("settingsForm").elements;
  for (const name of ["theme", "openIn", "sort"]) form[name].value = settings[name];
  form.autoGroup.checked = settings.autoGroup;
  renderTabsSoon();
  form.autoCreate.checked = settings.autoCreate;
  form.readPage.checked = settings.readPage;
  if (document.activeElement !== form.privateHosts) form.privateHosts.value = settings.privateHosts;
  $("privateRow").hidden = !settings.readPage;
  const on = !!settings.geminiKey;
  $("geminiState").textContent = on ? "연결됨. 실패하면 내장 AI로 분류합니다." : "내 API 키를 넣으면 Google의 큰 모델로 분류합니다.";
  $("geminiButton").textContent = on ? "연결 끊기" : "연결";
}

// 권한은 누른 직후에만 요청할 수 있어 다른 일보다 먼저 한다
async function setReadPage(on) {
  const readPage = on && await chrome.permissions.request(PAGE_ACCESS);
  await store.saveSettings({ readPage });
  applySettings();
  if (!on) await chrome.permissions.remove(PAGE_ACCESS);
  if (on) toast(readPage ? "이제 페이지 내용도 보고 분류합니다." : "권한이 없어 제목으로만 분류합니다.");
}
$("hintOn").onclick = guard(() => setReadPage(true));
$("hintOff").onclick = guard(() => store.saveSettings({ readHint: false }));

$("geminiButton").onclick = guard(async () => {
  if (settings.geminiKey) {
    await store.saveSettings({ geminiKey: "" });
    await chrome.storage.local.remove("aiError");
    return;
  }
  $("geminiForm").reset();
  $("geminiError").textContent = "";
  $("geminiDialog").showModal();
});
$("geminiClose").onclick = () => $("geminiDialog").close();
$("geminiForm").onsubmit = async (e) => {
  e.preventDefault();
  const geminiKey = $("geminiKey").value.trim();
  $("geminiError").textContent = "";
  $("geminiSave").disabled = true;
  $("geminiSave").textContent = "확인하는 중";
  try {
    await checkKey(geminiKey);
    await store.saveSettings({ geminiKey });
    $("geminiDialog").close();
  } catch (error) { $("geminiError").textContent = error.message; } finally {
    $("geminiSave").disabled = false;
    $("geminiSave").textContent = "동의하고 연결";
  }
};

$("settingsForm").onchange = guard(async (e) => {
  const form = $("settingsForm").elements;
  if (e.target === form.readPage) return setReadPage(form.readPage.checked);
  if (e.target === form.autoGroup && form.autoGroup.checked) autoSoon();
  await store.saveSettings({ autoGroup: form.autoGroup.checked, theme: form.theme.value, openIn: form.openIn.value, sort: form.sort.value, autoCreate: form.autoCreate.checked, privateHosts: form.privateHosts.value });
});
$("settingsForm").onsubmit = (e) => e.preventDefault();

// 위치는 Chrome만 바꿀 수 있다. 확장은 지금 위치를 읽기만 한다 (Chrome 140+).
async function showSide() {
  if (!chrome.sidePanel.getLayout) return;
  const { side } = await chrome.sidePanel.getLayout();
  $("side").textContent = `지금 ${side === "left" ? "왼쪽" : "오른쪽"}입니다. Chrome 설정의 "측면 패널 위치"에서 바꿉니다.`;
}
$("openSettings").onclick = guard(async () => { $("settings").showModal(); await showSide(); });
$("settingsClose").onclick = () => $("settings").close();
$("openSide").onclick = guard(() => chrome.tabs.create({ url: "chrome://settings/appearance" }));
window.addEventListener("focus", guard(showSide));

$("wipe").onclick = () => {
  const own = data.items.filter((i) => !i.bookmarkId).length;
  $("wipeText").textContent = `북마크에 적용하지 않은 링크 ${own}개와 정리안이 사라지고 되돌릴 수 없습니다. 실제 Chrome 북마크는 그대로이고, 북마크 권한은 해제합니다.`;
  $("wipeDialog").showModal();
};
$("wipeClose").onclick = () => $("wipeDialog").close();
$("wipeConfirm").onclick = guard(async () => {
  $("wipeDialog").close();
  $("settings").close();
  linked = false;
  await chrome.permissions.remove(marks.BOOKMARKS).catch(console.warn);
  await store.clearAll();
  await chrome.storage.local.remove("lastCommit");
  toast("확장에 저장된 내용을 지웠습니다.");
});

$("export").onclick = guard(async () => {
  const url = URL.createObjectURL(new Blob([store.exportHtml(await store.load())], { type: "text/html" }));
  el("a", { href: url, download: "링크정리함.html" }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
});

// 아래 안내는 한 번에 하나만 보여준다
async function refreshAI() {
  const { aiError } = await chrome.storage.local.get("aiError");
  const state = settings.geminiKey ? "gemini" : nanoState;
  const canLoad = state === "downloadable" || state === "downloading";
  const failed = state === "gemini" && aiError;
  const hint = !failed && !canLoad && settings.readHint && !settings.readPage && !$("view-marks").hidden && data.items.length > 0;
  $("aiText").textContent = failed ? `${aiError} 지금은 내장 AI나 규칙으로 분류합니다.`
    : canLoad ? "AI를 내려받으면 더 정확하게 분류합니다. 용량이 커서 시간이 걸릴 수 있습니다."
    : hint ? "페이지 내용까지 읽으면 제목이 모호한 글도 분류할 수 있습니다."
    : state === "unavailable" ? "내장 AI를 쓸 수 없어 규칙으로 분류합니다." : "";
  $("ai").hidden = !$("aiText").textContent;
  $("aiReady").hidden = !canLoad;
  $("hintOn").hidden = $("hintOff").hidden = !hint;
}

$("aiReady").onclick = async () => {
  $("aiReady").disabled = true;
  try {
    const session = await LanguageModel.create({
      ...NANO_OPTIONS,
      monitor: (m) => m.addEventListener("downloadprogress", (e) => { $("aiText").textContent = `AI 내려받는 중 ${Math.round(e.loaded * 100)}%`; }),
    });
    session.destroy();
    nanoState = await aiState();
    await refreshAI();
    toast("AI 준비가 끝났습니다.");
    await classifyAll();
  } catch (e) {
    console.error(e);
    $("aiText").textContent = `AI를 준비하지 못했습니다. ${e.message}`;
  } finally { $("aiReady").disabled = false; }
};

$("search").oninput = render;
chrome.storage.onChanged.addListener((_, area) => { if (area === "local") refresh(); });
chrome.tabs.onActivated.addListener(refreshPage);
showView(localStorage.getItem("view") ?? "tabs");
chrome.tabs.onUpdated.addListener((id, change) => { if (id === page?.id && (change.url || change.title)) refreshPage(); });

await refreshPage();
if (settings.readPage && !await chrome.permissions.contains(PAGE_ACCESS)) await store.saveSettings({ readPage: false }); // Chrome에서 권한을 껐다
windowId = (await chrome.windows.getCurrent()).id;
await refresh();
await connect();
nanoState = await aiState();
await renderTabs();
autoSoon();
await refreshAI();
await classifyAll();
