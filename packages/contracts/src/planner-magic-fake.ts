/**
 * Fork (WP-MAGIC, docs/fork/FEATURES.md "Magic Lines ✦"): a deterministic fake provider for Magic Lines, for
 * tests, stories, the browser preview and the E2E's fake Codex. Never used by the app itself. It answers the way
 * the real bot is asked to (the same JSON shape), from small tables: food calories, money, durations, to-dos and
 * meetings, and two known wrong facts.
 */
const FOOD: [RegExp, number][] = [
  [/\beggs?\b/u, 78],
  [/\bslices? of toast|\btoast\b/u, 80],
  [/\bburrito\b/u, 650],
  [/\bapples?\b/u, 95],
  [/\bbananas?\b/u, 105],
  [/\bcoffees?\b/u, 10],
  [/\boat(meal|s)\b/u, 150],
  [/\bsalad\b/u, 220],
  [/\bpizza\b/u, 285],
  [/\brice\b/u, 205],
  [/\byogh?urt\b/u, 100],
  [/\bsandwich\b/u, 350],
  [/\bsteak\b/u, 680],
  [/\bsoup\b/u, 180],
  [/\bcookies?\b/u, 150],
];

const CURRENCY: Record<string, string> = {
  usd: "USD",
  $: "USD",
  eur: "EUR",
  euro: "EUR",
  "€": "EUR",
  huf: "HUF",
  ft: "HUF",
};
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

interface FakeLine {
  id: string;
  text: string;
  section?: string | undefined;
  hint?: string | undefined;
}

function isFakeLine(value: unknown): value is FakeLine {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    "text" in value &&
    typeof value.id === "string" &&
    typeof value.text === "string"
  );
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function dayWord(text: string, today: string): string | null {
  if (/\btoday\b/u.test(text)) return today;
  if (/\btomorrow\b/u.test(text)) return addDays(today, 1);
  const weekday = WEEKDAYS.findIndex((day) => new RegExp(`\\b${day}\\b`, "u").test(text));
  if (weekday < 0) return null;
  const current = new Date(`${today}T12:00:00Z`).getUTCDay();
  return addDays(today, (weekday - current + 7) % 7 || 7);
}

function clock(text: string): string | null {
  const match = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/u.exec(text) ?? /\b(\d{1,2}):(\d{2})\b/u.exec(text);
  if (!match) return null;
  let hour = Number(match[1]);
  if (match[3] === "pm" && hour < 12) hour += 12;
  if (match[3] === "am" && hour === 12) hour = 0;
  return `${String(hour).padStart(2, "0")}:${match[2] ?? "00"}`;
}

const NONE = {
  kind: "none",
  value: null,
  unit: null,
  estimate: false,
  text: null,
  fixLine: null,
  why: null,
  title: null,
  date: null,
  time: null,
  minutes: null,
};

/** The fake provider: one raw answer per line, in the bot's JSON shape. */
export function fakeMagicAnswers(input: { lines: readonly FakeLine[]; prompt: string; today: string }) {
  const calories = /calori|kcal/iu.test(input.prompt);
  const budget = /budget|expense|income/iu.test(input.prompt);
  return input.lines.map((line) => {
    const text = `${line.text} ${line.hint ?? ""}`.toLowerCase();
    const section = (line.section ?? "").toLowerCase();
    const base = { ...NONE, id: line.id };
    if (/eiffel tower.*\b500\s?m\b/u.test(text))
      return {
        ...base,
        kind: "fix",
        text: "The Eiffel Tower is about 330 m tall",
        fixLine: line.text.replace(/500\s?m/u, "~330m"),
        why: "The Eiffel Tower is about 330 m tall including its antennas, not 500 m.",
      };
    if (/\bbtc\b.*\b10000\b/u.test(text))
      return {
        ...base,
        kind: "fix",
        text: "Bitcoin is ~$60,900–$63,400 today, not $10,000",
        fixLine: line.text.replace(/10000/u, "~60900–63400"),
        why: "Today's Bitcoin price is roughly $60,900 to $63,400 depending on the exchange; the note says $10,000.",
      };
    const money = /(?:^|\s)(\d[\d,.]*)\s*(usd|eur|euro|huf|ft|\$|€)(?:\s|$)|(?:^|\s)([$€])\s?(\d[\d,.]*)/u.exec(text);
    if (money && (budget || /usd|eur|\$|€|huf/u.test(text))) {
      const amount = Number((money[1] ?? money[4] ?? "0").replace(/,/gu, ""));
      const code = CURRENCY[(money[2] ?? money[3] ?? "usd").toLowerCase()] ?? "USD";
      const income = /income|salary|earn|paid me|invoice/u.test(`${section} ${text}`);
      return { ...base, kind: "value", value: income ? amount : -amount, unit: code, estimate: false };
    }
    const duration = /(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|min)\b/u.exec(text);
    if (duration && !/\b(call|meet|meeting with)\b.*\b(by|at|on)\b/u.test(text)) {
      const amount = Number(duration[1]);
      const minutes = /^h/u.test(duration[2] ?? "") ? amount * 60 : amount;
      return { ...base, kind: "value", value: minutes, unit: "min", estimate: false };
    }
    const day = dayWord(text, input.today);
    const time = clock(text);
    if (day && time && /\b(call|meet|meeting|lunch|dinner|appointment|interview)\b/u.test(text)) {
      const title = line.text.replace(/\b(by|on|at)\b.*$/iu, "").trim();
      return {
        ...base,
        kind: "event",
        title: title.charAt(0).toUpperCase() + title.slice(1),
        date: day,
        time,
        minutes: 30,
      };
    }
    if (/^(call|email|buy|send|book|fix|finish|pay|renew|order|write)\b/u.test(text.trim()))
      return { ...base, kind: "task", title: line.text.trim(), date: day ?? addDays(input.today, 1) };
    if (calories || /\b(breakfast|lunch|dinner|snack|meal)\b/u.test(section)) {
      let total = 0;
      for (const [pattern, kcal] of FOOD) {
        const match = new RegExp(`(\\d+)?\\s*(?:\\w+\\s)?(?:${pattern.source})`, "u").exec(text);
        if (!match) continue;
        const count = Number(match[1] ?? 1);
        total += kcal * (Number.isFinite(count) && count > 0 ? count : 1);
      }
      if (total > 0) return { ...base, kind: "value", value: total, unit: "kcal", estimate: true };
      if (calories && /\d/u.test(text)) return { ...base, kind: "question", text: "Which food is this?" };
    }
    return base;
  });
}

/** The fake provider behind a real prompt (the E2E's fake Codex): reads the lines and the day out of it. */
export function fakeMagicReply(prompt: string): string {
  const today = /Today is \w+, (\d{4}-\d{2}-\d{2})/u.exec(prompt)?.[1] ?? new Date().toISOString().slice(0, 10);
  const linesAt = prompt.indexOf("Lines (JSON):\n");
  const json = linesAt >= 0 ? (prompt.slice(linesAt + 14).split("\n")[0] ?? "[]") : "[]";
  const parsed = JSON.parse(json);
  const lines = Array.isArray(parsed) ? parsed.filter(isFakeLine) : [];
  const instructions = prompt.slice(0, linesAt);
  return JSON.stringify({ answers: fakeMagicAnswers({ lines, prompt: instructions, today }) });
}
