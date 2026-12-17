const $ = (id) => document.getElementById(id);

$("folders").value = `개발 | Development
요리 | Cooking
쇼핑 | Shopping
여행 | Travel
뉴스 | News
금융 | Finance
건강 | Health
엔터테인먼트 | Entertainment`;

// 도메인만으로는 맞히기 어려운 항목(유튜브, 블로그 등)을 일부러 섞었다.
$("cases").value = `김치찌개 황금레시피, 이대로만 하세요 | https://www.youtube.com/watch?v=a1 | 요리
리액트 훅 완벽 정리 | https://www.youtube.com/watch?v=a2 | 개발
하루 10분 허리 통증 스트레칭 | https://www.youtube.com/watch?v=a3 | 건강
신곡 뮤직비디오 공식 티저 | https://www.youtube.com/watch?v=a4 | 엔터테인먼트
오사카 3박 4일 자유여행 코스 | https://blog.naver.com/b1 | 여행
에어프라이어 통삼겹 굽는 시간 | https://blog.naver.com/b2 | 요리
연말정산 환급 많이 받는 법 | https://blog.naver.com/b3 | 금융
도커 컴포즈로 로컬 DB 띄우기 | https://velog.io/@dev/c1 | 개발
파이썬 비동기 처리 이해하기 | https://tistory.com/c2 | 개발
무선 청소기 최저가 비교 | https://search.shopping.naver.com/d1 | 쇼핑
겨울 패딩 최대 70% 할인 | https://www.musinsa.com/d2 | 쇼핑
국회, 내년도 예산안 본회의 통과 | https://www.yna.co.kr/e1 | 뉴스
전국 대설특보, 출근길 교통 혼잡 | https://news.kbs.co.kr/e2 | 뉴스
ETF 초보자를 위한 분산투자 가이드 | https://brunch.co.kr/f1 | 금융
전세대출 금리 한눈에 비교 | https://www.banksalad.com/f2 | 금융
비타민 D 부족 증상과 권장 섭취량 | https://health.example.kr/g1 | 건강
이번 주 넷플릭스 신작 추천 | https://brunch.co.kr/h1 | 엔터테인먼트
제주 동쪽 숙소 추천 5곳 | https://brunch.co.kr/h2 | 여행
Understanding async/await in JavaScript | https://medium.com/i1 | 개발
Easy weeknight pasta in 20 minutes | https://medium.com/i2 | 요리
How to find cheap flights to Europe | https://www.reddit.com/i3 | 여행
Best noise-cancelling headphones deals | https://www.reddit.com/i4 | 쇼핑
Index funds explained for beginners | https://medium.com/i5 | 금융
How much sleep do adults really need? | https://medium.com/i6 | 건강`;

// Nano는 한국어를 공식 지원하지 않아 입력 언어를 en으로 선언하고 한국어를 그대로 넣는다.
const NANO_OPTIONS = {
  expectedInputs: [{ type: "text", languages: ["en"] }],
  expectedOutputs: [{ type: "text", languages: ["en"] }],
};
const TR_OPTIONS = { sourceLanguage: "ko", targetLanguage: "en" };
const STATES = { available: "사용 가능", downloadable: "내려받기 필요", downloading: "내려받는 중", unavailable: "이 PC에서 사용 불가" };
const hasKorean = (s) => /[가-힣]/.test(s);

let translator = null;
let controller = null;
const results = [];

function parseInputs() {
  const lines = (id) => $(id).value.split("\n").map((l) => l.trim()).filter(Boolean);
  const folders = lines("folders").map((l) => {
    const [ko, en] = l.split("|").map((s) => s.trim());
    if (!ko || !en) throw new Error(`폴더 형식 오류: ${l}`);
    return { ko, en };
  });
  const cases = lines("cases").map((l) => {
    const parts = l.split("|").map((s) => s.trim()); // 제목에 | 가 있을 수 있어 뒤에서부터 꺼낸다
    const expected = parts.pop();
    const url = parts.pop();
    const title = parts.join(" | ");
    if (!title || !folders.some((f) => f.ko === expected)) throw new Error(`항목 형식 또는 정답 폴더 오류: ${l}`);
    return { title, url, expected };
  });
  if (!folders.length || !cases.length) throw new Error("폴더와 테스트 항목을 입력하세요.");
  return { folders, cases };
}

async function refreshState() {
  for (const [id, name, options] of [["nanoState", "LanguageModel", NANO_OPTIONS], ["trState", "Translator", TR_OPTIONS]]) {
    try {
      $(id).textContent = name in self ? STATES[await self[name].availability(options)] : "이 브라우저에 API 없음";
    } catch (e) { $(id).textContent = `오류: ${e.message}`; }
  }
}

const monitorTo = (id) => (m) => m.addEventListener("downloadprogress", (e) => {
  $(id).textContent = `내려받는 중 ${Math.round(e.loaded * 100)}%`;
});

async function prepare(id, create) {
  try {
    $(id).textContent = "준비 중";
    const made = await create();
    await refreshState();
    return made;
  } catch (e) { $(id).textContent = `오류: ${e.name} ${e.message}`; return null; }
}

$("prepNano").onclick = async () => {
  const s = await prepare("nanoState", () => LanguageModel.create({ ...NANO_OPTIONS, monitor: monitorTo("nanoState") }));
  s?.destroy();
};
$("prepTr").onclick = async () => {
  translator = await prepare("trState", () => Translator.create({ ...TR_OPTIONS, monitor: monitorTo("trState") }));
};

async function classify(base, item, folders, translate, signal) {
  const started = performance.now();
  let session;
  try {
    const title = translate && hasKorean(item.title) ? await translator.translate(item.title, { signal }) : item.title;
    session = await base.clone({ signal }); // 앞 항목의 대화가 다음 답에 영향을 주지 않게 매번 복제
    const raw = await session.prompt(`Title: ${title}\nURL: ${item.url}`, {
      signal,
      responseConstraint: {
        type: "object",
        properties: { folder: { type: "string", enum: folders.map((f) => f.en) } },
        required: ["folder"],
        additionalProperties: false,
      },
    });
    const en = JSON.parse(raw).folder;
    return { title, answer: folders.find((f) => f.en === en)?.ko ?? en, ms: performance.now() - started };
  } catch (e) {
    if (signal.aborted) throw e;
    return { title: item.title, error: `${e.name}: ${e.message}`, ms: performance.now() - started };
  } finally { session?.destroy(); }
}

function addRow(tbody, cells, className) {
  const tr = $(tbody).insertRow();
  cells.forEach((c) => { tr.insertCell().textContent = c; });
  tr.cells[3].className = className;
}

function summarize(mode, list) {
  const right = list.filter((r) => r.answer === r.expected).length;
  const times = list.filter((r) => !r.error).map((r) => r.ms).sort((a, b) => a - b);
  const mid = times.length >> 1;
  const median = times.length % 2 ? times[mid] : (times[mid - 1] + times[mid]) / 2;
  const sec = (ms) => (times.length ? `${(ms / 1000).toFixed(2)}초` : "-");
  return [mode, `${right}/${list.length}`, `${Math.round((right / list.length) * 100)}%`, String(list.filter((r) => r.error).length), sec(median), sec(times.at(-1))];
}

async function run(mode, translate) {
  let base;
  const done = [];
  controller = new AbortController();
  const { signal } = controller;
  $("runKo").disabled = $("runEn").disabled = true;
  $("stop").disabled = false;
  try {
    const { folders, cases } = parseInputs();
    if (!("LanguageModel" in self)) throw new Error("이 브라우저에는 Nano API가 없습니다. 데스크톱 Chrome에서 여세요.");
    if (translate && !translator) throw new Error("먼저 '번역기 준비'를 누르세요.");
    $("status").textContent = "모델 불러오는 중";
    base = await LanguageModel.create({
      ...NANO_OPTIONS,
      signal,
      monitor: monitorTo("nanoState"),
      initialPrompts: [{ role: "system", content: `You sort bookmarks into folders. Choose the one folder that best matches the topic of the page, not the website it is hosted on. Folders: ${folders.map((f) => f.en).join(", ")}.` }],
    });
    for (const item of cases) {
      $("status").textContent = `${mode}: ${done.length + 1}/${cases.length}`;
      const r = { mode, expected: item.expected, ...(await classify(base, item, folders, translate, signal)) };
      done.push(r);
      const shown = r.title === item.title ? item.title : `${item.title} → ${r.title}`;
      addRow("rows", [mode, shown, r.expected, r.error ?? r.answer, `${(r.ms / 1000).toFixed(2)}초`], r.answer === r.expected ? "ok" : "bad");
    }
    $("status").textContent = "완료";
  } catch (e) {
    $("status").textContent = signal.aborted ? "중지했습니다." : `오류: ${e.message}`;
  } finally {
    base?.destroy();
    if (done.length) { results.push(...done); addRow("summary", summarize(mode, done), ""); }
    $("runKo").disabled = $("runEn").disabled = false;
    $("stop").disabled = true;
    refreshState();
  }
}

$("runKo").onclick = () => run("한국어 그대로", false);
$("runEn").onclick = () => run("영어로 번역", true);
$("stop").onclick = () => controller?.abort();
$("copy").onclick = async () => {
  const text = [...$("summary").rows, ...$("rows").rows].map((r) => [...r.cells].map((c) => c.textContent).join("\t")).join("\n");
  try { await navigator.clipboard.writeText(text); $("status").textContent = "결과를 복사했습니다."; }
  catch (e) { $("status").textContent = `복사 실패: ${e.message}`; }
};

refreshState();
