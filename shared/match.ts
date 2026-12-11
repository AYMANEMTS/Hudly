// Fuzzy matching for the launcher, shared by the core (projects, apps) and the UI (commands).

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "") // accents: é → e
    .replace(/[_\-.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * How well `query` matches `text`, 0 = not at all. Whole name > prefix > word start >
 * inside a word > initials ("vsc" → "Visual Studio Code").
 */
export function matchScore(query: string, text: string): number {
  const q = norm(query);
  const t = norm(text);
  if (!q || !t) return 0;
  if (t === q) return 100;
  if (t.startsWith(q)) return 80;
  const words = t.split(" ");
  if (words.some((w) => w.startsWith(q))) return 60;
  if (q.includes(" ") && q.split(" ").every((part) => words.some((w) => w.startsWith(part)))) return 55;
  if (t.includes(q)) return 40;
  const initials = words.map((w) => w[0]).join("");
  if (q.length >= 2 && initials.startsWith(q.replace(/ /g, ""))) return 30;
  return 0;
}
