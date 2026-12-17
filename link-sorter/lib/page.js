import { hostOf } from "./classify.js";

// 본문을 읽을 때만 필요한 권한. 설정에서 켤 때 요청한다.
export const PAGE_ACCESS = { origins: ["https://*/*", "http://*/*"] };
const READ_TIMEOUT = 3000;

// 페이지 안에서 실행된다. 이 함수 바깥의 값은 쓸 수 없다.
export function readDocument(doc = document) {
  const clean = (s) => (s ?? "").replace(/\s+/g, " ").trim();
  const meta = doc.querySelector('meta[name="description"], meta[property="og:description"]')?.content;
  const main = doc.querySelector("article, main, [role=main], .se-main-container") ?? doc.body;
  const copy = main?.cloneNode(true);
  copy?.querySelectorAll("script, style, noscript, template, nav, header, footer, aside, form, button, svg, iframe").forEach((n) => n.remove());
  return { host: doc.location?.hostname ?? "", about: clean(meta).slice(0, 300), text: clean(copy?.textContent).slice(0, 600) };
}

// 네이버 블로그처럼 본문이 같은 사이트의 프레임 안에 있는 곳이 있어, 가장 긴 글을 고른다
export function joinFrames([top, ...frames]) {
  if (!top) return "";
  const text = [top, ...frames.filter((f) => f?.host === top.host)].map((f) => f.text).sort((a, b) => b.length - a.length)[0];
  return [top.about, text].filter(Boolean).join("\n");
}

// 메일·문서처럼 사용자가 정한 곳과 회사 내부망 주소는 본문을 읽지 않는다
export function isPrivate(url, list) {
  const host = hostOf(url);
  if (!host.includes(".") || /^[\d.]+$|^\[|\.(local|internal|corp|lan|home)$/.test(host)) return true;
  return list.split(/[\s,]+/).map((s) => hostOf(s.includes("://") ? s : `https://${s}`)).some((h) => h && (host === h || host.endsWith("." + h)));
}

// 읽지 못해도 저장은 되어야 하므로 실패하면 빈 글을 돌려준다
export async function readExcerpt(tab, settings) {
  if (!settings.readPage || !tab?.id || isPrivate(tab.url, settings.privateHosts)) return "";
  try {
    const run = chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: readDocument });
    const results = await Promise.race([run, new Promise((resolve) => setTimeout(resolve, READ_TIMEOUT, []))]);
    return joinFrames(results.sort((a, b) => a.frameId - b.frameId).map((r) => r.result));
  } catch (e) {
    console.warn("본문을 읽지 못해 제목으로 분류합니다.", e);
    return "";
  }
}
