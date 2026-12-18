/**
 * Minimal Grayjay plugin runtime for local testing.
 *
 * Loads Grayjay's real `source.js` (class definitions, pagers, exceptions)
 * at a pinned commit, then the plugin script, inside a node:vm context with
 * stubbed `bridge`, `http` and `utility` packages. Grayjay's Http package is
 * synchronous, so requests are made with a blocking `curl` subprocess.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

const GRAYJAY_COMMIT = "09bff89db1e50e3086e17d9b34a6d7dd3b906474";
const SOURCE_JS_URL = `https://raw.githubusercontent.com/futo-org/grayjay-android/${GRAYJAY_COMMIT}/app/src/main/assets/scripts/source.js`;
const ROOT = join(import.meta.dir, "..");
const CACHE_DIR = join(import.meta.dir, ".cache");

export type HttpResponse = {
  url: string;
  code: number;
  body: string;
  headers: Record<string, string[]>;
  isOk: boolean;
};

export type RequestLogEntry = { method: string; url: string; code: number; auth: boolean };

async function grayjaySourceJs(): Promise<string> {
  const cached = join(CACHE_DIR, `source-${GRAYJAY_COMMIT}.js`);
  if (existsSync(cached)) return readFileSync(cached, "utf8");
  const res = await fetch(SOURCE_JS_URL);
  if (!res.ok) throw new Error(`Could not download Grayjay source.js (${res.status})`);
  const text = await res.text();
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(cached, text);
  return text;
}

/** Cookie jar keyed by registrable domain (last two labels), like Grayjay's ".domain" wildcard. */
export class CookieJar {
  private jar = new Map<string, Map<string, string>>();

  static domainOf(url: string): string {
    return new URL(url).hostname.split(".").slice(-2).join(".");
  }

  set(domain: string, name: string, value: string) {
    if (!this.jar.has(domain)) this.jar.set(domain, new Map());
    this.jar.get(domain)!.set(name, value);
  }

  header(url: string): string {
    const cookies = this.jar.get(CookieJar.domainOf(url));
    if (!cookies) return "";
    return [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  absorb(url: string, setCookies: string[]) {
    const domain = CookieJar.domainOf(url);
    for (const raw of setCookies) {
      const [pair, ...attrs] = raw.split(";");
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const expired = attrs.some((a) => /max-age=0\b/i.test(a.trim())) || value === "deleted";
      if (expired) this.jar.get(domain)?.delete(name);
      else this.set(domain, name, value);
    }
  }

  names(domain: string): string[] {
    return [...(this.jar.get(domain)?.keys() ?? [])];
  }
}

/**
 * Blocking HTTP request through curl. Redirects are followed here rather than
 * by curl so cookies set on each hop are applied to the next one, like
 * OkHttp's cookie jar in Grayjay (Anubis relies on this).
 */
export function curlRequest(
  method: string,
  url: string,
  headers: Record<string, string>,
  body: string | null,
  jar: CookieJar | null,
  log: RequestLogEntry[],
  auth: boolean,
): HttpResponse {
  let response = curlOnce(method, url, headers, body, jar, log, auth);
  for (let hop = 0; hop < 10 && response.code >= 300 && response.code < 400 && response.headers["location"]; hop++) {
    const next = new URL(response.headers["location"][0], response.url).toString();
    const keepMethod = response.code === 307 || response.code === 308;
    response = curlOnce(keepMethod ? method : "GET", next, headers, keepMethod ? body : null, jar, log, auth);
  }
  return response;
}

function curlOnce(
  method: string,
  url: string,
  headers: Record<string, string>,
  body: string | null,
  jar: CookieJar | null,
  log: RequestLogEntry[],
  auth: boolean,
): HttpResponse {
  const dir = mkdtempSync(join(tmpdir(), "gj-http-"));
  try {
    const headerFile = join(dir, "headers");
    const bodyFile = join(dir, "body");
    const args = ["curl", "-sS", "--compressed", "--max-time", "60", "-X", method, "-D", headerFile, "-o", bodyFile, "-w", "%{http_code} %{url_effective}"];
    const allHeaders: Record<string, string> = { ...headers };
    const cookie = jar?.header(url);
    if (cookie) allHeaders["Cookie"] = cookie;
    for (const [k, v] of Object.entries(allHeaders)) args.push("-H", `${k}: ${v}`);
    if (body !== null) args.push("--data-binary", "@-");
    args.push(url);
    const proc = Bun.spawnSync(args, { stdin: body !== null ? Buffer.from(body) : undefined });
    const [codeStr, finalUrl] = proc.stdout.toString().split(" ");
    const code = parseInt(codeStr, 10) || 0;
    const headerText = existsSync(headerFile) ? readFileSync(headerFile, "utf8") : "";
    const responseHeaders: Record<string, string[]> = {};
    const setCookies: string[] = [];
    for (const line of headerText.split(/\r?\n/)) {
      const idx = line.indexOf(":");
      if (idx <= 0 || line.startsWith("HTTP/")) continue;
      const key = line.slice(0, idx).trim().toLowerCase();
      const value = line.slice(idx + 1).trim();
      (responseHeaders[key] ??= []).push(value);
      if (key === "set-cookie") setCookies.push(value);
    }
    jar?.absorb(url, setCookies);
    const responseBody = existsSync(bodyFile) ? readFileSync(bodyFile, "utf8") : "";
    log.push({ method, url, code, auth });
    return { url: finalUrl || url, code, body: responseBody, headers: responseHeaders, isOk: code >= 200 && code < 300 };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export type PluginOptions = {
  settings?: Record<string, unknown>;
  /** Cookies of a logged-in session; when set, the auth client uses them and bridge.isLoggedIn() is true. */
  authCookies?: CookieJar | null;
  /** bridge.buildPlatform: "android" (default) or "desktop". */
  platform?: "android" | "desktop";
};

export type LoadedPlugin = {
  source: any;
  context: vm.Context;
  requests: RequestLogEntry[];
  logs: string[];
  config: any;
};

export async function loadPlugin(options: PluginOptions = {}): Promise<LoadedPlugin> {
  const config = JSON.parse(readFileSync(join(ROOT, "RezkaConfig.json"), "utf8"));
  const script = readFileSync(join(ROOT, "RezkaScript.js"), "utf8");
  const sourceJs = await grayjaySourceJs();

  const requests: RequestLogEntry[] = [];
  const logs: string[] = [];
  const anonJar = new CookieJar();
  const authJar = options.authCookies ?? new CookieJar();
  const loggedIn = !!options.authCookies;

  const isAllowed = (url: string) => {
    const host = new URL(url).hostname.toLowerCase();
    return config.allowUrls.some((rule: string) => rule === "everywhere" || rule === host || (rule.startsWith(".") && (host.endsWith(rule) || host === rule.slice(1))));
  };

  const doRequest = (method: string, url: string, body: string | null, headers: Record<string, string> = {}, useAuth = false) => {
    if (!isAllowed(url)) throw new Error(`Plugin requested a URL outside allowUrls: ${url}`);
    return curlRequest(method, url, headers ?? {}, body, useAuth && loggedIn ? authJar : anonJar, requests, useAuth && loggedIn);
  };

  const http = {
    GET: (url: string, headers?: Record<string, string>, useAuth?: boolean) => doRequest("GET", url, null, headers, useAuth),
    POST: (url: string, body: string, headers?: Record<string, string>, useAuth?: boolean) => doRequest("POST", url, body ?? "", headers, useAuth),
    request: (method: string, url: string, headers?: Record<string, string>, useAuth?: boolean) => doRequest(method, url, null, headers, useAuth),
    requestWithBody: (method: string, url: string, body: string, headers?: Record<string, string>, useAuth?: boolean) => doRequest(method, url, body, headers, useAuth),
    batch() {
      const queued: Array<() => HttpResponse> = [];
      const builder = {
        GET: (url: string, headers?: Record<string, string>, useAuth?: boolean) => (queued.push(() => http.GET(url, headers, useAuth)), builder),
        POST: (url: string, body: string, headers?: Record<string, string>, useAuth?: boolean) => (queued.push(() => http.POST(url, body, headers, useAuth)), builder),
        request: (method: string, url: string, headers?: Record<string, string>, useAuth?: boolean) => (queued.push(() => http.request(method, url, headers, useAuth)), builder),
        requestWithBody: (method: string, url: string, body: string, headers?: Record<string, string>, useAuth?: boolean) =>
          (queued.push(() => http.requestWithBody(method, url, body, headers, useAuth)), builder),
        execute: () => queued.map((fn) => fn()),
      };
      return builder;
    },
  };

  const bridge = {
    log: (s: string) => logs.push(String(s)),
    isLoggedIn: () => loggedIn,
    toast: (s: string) => logs.push(`[toast] ${s}`),
    devSubmit: () => {},
    throwTest: (s: string) => {
      throw new Error(s);
    },
    hasPackage: (name: string) => config.packages.includes(name),
    buildVersion: 999,
    buildPlatform: options.platform ?? "android",
  };

  const utility = {
    sha256String: (s: string) => createHash("sha256").update(s, "utf8").digest("hex"),
    md5String: (s: string) => createHash("md5").update(s, "utf8").digest("hex"),
    randomUUID: () => crypto.randomUUID(),
  };

  const context = vm.createContext({ bridge, http, utility, console });
  vm.runInContext(sourceJs, context, { filename: "grayjay-source.js" });
  vm.runInContext(script, context, { filename: "RezkaScript.js" });
  const source = vm.runInContext("source", context);
  source.enable(config, options.settings ?? {}, null);
  return { source, context, requests, logs, config };
}

/** Parses KEY=VALUE lines without shell interpretation (values may contain any character). */
export function readEnvFile(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const idx = line.indexOf("=");
    if (idx <= 0 || line.trimStart().startsWith("#")) continue;
    out[line.slice(0, idx).trim()] = line.slice(idx + 1).replace(/\r$/, "");
  }
  return out;
}

/** Logs in through rezka's ajax endpoint and returns the session cookies. Never logs the credentials. */
export function loginRezka(base: string, login: string, password: string, userAgent: string): CookieJar {
  const jar = new CookieJar();
  const body = new URLSearchParams({ login_name: login, login_password: password, login_not_save: "0" }).toString();
  const res = curlRequest(
    "POST",
    `${base}/ajax/login/`,
    { "User-Agent": userAgent, "X-Requested-With": "XMLHttpRequest", "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", Referer: `${base}/` },
    body,
    jar,
    [],
    false,
  );
  let ok = false;
  try {
    ok = JSON.parse(res.body).success === true;
  } catch {}
  if (!ok) throw new Error(`rezka login failed (HTTP ${res.code})`);
  return jar;
}
