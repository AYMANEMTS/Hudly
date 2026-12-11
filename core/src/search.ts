// Instant launcher: local results (projects, installed apps) while the user types, with no AI.
// Everything is in memory: projects come from the registry, apps from a cached Get-StartApps.

import type { SearchResult } from "../../shared/protocol.ts";
import { matchScore } from "../../shared/match.ts";
import { projectsOnThisPC } from "./projects.ts";

export { matchScore };
import { powershell } from "./tools/pc.ts";

export interface StartApp {
  name: string;
  /** The Start menu id, launched through shell:AppsFolder. */
  id: string;
}

const best = (query: string, texts: string[]) => Math.max(0, ...texts.map((t) => matchScore(query, t)));

// ── installed apps ───────────────────────────────────────────────────────────

let apps: StartApp[] = [];
let appsLoadedAt = 0;
let loading: Promise<void> | null = null;
const APPS_TTL = 10 * 60_000;

/** Reads the Start menu apps (~1.5 s), at most once per 10 minutes. */
export function refreshApps(force = false): Promise<void> {
  if (loading) return loading;
  if (!force && Date.now() - appsLoadedAt < APPS_TTL) return Promise.resolve();
  loading = powershell(
    "Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress",
    AbortSignal.timeout(20_000),
    20_000,
  )
    .then(({ code, output }) => {
      if (code !== 0 || !output) return;
      const raw = JSON.parse(output) as { Name: string; AppID: string }[] | { Name: string; AppID: string };
      apps = (Array.isArray(raw) ? raw : [raw])
        .filter((a) => a.Name && a.AppID)
        // Uninstallers and help links are noise in a launcher.
        .filter((a) => !/\b(uninstall|désinstaller|readme|help|website)\b/i.test(a.Name))
        .map((a) => ({ name: a.Name, id: a.AppID }));
      appsLoadedAt = Date.now();
    })
    .catch(() => {})
    .finally(() => {
      loading = null;
    });
  return loading;
}

export function appById(id: string): StartApp | undefined {
  return apps.find((a) => a.id === id);
}

/** For tests. */
export function setAppsForTest(list: StartApp[]): void {
  apps = list;
  appsLoadedAt = Date.now();
}

// ── search ───────────────────────────────────────────────────────────────────

const LIMIT = 8;

export function searchLocal(query: string): SearchResult[] {
  if (!query.trim()) return [];
  void refreshApps(); // stale cache: refresh in the background, answer with what we have

  const results: (SearchResult & { score: number })[] = [];
  for (const p of projectsOnThisPC()) {
    // Projects win a tie with apps: this is a launcher for developers.
    const score = best(query, [p.id, p.name, ...p.aliases]);
    if (!score) continue;
    p.checkouts.forEach((c, i) =>
      results.push({
        kind: "project",
        id: `${p.id}#${i}`,
        title: p.name,
        subtitle: `${c.env ? `${c.env} · ` : ""}${c.path}`,
        score: score + 1,
      }),
    );
  }
  for (const a of apps) {
    const score = matchScore(query, a.name);
    if (score) results.push({ kind: "app", id: a.id, title: a.name, subtitle: "", score });
  }
  return results
    .sort((x, y) => y.score - x.score || x.title.localeCompare(y.title))
    .slice(0, LIMIT)
    .map(({ score: _score, ...r }) => r);
}

/** Where a project result points, checked against the registry (never a path from the UI). */
export function projectPath(id: string): string | undefined {
  const [projectId, index] = id.split("#");
  return projectsOnThisPC().find((p) => p.id === projectId)?.checkouts[Number(index)]?.path;
}
