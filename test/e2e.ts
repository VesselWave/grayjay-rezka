/**
 * Live end-to-end check against rezka.ag.
 *
 *   bun test/e2e.ts            # guest + logged-in runs (needs .secrets/rezka.env)
 *   bun test/e2e.ts --guest    # guest run only
 *
 * For each public-domain film it searches rezka, opens the details, lists
 * qualities and voiceovers, and range-requests the stream URLs. Credentials
 * are read from .secrets/rezka.env (REZKA_LOGIN, REZKA_PASSWORD) and never
 * printed.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { type LoadedPlugin, loadPlugin, loginRezka, readEnvFile } from "./runtime";

const ROOT = join(import.meta.dir, "..");
const BASE = "https://rezka.ag";
const PLUGIN_UA = "Grayjay/1.0 (Rezka plugin)";
// User agent ExoPlayer sends in Grayjay (FutoVideoPlayerBase.DEFAULT_USER_AGENT).
const PLAYER_UA = "Mozilla/5.0 (Windows NT 10.0; rv:91.0) Gecko/20100101 Firefox/91.0";
const BROWSER_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

// https://publicdomainmovies.info/top-movies/
// `ru` is a fallback query with the usual Russian release title.
const PUBLIC_DOMAIN_FILMS = [
  { title: "Bloody Pit of Horror", year: 1965, ru: "Кровавая бездна ужаса" },
  { title: "She Shoulda Said No", year: 1949, ru: "Ей следовало сказать нет" },
  { title: "The Sadist", year: 1963, ru: "Садист" },
  { title: "Maniac", year: 1934, ru: "Маньяк" },
  { title: "Ben-Hur: A Tale of the Christ", year: 1925, ru: "Бен-Гур" },
  { title: "Charade", year: 1963, ru: "Шарада" },
  { title: "In the Land of the Head Hunters", year: 1914, ru: "В стране охотников за головами" },
  { title: "Night of the Living Dead", year: 1968, ru: "Ночь живых мертвецов" },
  { title: "Attack of the Giant Leeches", year: 1959, ru: "Атака гигантских пиявок" },
  { title: "Plan 9 from Outer Space", year: 1959, ru: "План 9 из открытого космоса" },
];
// rezka sometimes lists the production year rather than the release year (Plan 9: 1957 vs 1959).
const YEAR_TOLERANCE = 2;

type FilmResult = {
  title: string;
  year: number;
  rezkaUrl?: string;
  rezkaTitle?: string;
  error?: string;
  translators?: string[];
  preferred?: string;
  qualities?: string[];
  sourceCount?: number;
  subtitles?: number;
  playable?: { ok: number; total: number; failures: string[] };
};

function pagerItems(pager: any, pages = 1): any[] {
  const items = [...pager.results];
  for (let i = 1; i < pages && pager.hasMore; i++) {
    pager = pager.nextPage() ?? pager;
    items.push(...pager.results);
  }
  return items;
}

async function rangeCheck(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { headers: { Range: "bytes=0-1", "User-Agent": PLAYER_UA }, redirect: "follow" });
    await res.arrayBuffer();
    const type = res.headers.get("content-type") ?? "";
    if (res.status === 206 && type.startsWith("video/")) return null;
    return `HTTP ${res.status} ${type}`;
  } catch (e) {
    return String(e);
  }
}

function searchCandidates(plugin: LoadedPlugin, query: string, year: number): any[] {
  const items = pagerItems(plugin.source.search(query, null, null, {}, null), 2);
  const yearOf = (it: any) => new Date(it.datetime * 1000).getUTCFullYear();
  const candidates = items.filter((it) => it.plugin_type === "PlatformVideo" && Math.abs(yearOf(it) - year) <= YEAR_TOLERANCE);
  candidates.sort((a, b) => Math.abs(yearOf(a) - year) - Math.abs(yearOf(b) - year));
  return candidates.slice(0, 3);
}

const normalize = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The details description starts with the original (English) title; use it to reject look-alike matches. */
function isSameFilm(details: any, title: string): boolean {
  const originalTitle = normalize(String(details.description).split("\n")[0]);
  const wanted = normalize(title);
  return originalTitle.includes(wanted) || wanted.includes(originalTitle.replace(/\s*\d{4}$/, ""));
}

async function checkFilm(
  plugin: LoadedPlugin,
  film: { title: string; year: number; ru: string },
  checkStreams: boolean,
): Promise<FilmResult> {
  const result: FilmResult = { title: film.title, year: film.year };
  let match: any = null;
  let details: any = null;
  let detailsError: string | null = null;
  const seen = new Set<string>();
  for (const candidate of [...searchCandidates(plugin, film.title, film.year), ...searchCandidates(plugin, film.ru, film.year)]) {
    if (seen.has(candidate.url)) continue;
    seen.add(candidate.url);
    try {
      const d = plugin.source.getContentDetails(candidate.url);
      if (!isSameFilm(d, film.title)) continue;
      match = candidate;
      details = d;
      break;
    } catch (e: any) {
      // Guests are region-blocked before the description can be checked; accept an exact-year match then.
      if (new Date(candidate.datetime * 1000).getUTCFullYear() === film.year || candidate.name === film.ru) {
        match = candidate;
        detailsError = `${e.plugin_type ?? e.name}: ${e.msg ?? e.message}`;
        break;
      }
    }
  }
  if (!match) {
    result.error = `not on rezka (searched "${film.title}" and "${film.ru}")`;
    return result;
  }
  result.rezkaUrl = match.url;
  result.rezkaTitle = match.name;
  if (detailsError) {
    result.error = detailsError;
    return result;
  }
  const sources = details.video.videoSources as any[];
  result.sourceCount = sources.length;
  result.translators = [...new Set(sources.map((s) => s.language))];
  result.preferred = sources.find((s) => s.original)?.language;
  result.qualities = [...new Set(sources.map((s) => s.name.split(" · ")[0]))];
  result.subtitles = details.subtitles.length;

  for (const field of ["name", "description", "duration", "url"]) {
    if (!details[field]) result.error = `details missing ${field}`;
  }
  if (!details.thumbnails.sources.length) result.error = "details missing poster";

  if (checkStreams) {
    // Every quality of the preferred voiceover + the first quality of every other voiceover.
    const toCheck = sources.filter((s) => s.original);
    for (const lang of result.translators) {
      if (lang !== result.preferred) toCheck.push(sources.find((s) => s.language === lang));
    }
    const outcomes = await Promise.all(toCheck.map(async (s) => ({ s, err: await rangeCheck(s.url) })));
    const failures = outcomes.filter((o) => o.err).map((o) => `${o.s.name}: ${o.err}`);
    result.playable = { ok: outcomes.length - failures.length, total: outcomes.length, failures };
  }
  return result;
}

function printTable(label: string, results: FilmResult[]) {
  console.log(`\n### ${label}\n`);
  console.log("| Film | rezka | Voiceovers | Qualities | Streams OK |");
  console.log("|---|---|---|---|---|");
  for (const r of results) {
    const rezka = r.rezkaUrl ? `[${r.rezkaTitle}](${r.rezkaUrl})` : "—";
    if (r.error && !r.sourceCount) {
      console.log(`| ${r.title} (${r.year}) | ${rezka} | ${r.error} | | |`);
      continue;
    }
    const tr = r.translators?.map((t) => (t === r.preferred ? `**${t}**` : t)).join(", ");
    const ok = r.playable ? `${r.playable.ok}/${r.playable.total}` : "n/a";
    console.log(`| ${r.title} (${r.year}) | ${rezka} | ${tr} | ${r.qualities?.join(", ")} | ${ok}${r.error ? ` ⚠ ${r.error}` : ""} |`);
  }
  for (const r of results) for (const f of r.playable?.failures ?? []) console.log(`  stream failure — ${r.title}: ${f}`);
}

async function runSuite(label: string, plugin: LoadedPlugin, checkStreams: boolean) {
  console.log(`\n## ${label}`);
  const home = pagerItems(plugin.source.getHome(null), 2);
  console.log(`home: ${home.length} items over 2 pages, e.g. ${home.slice(0, 3).map((i) => i.name).join(" / ")}`);
  if (home.length < 20) throw new Error("home feed returned too few items");

  const results: FilmResult[] = [];
  for (const film of PUBLIC_DOMAIN_FILMS) {
    results.push(await checkFilm(plugin, film, checkStreams));
    process.stdout.write(".");
  }
  printTable(label, results);
  console.log(`requests made by the plugin: ${plugin.requests.length}`);
  return results;
}

async function checkSeries(plugin: LoadedPlugin) {
  const url = `${BASE}/series/horror/16954-sumerechnaya-zona-2002.html`;
  const playlist = plugin.source.getPlaylist(url);
  const episodes = playlist.contents.results;
  console.log(`\n## Series\nplaylist "${playlist.name}": ${episodes.length} episodes, first ${episodes[0]?.url}`);
  const details = plugin.source.getContentDetails(episodes[1].url);
  const sources = details.video.videoSources as any[];
  const err = await rangeCheck(sources[0].url);
  console.log(`episode "${details.name}": ${sources.length} sources, voiceovers ${[...new Set(sources.map((s) => s.language))].join(", ")}; first stream ${err ?? "OK"}`);
}

/** Requests a page with a browser UA (which triggers Anubis) and lets the plugin solve the challenge. */
function checkAnubis(plugin: LoadedPlugin) {
  const probe = vm.runInContext(
    `(function (url, ua) {
      const headers = Object.assign(pageHeaders(), { "User-Agent": ua });
      let r = http.GET(url, headers, false);
      const challenged = isAnubisChallenge(r.body);
      if (challenged) {
        solveAnubis(url, r.body, headers);
        r = http.GET(url, headers, false);
      }
      return { challenged: challenged, passed: !isAnubisChallenge(r.body) && r.body.indexOf("b-post__title") !== -1 };
    })`,
    plugin.context,
  );
  const out = probe(`${BASE}/films/horror/2099-noch-zhivyh-mertvecov-1968.html`, BROWSER_UA);
  console.log(`\n## Anubis\nbrowser UA challenged: ${out.challenged}, solved and page served: ${out.passed}`);
  if (out.challenged && !out.passed) throw new Error("Anubis solver failed");
}

const guestOnly = process.argv.includes("--guest");

const guest = await loadPlugin();
const guestResults = await runSuite("Guest", guest, true);
checkAnubis(guest);

let authResults: FilmResult[] = [];
if (!guestOnly) {
  const envPath = join(ROOT, ".secrets/rezka.env");
  if (!existsSync(envPath)) throw new Error("missing .secrets/rezka.env (or run with --guest)");
  const env = readEnvFile(envPath);
  const cookies = loginRezka(BASE, env.REZKA_LOGIN, env.REZKA_PASSWORD, PLUGIN_UA);
  console.log(`\nlogged in; session cookies: ${cookies.names("rezka.ag").join(", ")}`);
  const authed = await loadPlugin({ authCookies: cookies });
  authResults = await runSuite("Logged in", authed, true);
  await checkSeries(authed);

  console.log("\n## Guest vs logged in");
  for (let i = 0; i < PUBLIC_DOMAIN_FILMS.length; i++) {
    const g = guestResults[i];
    const a = authResults[i];
    if (!a.rezkaUrl) continue;
    console.log(`${a.title}: guest ${g.qualities?.join("/") || g.error} → logged in ${a.qualities?.join("/") || a.error}`);
  }
}

const cacheDir = join(import.meta.dir, ".cache");
mkdirSync(cacheDir, { recursive: true });
writeFileSync(join(cacheDir, "e2e-results.json"), JSON.stringify({ guest: guestResults, loggedIn: authResults }, null, 2));
