// 실행: node --test
import test from "node:test";
import assert from "node:assert/strict";
import { checkKey } from "../lib/gemini.js";
import { isPrivate, joinFrames } from "../lib/page.js";
import { buildOptions, byNano, dropSessions, byLearning, byRules, classify } from "../lib/classify.js";

let db = {};
globalThis.chrome = { storage: { local: { get: async () => structuredClone(db), set: async (v) => { db = { ...db, ...structuredClone(v) }; }, remove: async (k) => { delete db[k]; } } } };
const chain = {};
const locks = { request: (name, fn) => (chain[name] = (chain[name] ?? Promise.resolve()).catch(() => {}).then(fn)) };
Object.defineProperty(globalThis, "navigator", { value: { locks }, configurable: true });
const store = await import("../lib/store.js");
const marks = await import("../lib/bookmarks.js");
const reset = () => { db = {}; dropSessions(); delete globalThis.LanguageModel; };
const folderOf = (title) => db.folders.find((f) => f.id === db.items.find((i) => i.title === title).folderId)?.name;

test("주소를 정리하고 중복 저장을 막는다", async () => {
  reset();
  const a = await store.savePage({ url: "https://a.com/x?id=1&utm_source=k#top", title: "A" });
  const b = await store.savePage({ url: "https://a.com/x?id=1", title: "A" });
  assert.equal(a.item.url, "https://a.com/x?id=1");
  assert.equal(b.duplicate, true);
  assert.equal(store.cleanUrl("https://a.com/#/page"), "https://a.com/#/page");
  assert.throws(() => store.savePage({ url: "chrome://settings" }));
});

test("AI가 없으면 규칙으로 분류하고, 애매하면 미분류로 둔다", async () => {
  reset();
  await store.savePage({ url: "https://www.coupang.com/vp/1", title: "캐리어 24인치" });
  await store.savePage({ url: "https://blog.naver.com/a/1", title: "오늘의 기록" });
  await store.processPending();
  assert.equal(folderOf("캐리어 24인치"), "쇼핑");
  assert.equal(folderOf("오늘의 기록"), undefined);
});

test("영어 키워드는 단어 단위로만 맞춘다", () => {
  assert.equal(byRules(buildOptions([]), { url: "https://a.com", title: "How to write an email" }), null);
});

test("기존 폴더를 먼저 쓰고 같은 뜻의 기본 주제는 빼낸다", () => {
  const { mine, rest } = buildOptions([{ id: "1", name: "즐겨찾기 / Cooking", desc: "" }]);
  assert.ok(mine[0].keys.includes("레시피"));
  assert.ok(!rest.some((o) => o.name === "레시피"));
});

test("자동 폴더는 기본 주제와 함께 고르고, 있던 폴더를 다시 쓴다", () => {
  const { mine, rest } = buildOptions([{ id: "t", name: "여행", desc: "", auto: true }]);
  assert.equal(mine.length, 0);
  assert.equal(rest.filter((o) => o.name === "여행").length, 1);
  assert.equal(rest.find((o) => o.name === "여행").folderId, "t");
});

test("사용자가 옮긴 기록을 배운다. 블로그 주소만으로는 배우지 않는다", () => {
  const p = (url, title) => ({ url, title, folderId: "f", by: "user" });
  const site = [p("https://shop.kr/1", "가"), p("https://shop.kr/2", "나")];
  const blog = [p("https://blog.naver.com/1", "가"), p("https://blog.naver.com/2", "나")];
  assert.equal(byLearning(site, { url: "https://shop.kr/3", title: "다" }), "f");
  assert.equal(byLearning(blog, { url: "https://blog.naver.com/3", title: "다" }), null);
  assert.equal(byLearning([p("https://x.kr/1", "주간 회의록 12월 1주")], { url: "https://y.kr", title: "주간 회의록 12월 2주" }), "f");
});

test("내 폴더에 먼저 묻고, 없을 때만 새 주제를 묻는다. 후보 수도 제한한다", async () => {
  reset();
  const asked = [];
  const answers = ["None of these", "None of these", "뉴스", "뉴스"];
  const session = { clone: async () => session, destroy() {}, prompt: async (_, o) => { asked.push(o.responseConstraint.properties.folder.enum); return JSON.stringify({ folder: answers.shift() }); } };
  globalThis.LanguageModel = { create: async () => session };
  const folders = Array.from({ length: 80 }, (_, i) => ({ id: String(i), name: `폴더 ${i}`, desc: "" }));
  const { option } = await byNano(buildOptions(folders), [], { url: "https://a.com", title: "폴더 77" });
  assert.equal(option.name, "뉴스");
  assert.equal(asked[0].length, 31);
  assert.ok(asked[0].includes("폴더 77") && !asked[0].includes("뉴스"));
  assert.ok(asked[2].includes("뉴스") && !asked[2].includes("폴더 77"));
});

test("분류 중에 사용자가 옮기면 사용자 선택을 지킨다", async () => {
  reset();
  const mine = await store.saveFolder(null, "내 폴더", "");
  const { item } = await store.savePage({ url: "https://a.com", title: "무엇" });
  const session = { clone: async () => session, destroy() {}, prompt: async () => { await store.moveItem(item.id, mine.id); return '{"folder":"뉴스"}'; } };
  globalThis.LanguageModel = { availability: async () => "available", create: async () => session };
  await store.processPending();
  assert.equal(folderOf("무엇"), "내 폴더");
});

test("AI가 실패하면 규칙으로 넘어가고, 나중에 AI로 다시 분류한다", async () => {
  reset();
  const fail = { clone: async () => { throw new Error("x"); }, destroy() {} };
  globalThis.LanguageModel = { availability: async () => "available", create: async () => fail };
  await store.savePage({ url: "https://a.com", title: "속초 맛집" });
  await store.processPending();
  assert.equal(folderOf("속초 맛집"), "맛집");
  const ok = { clone: async () => ok, destroy() {}, prompt: async () => '{"folder":"여행"}' };
  globalThis.LanguageModel.create = async () => ok;
  await store.processPending();
  assert.equal(folderOf("속초 맛집"), "여행");
  assert.ok(!db.folders.some((f) => f.name === "맛집"), "비게 된 자동 폴더는 사라진다");
});

test("AI 상태 확인이 응답하지 않아도 규칙으로 분류한다", async () => {
  reset();
  globalThis.LanguageModel = { availability: () => new Promise(() => {}) };
  await store.savePage({ url: "https://a.com", title: "속초 맛집" });
  await store.processPending();
  assert.equal(folderOf("속초 맛집"), "맛집");
});

test("북마크 파일로 내보낸다", async () => {
  reset();
  await store.savePage({ url: "https://a.com/1", title: "<b>&" });
  const html = store.exportHtml(await store.load());
  assert.ok(html.includes("&lt;b&gt;&amp;") && html.includes("https://a.com/1"));
});

test("폴더를 지워도 링크는 남는다", async () => {
  reset();
  const f = await store.saveFolder(null, "임시", "");
  const { item } = await store.savePage({ url: "https://a.com", title: "링크" });
  await store.moveItem(item.id, f.id);
  await store.removeFolder(f.id);
  await store.processPending();
  assert.equal(db.items.length, 1);
  assert.equal(db.items[0].folderId, null);
});

test("classify는 배운 것을 AI보다 먼저 쓴다", async () => {
  reset();
  const folders = [{ id: "f", name: "회사", desc: "" }];
  const items = [1, 2].map((n) => ({ id: String(n), url: `https://corp.kr/${n}`, title: "문서" + n, folderId: "f", by: "user" }));
  const r = await classify(folders, items, { id: "3", url: "https://corp.kr/3", title: "새 글" }, { nano: true });
  assert.equal(r.by, "learned");
});

test("자동 생성을 끄면 있는 폴더만 쓰고, 맞는 게 없으면 미분류로 둔다", async () => {
  reset();
  await store.saveSettings({ autoCreate: false });
  await store.saveFolder(null, "맛집", "");
  await store.savePage({ url: "https://a.com/1", title: "속초 맛집" });
  await store.savePage({ url: "https://a.com/2", title: "제주 항공권" });
  await store.processPending();
  assert.equal(folderOf("속초 맛집"), "맛집");
  assert.equal(folderOf("제주 항공권"), undefined);

  let asked = 0;
  const none = { clone: async () => none, destroy() {}, prompt: async () => { asked++; return '{"folder":"None of these"}'; } };
  globalThis.LanguageModel = { availability: async () => "available", create: async () => none };
  await store.savePage({ url: "https://a.com/3", title: "부산 여행" });
  await store.processPending();
  assert.deepEqual(db.folders.map((f) => f.name), ["맛집"]);
  const before = asked;
  await store.processPending();
  assert.equal(asked, before, "AI가 답한 링크를 매번 다시 묻지 않는다");
});

test("설정은 기본값과 합쳐지고, 전체 삭제 뒤에도 남는다", async () => {
  reset();
  await store.saveSettings({ theme: "dark" });
  await store.savePage({ url: "https://a.com", title: "A" });
  await store.clearAll();
  assert.deepEqual([db.items, db.folders], [[], []]);
  const settings = await store.loadSettings();
  assert.equal(settings.theme, "dark");
  assert.equal(settings.sort, "name");
});

// 폴더 순서에 따라 답이 달라지는 모델
const wavering = () => {
  const s = { clone: async () => s, destroy() {}, prompt: async (_, o) => JSON.stringify({ folder: o.responseConstraint.properties.folder.enum[0] }) };
  return { availability: async () => "available", create: async () => s };
};

test("AI 답이 갈리면 후보를 보여 주고, 고른 것을 기억한다", async () => {
  reset();
  globalThis.LanguageModel = wavering();
  const a = await store.saveFolder(null, "쇼핑", "");
  await store.saveFolder(null, "여행", "");
  const { item } = await store.savePage({ url: "https://a.com", title: "여행용 캐리어 추천" });
  await store.processPending();
  assert.equal(db.items[0].by, "ask");
  assert.equal(db.items[0].folderId, null);
  assert.deepEqual(db.items[0].choices.map((c) => c.name), ["쇼핑", "여행"]);
  await store.chooseFolder(item.id, db.items[0].choices[0]);
  assert.deepEqual([db.items[0].folderId, db.items[0].by, db.items[0].choices], [a.id, "user", undefined]);
});

const geminiSays = (answer) => async (url, req) => {
  sent.push(JSON.parse(req.body));
  return { ok: true, json: async () => ({ steps: [{ type: "thought" }, { type: "model_output", content: [{ type: "text", text: JSON.stringify(answer) }] }] }) };
};
let sent = [];

test("Gemini는 키가 있을 때만 쓰고, 서버에 보관하지 않게 보낸다", async () => {
  reset(); sent = [];
  globalThis.fetch = geminiSays({ folder: "쇼핑", sure: true, other: "여행" });
  await store.savePage({ url: "https://a.com/1?token=secret", title: "가" }, "본문 앞부분");
  await store.processPending();
  assert.equal(sent.length, 0);
  await store.saveSettings({ geminiKey: "k" });
  await marks.organize(false);
  await store.processPending();
  assert.equal(folderOf("가"), "쇼핑");
  assert.equal(sent[0].store, false);
  assert.ok(sent[0].input.includes("본문 앞부분") && !JSON.stringify(sent[0]).includes("secret"));
  globalThis.fetch = geminiSays({ folder: "쇼핑", sure: false, other: "여행" });
  await store.savePage({ url: "https://b.com/2", title: "나" });
  await store.processPending();
  assert.deepEqual(db.items[1].choices.map((c) => c.name), ["쇼핑", "여행"]);
});

test("Gemini가 실패하면 이유를 남기고 규칙으로 분류한다. 같은 실행에서 다시 부르지 않는다", async () => {
  reset();
  let calls = 0;
  globalThis.fetch = async () => { calls++; return { ok: false, status: 429, json: async () => ({}) }; };
  await store.saveSettings({ geminiKey: "k" });
  await store.savePage({ url: "https://a.com/1", title: "속초 맛집" });
  await store.savePage({ url: "https://a.com/2", title: "부산 맛집" });
  await store.processPending();
  assert.equal(folderOf("부산 맛집"), "맛집");
  assert.equal(calls, 1);
  assert.match(db.aiError, /한도/);
});

test("메일과 내부망 주소는 본문을 읽지 않는다", () => {
  const list = "mail.google.com\nhttps://corp.example.com/wiki";
  for (const u of ["https://mail.google.com/x", "https://a.corp.example.com", "http://localhost:3000", "http://192.168.0.1/", "http://wiki/", "http://nas.local"]) assert.equal(isPrivate(u, list), true, u);
  assert.equal(isPrivate("https://blog.naver.com/a", list), false);
  assert.equal(isPrivate("https://a.com", ""), false);
});

test("본문이 같은 사이트 프레임에 있으면 그 글을 쓴다. 광고 프레임은 무시한다", () => {
  const f = (host, text, about = "") => ({ host, text, about });
  assert.equal(joinFrames([f("blog.naver.com", "", "설명"), f("ads.com", "광고 광고 광고"), f("blog.naver.com", "진짜 글")]), "설명\n진짜 글");
  assert.equal(joinFrames([]), "");
});

test("틀린 키의 실제 오류 응답(배열)을 알아듣는다", async () => {
  globalThis.fetch = async () => ({ ok: false, status: 400, json: async () => [{ error: { code: 400, message: "API key not valid. Please pass a valid API key." } }] });
  await assert.rejects(checkKey("k"), /키가 맞지 않습니다/);
});

test("제목으로 알 수 있으면 본문을 보지 않고, 모를 때만 본문을 본다", async () => {
  reset();
  const prompts = [];
  const s = { clone: async () => s, destroy() {}, prompt: async (text, o) => {
    prompts.push(text);
    const names = o.responseConstraint.properties.folder.enum;
    return JSON.stringify({ folder: /맛집|물회/.test(text) && names.includes("맛집") ? "맛집" : "None of these" });
  } };
  globalThis.LanguageModel = { availability: async () => "available", create: async () => s };
  await store.savePage({ url: "https://a.com/1", title: "속초 맛집" }, "긴 본문");
  await store.processPending();
  assert.equal(folderOf("속초 맛집"), "맛집");
  assert.ok(prompts.every((p) => !p.includes("긴 본문")));
  await store.savePage({ url: "https://a.com/2", title: "오늘의 기록" }, "물회를 먹었다");
  await store.savePage({ url: "https://a.com/3", title: "메모" });
  await store.processPending();
  assert.equal(folderOf("오늘의 기록"), "맛집");
  assert.equal(folderOf("메모"), undefined);
});

// 순서(index)까지 흉내 내는 가짜 Chrome 북마크
function fakeBookmarks() {
  let n = 10;
  const bar = { id: "1", title: "북마크바", folderType: "bookmarks-bar", syncing: false, children: [] };
  const other = { id: "2", title: "기타 북마크", folderType: "other", syncing: false, children: [] };
  const root = { id: "0", children: [bar, other] };
  const find = (id, at = root) => at.id === id ? { node: at } : (at.children ?? []).reduce((hit, c) => hit ?? (c.id === id ? { node: c, parent: at } : find(id, c)), null);
  const view = (node, parent) => ({ ...node, parentId: parent?.id, index: parent?.children.indexOf(node), ...(node.children && { children: node.children.map((c) => view(c, node)) }) });
  chrome.bookmarks = {
    getTree: async () => [view(root)],
    getChildren: async (id) => find(id).node.children,
    create: async ({ parentId, index, title, url }) => {
      const node = { id: String(n++), title, ...(url ? { url, dateAdded: 1 } : { children: [] }) };
      const list = find(parentId).node.children;
      list.splice(index ?? list.length, 0, node);
      return { ...node, parentId };
    },
    move: async (id, { parentId, index }) => {
      const { node, parent } = find(id);
      const list = find(parentId).node.children;
      parent.children.splice(parent.children.indexOf(node), 1);
      list.splice(index ?? list.length, 0, node);
    },
    remove: async (id) => {
      const { node, parent } = find(id);
      if (node.children?.length) throw new Error("비어 있지 않음");
      parent.children.splice(parent.children.indexOf(node), 1);
    },
  };
  const shape = (node) => node.children ? { [node.title ?? "root"]: node.children.map(shape) } : node.title;
  return { bar, other, shape: () => JSON.stringify(shape(root)) };
}

async function seeded() {
  reset();
  const b = fakeBookmarks();
  await chrome.bookmarks.create({ parentId: "1", title: "속초 맛집", url: "https://a.com/1" });
  const f = await chrome.bookmarks.create({ parentId: "1", title: "일" });
  await chrome.bookmarks.create({ parentId: "1", title: "부산 맛집", url: "https://a.com/2" });
  await chrome.bookmarks.create({ parentId: f.id, title: "주간 회의", url: "https://a.com/3" });
  await chrome.bookmarks.create({ parentId: "2", title: "메모", url: "https://a.com/4" });
  await marks.pull();
  return { ...b, f };
}

test("정리안은 적용하기 전까지 실제 북마크를 바꾸지 않는다", async () => {
  const b = await seeded();
  const before = b.shape();
  assert.equal(marks.changes(db).length, 0);
  assert.equal(await marks.organize(false), 3);
  await store.processPending();
  await store.removeItem(db.items.find((i) => i.title === "메모").id);
  assert.equal(b.shape(), before);
  assert.deepEqual(marks.changes(db).map((c) => [c.type, c.title, c.from, c.to, c.isNew]), [
    ["move", "속초 맛집", "북마크바", "맛집", true], ["move", "부산 맛집", "북마크바", "맛집", true], ["remove", "메모", "기타 북마크", null, false]]);
});

test("고른 것만 적용하고, 되돌리면 순서까지 원래대로 돌아온다", async () => {
  const b = await seeded();
  const before = b.shape();
  await marks.organize(false);
  await store.processPending();
  await store.removeItem(db.items.find((i) => i.title === "메모").id);
  await store.savePage({ url: "https://new.com", title: "강릉 맛집" });
  await store.processPending();
  const list = marks.changes(db);
  const skip = list.find((c) => c.title === "부산 맛집").id;
  const r = await marks.commit(new Set(list.map((c) => c.id).filter((id) => id !== skip)));
  assert.deepEqual(r, { done: 3, failed: [] });
  assert.equal(b.shape(), JSON.stringify({ root: [{ 북마크바: [{ 일: ["주간 회의"] }, "부산 맛집", { 맛집: ["속초 맛집", "강릉 맛집"] }] }, { "기타 북마크": [] }] }));
  assert.deepEqual(marks.changes(db).map((c) => [c.title, c.isNew]), [["부산 맛집", false]], "고르지 않은 것은 정리안에 남는다");
  assert.equal(await marks.undoCommit(), 0);
  assert.equal(b.shape(), before);
  assert.ok(db.items.some((i) => i.title === "강릉 맛집" && !i.bookmarkId), "새로 저장한 링크는 초안에 남는다");
});

test("Chrome에서 바꾼 북마크를 따라가되 정리안은 지킨다", async () => {
  const b = await seeded();
  const at = (t) => db.items.find((i) => i.title === t);
  const mine = await store.saveFolder(null, "내 폴더", "");
  await store.moveItem(at("부산 맛집").id, mine.id);
  await chrome.bookmarks.move(at("속초 맛집").bookmarkId, { parentId: b.f.id });
  await chrome.bookmarks.move(at("부산 맛집").bookmarkId, { parentId: b.f.id });
  await chrome.bookmarks.remove(at("메모").bookmarkId);
  await marks.pull();
  assert.equal(folderOf("속초 맛집"), "일");
  assert.equal(folderOf("부산 맛집"), "내 폴더");
  assert.equal(at("메모"), undefined);
  await marks.discard();
  assert.equal(folderOf("부산 맛집"), "일");
  assert.equal(marks.changes(db).length, 0);
});

test("주소가 같은 북마크와 이름이 같은 폴더도 따로 다룬다", async () => {
  reset();
  fakeBookmarks();
  for (const parentId of ["1", "2"]) {
    const f = await chrome.bookmarks.create({ parentId, title: "맛집" });
    await chrome.bookmarks.create({ parentId: f.id, title: "같은 글", url: "https://a.com" });
  }
  await marks.pull();
  await marks.pull();
  assert.deepEqual(db.folders.map((f) => f.name), ["맛집", "맛집 (기타 북마크)"]);
  assert.equal(db.items.length, 2);
  assert.equal(marks.changes(db).length, 0);
});

test("AI가 폴더를 못 고르면 북마크가 있던 폴더에 그대로 둔다", async () => {
  await seeded();
  await marks.organize(true);
  await store.processPending();
  assert.equal(folderOf("주간 회의"), "일");
  assert.ok(!marks.changes(db).some((c) => c.title === "주간 회의"));
});
