// 사용자가 자기 API 키를 넣었을 때만 쓴다.
// https://aistudio.google.com/docs/interactions
const URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const MODEL = "gemini-3.8-flash";
const TIMEOUT = 30000;

export async function askGemini(key, system, input, schema) {
  let res;
  try {
    res = await fetch(URL, {
      method: "POST",
      headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(TIMEOUT),
      body: JSON.stringify({
        model: MODEL,
        system_instruction: system,
        input,
        response_format: { type: "text", mime_type: "application/json", schema },
        generation_config: { thinking_level: "low" },
        store: false, // 기본값은 Google 서버에 요청을 보관한다
      }),
    });
  } catch (e) {
    throw new Error(e.name === "TimeoutError" ? "Gemini가 제때 답하지 않았습니다." : "Gemini에 연결하지 못했습니다. 인터넷 연결을 확인하세요.");
  }
  const [body = {}] = [].concat(await res.json().catch(() => ({}))); // 오류는 배열에 담겨 온다
  if (!res.ok) throw new Error(explain(res.status, body.error?.message ?? ""));
  const text = body.steps?.filter((s) => s.type === "model_output").flatMap((s) => s.content ?? []).find((c) => c.type === "text")?.text;
  if (!text) throw new Error("Gemini가 답을 주지 않았습니다.");
  return JSON.parse(text);
}

function explain(status, message) {
  if (status === 401 || status === 403 || /api key/i.test(message)) return "Gemini API 키가 맞지 않습니다. 새로 만든 키라면 1분쯤 뒤에 다시 해 보세요.";
  if (status === 429) return "Gemini 사용 한도를 넘었습니다.";
  return `Gemini 오류 (${status}) ${message.slice(0, 120)}`;
}

export const checkKey = (key) => askGemini(key, "Answer with ok set to true.", "ping",
  { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] });
