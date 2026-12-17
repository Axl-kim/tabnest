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

test("북마크를 가져오고 내보낸다", async () => {
  reset();
  const tree = [{ children: [{ title: "북마크바", children: [
    { title: "밖", url: "https://a.com/1" },
    { title: "일", children: [{ title: "<b>&", url: "https://a.com/2" }, { title: "하위", children: [{ title: "깊은", url: "https://a.com/3" }] }] },
    { title: "코드", url: "javascript:alert(1)" },
  ] }] }];
  assert.equal(await store.importTree(tree), 3);
  assert.equal(await store.importTree(tree), 0);
  assert.equal(folderOf("깊은"), "일 / 하위");
  assert.equal(db.items.find((i) => i.title === "밖").by, "pending");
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
  await store.retryUnsorted();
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
