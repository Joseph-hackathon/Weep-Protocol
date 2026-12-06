import { GoogleGenerativeAI, GoogleGenerativeAIAbortError, type ResponseSchema } from "@google/generative-ai";

/**
 * One structured Gemini read, shared by Send and the Merchant Portal.
 * Newest model first; GEMINI_MODEL can pin one. If a model hasn't answered after HEDGE_MS, the next one starts
 * alongside it and the first good answer wins, so one slow model never holds the page up. Within a model: a
 * missing or refused model (404, 403) or a timeout ends that model's turn; a passing error (busy, server error,
 * an answer that isn't the JSON asked for) gets one more try after a short pause. A bad request (400) fails.
 *
 * Reading a sentence into rows needs little reasoning, so each model is asked to think as little as it can
 * (most of a read's time was thinking). A model that rejects a level is asked with the next one, then with no
 * setting at all, and the level that worked is remembered for later reads on this server.
 */
const MODELS = [process.env.GEMINI_MODEL, "gemini-3.8-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite"].filter(Boolean) as string[];
const TIMEOUT_MS = 20_000;
const HEDGE_MS = 5_000; // a read normally takes 2–6 s
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LEVELS = ["minimal", "low", null] as const;
const levelFor = new Map<string, number>(); // model → index into LEVELS that it accepts
const rejectsThinking = (e: unknown) => (e as { status?: number }).status === 400 && /thinking/i.test(String((e as Error).message));

export async function readJson<T>(key: string, instructions: string, schema: ResponseSchema, prompt: string): Promise<T> {
  const ai = new GoogleGenerativeAI(key);
  let settled = false;

  const ask = async (name: string): Promise<T> => {
    let last: unknown;
    for (let attempt = 0; attempt < 2 && !settled; attempt++) {
      const level = LEVELS[levelFor.get(name) ?? 0];
      try {
        // thinkingConfig isn't in this SDK's types; it is passed through to the API as written
        const generationConfig = { responseMimeType: "application/json", responseSchema: schema, temperature: 0, ...(level ? { thinkingConfig: { thinkingLevel: level } } : {}) };
        const model = ai.getGenerativeModel({ model: name, systemInstruction: instructions, generationConfig }, { timeout: TIMEOUT_MS });
        return JSON.parse((await model.generateContent(prompt)).response.text()) as T;
      } catch (e) {
        last = e;
        if (level && rejectsThinking(e)) { levelFor.set(name, (levelFor.get(name) ?? 0) + 1); attempt--; continue; }
        const status = (e as { status?: number }).status;
        if (status === 400 || status === 404 || status === 403 || e instanceof GoogleGenerativeAIAbortError) throw e;
        if (attempt === 0) await pause(300 + Math.random() * 500);
      }
    }
    throw last ?? new Error("superseded");
  };

  // Model i starts after i × HEDGE_MS, or as soon as every earlier model has failed
  const runs: Promise<T>[] = [];
  for (const [i, name] of MODELS.entries()) {
    const earlier = Promise.allSettled(runs.slice());
    runs.push((async () => {
      await Promise.race([pause(i * HEDGE_MS), earlier]);
      if (settled) throw new Error("superseded");
      return ask(name);
    })());
  }
  try {
    const answer = await Promise.any(runs);
    settled = true;
    return answer;
  } catch (e) {
    const errors = (e as AggregateError).errors ?? [e];
    throw errors.find((x) => (x as { status?: number }).status === 400) ?? errors.find((x) => (x as Error)?.message !== "superseded") ?? e;
  }
}
