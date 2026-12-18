/**
 * Offline tests for the plugin's parsing helpers (no requests to rezka).
 * Run: bun test
 */
import { beforeAll, describe, expect, test } from "bun:test";
import vm from "node:vm";
import { loadPlugin, type LoadedPlugin } from "./runtime";

let plugin: LoadedPlugin;
const call = (fn: string, ...args: unknown[]) => vm.runInContext(fn, plugin.context)(...args);

beforeAll(async () => {
  plugin = await loadPlugin();
});

/** Builds an obfuscated stream string the way rezka does: "#h" + base64 with junk tokens and "//_//" separators. */
function obfuscate(plain: string, junk: string[]): string {
  const b64 = Buffer.from(plain, "utf8").toString("base64").replace(/=+$/, "");
  const chunk = Math.ceil(b64.length / (junk.length + 1));
  let out = "";
  for (let i = 0; i <= junk.length; i++) {
    out += b64.slice(i * chunk, (i + 1) * chunk);
    if (i < junk.length) out += "//_//" + Buffer.from(junk[i]).toString("base64");
  }
  return "#h" + out;
}

describe("decodeStreams", () => {
  const plain =
    "[360p]https://a.example/x/360.mp4:hls:manifest.m3u8 or https://a.example/x/360.mp4,[1080p Ultra]https://b.example/y/1080u.mp4:hls:manifest.m3u8 or https://b.example/y/1080u.mp4";

  test("passes plain stream lists through", () => {
    expect(call("decodeStreams", plain)).toBe(plain);
  });

  test("removes junk tokens and decodes base64", () => {
    const encoded = obfuscate(plain, ["$$!", "@#", "^^^", "!$"]);
    expect(encoded.startsWith("#h")).toBe(true);
    expect(encoded).toContain("//_//");
    expect(call("decodeStreams", encoded)).toBe(plain);
  });

  test("handles empty input", () => {
    expect(call("decodeStreams", "")).toBe("");
    expect(call("decodeStreams", false)).toBe("");
  });
});

describe("parseStreams", () => {
  test("prefers direct MP4 over HLS and keeps every quality", () => {
    const streams = call(
      "parseStreams",
      "[360p]https://a/1.mp4:hls:manifest.m3u8 or https://b/1.mp4,[480p]https://a/2.mp4:hls:manifest.m3u8 or https://b/2.mp4,[1080p Ultra]https://a/3.mp4",
    );
    expect(streams.map((s: any) => s.quality)).toEqual(["360p", "480p", "1080p Ultra"]);
    expect(streams[0].url).toBe("https://b/1.mp4");
    expect(streams[2].url).toBe("https://a/3.mp4");
  });

  test("skips qualities without a URL (premium-locked)", () => {
    const streams = call("parseStreams", "[360p]https://a/1.mp4,[4K]null");
    expect(streams.map((s: any) => s.quality)).toEqual(["360p"]);
  });
});

describe("parseSubtitles", () => {
  test("maps names to language codes", () => {
    const subs = call("parseSubtitles", "[Русский]https://s/ru.vtt,[English]https://s/en.vtt", { "откл.": "", Русский: "ru", English: "en" });
    expect(subs).toEqual([
      { name: "Русский", url: "https://s/ru.vtt", language: "ru" },
      { name: "English", url: "https://s/en.vtt", language: "en" },
    ]);
  });
});

describe("URL routing", () => {
  test("accepts item pages on rezka and its mirrors", () => {
    expect(plugin.source.isContentDetailsUrl("https://rezka.ag/films/horror/2099-noch-zhivyh-mertvecov-1968.html")).toBe(true);
    expect(plugin.source.isContentDetailsUrl("https://hdrezka.me/films/horror/2099-noch-zhivyh-mertvecov-1968.html")).toBe(true);
    expect(plugin.source.isContentDetailsUrl("https://rezka.ag/series/horror/16954-sumerechnaya-zona-2002.html#s=1&e=2")).toBe(true);
    expect(plugin.source.isContentDetailsUrl("https://rezka.ag/films/")).toBe(false);
    expect(plugin.source.isContentDetailsUrl("https://example.com/films/horror/1-x.html")).toBe(false);
  });

  test("treats series pages (and #series-marked pages) as playlists", () => {
    expect(plugin.source.isPlaylistUrl("https://rezka.ag/series/horror/16954-sumerechnaya-zona-2002.html")).toBe(true);
    expect(plugin.source.isPlaylistUrl("https://rezka.ag/cartoons/comedy/1-x.html#series")).toBe(true);
    expect(plugin.source.isPlaylistUrl("https://rezka.ag/series/horror/16954-sumerechnaya-zona-2002.html#s=1&e=2")).toBe(false);
    expect(plugin.source.isPlaylistUrl("https://rezka.ag/films/horror/2099-noch-zhivyh-mertvecov-1968.html")).toBe(false);
  });

  test("rewrites mirror URLs to the configured base", () => {
    const item = call("parseItemUrl", "https://hdrezka.me/films/horror/2099-x-1968.html");
    expect(item.pageUrl).toBe("https://rezka.ag/films/horror/2099-x-1968.html");
    expect(item.id).toBe("2099");
  });
});

describe("page parsing", () => {
  test("reads the movie player bootstrap call", () => {
    const html = `<script>$(function () { sof.tv.initCDNMoviesEvents(2099, 85, 0, 0, 0, 'rezka.ag', true, false, {"id":"cdnplayer","streams":"[360p]https:\\/\\/a\\/1.mp4","subtitle":false}); });</script>`;
    const init = call("parsePlayerInit", html);
    expect(init).toMatchObject({ isSeries: false, id: "2099", translatorId: "85", isCamrip: "0", streams: "[360p]https://a/1.mp4" });
  });

  test("reads the series player bootstrap call", () => {
    const html = `sof.tv.initCDNSeriesEvents(16954, 103, 2, 5, false, 'rezka.ag', true, false, {"id":"cdnplayer","streams":"#habc"});`;
    const init = call("parsePlayerInit", html);
    expect(init).toMatchObject({ isSeries: true, translatorId: "103", season: 2, episode: 5, streams: "#habc" });
  });

  test("reads translators with flags and flags", () => {
    const html = `<ul id="translators-list" class="b-translators__list"><li title="Tycoon" class="b-translator__item active" data-id="1" data-translator_id="85" data-camrip="0" data-ads="0" data-director="0">Tycoon</li><li title="Цікава Ідея " class="b-translator__item" data-id="1" data-translator_id="375" data-camrip="1" data-ads="0" data-director="0">Цікава Ідея <img title="Украинский" src="ua.png" /></li></ul>`;
    const translators = call("parseTranslators", html, {}, {});
    expect(translators.map((t: any) => [t.id, t.name, t.isCamrip])).toEqual([
      ["85", "Tycoon", "0"],
      ["375", "Цікава Ідея (Украинский)", "1"],
    ]);
  });

  test("parses listing items into videos and series playlists", () => {
    const html =
      `<div class="b-content__inline_item" data-id="2099" data-url="https://rezka.ag/films/horror/2099-a-1968.html"> <div class="b-content__inline_item-cover"> <a href="#"> <img src="https://static/p.jpg" /> <span class="cat films"><i class="entity">Фильм</i></span> </a> </div> <div class="b-content__inline_item-link"> <a href="https://rezka.ag/films/horror/2099-a-1968.html">Ночь живых мертвецов</a> <div>1968, США, Ужасы</div> </div></div>` +
      `<div class="b-content__inline_item" data-id="16954" data-url="https://rezka.ag/series/horror/16954-b-2002.html"> <div class="b-content__inline_item-cover"> <a href="#"> <img src="https://static/s.jpg" /> <span class="cat series"><i class="entity">Сериал</i></span> <span class="info">1 сезон, 44 серия</span> </a> </div> <div class="b-content__inline_item-link"> <a href="#">Сумеречная зона</a> <div>2002, США, Ужасы</div> </div></div>`;
    const items = call("parseListing", html);
    expect(items).toHaveLength(2);
    expect(items[0].plugin_type).toBe("PlatformVideo");
    expect(items[0].name).toBe("Ночь живых мертвецов");
    expect(items[0].datetime).toBe(Date.UTC(1968, 0, 1) / 1000);
    expect(items[1].plugin_type).toBe("PlatformPlaylist");
    expect(items[1].url).toBe("https://rezka.ag/series/horror/16954-b-2002.html#series");
    expect(items[1].name).toBe("Сумеречная зона (1 сезон, 44 серия)");
  });
});

describe("stripTags", () => {
  test("does not leave spaces before punctuation from removed tags", () => {
    expect(call("stripTags", `<a href="/g/1">Ужасы</a>, <a href="/g/2">Зарубежные</a>`)).toBe("Ужасы, Зарубежные");
  });
});

describe("solveAnubis", () => {
  test("finds a nonce whose hash meets the difficulty and calls pass-challenge", () => {
    const captured: string[] = [];
    const originalGet = vm.runInContext("http.GET", plugin.context);
    vm.runInContext("http", plugin.context).GET = (url: string) => {
      captured.push(url);
      return { url, code: 200, body: "", headers: {}, isOk: true };
    };
    try {
      const challenge = { rules: { algorithm: "fast", difficulty: 3 }, challenge: { id: "abc-123", randomData: "deadbeef", difficulty: 3 } };
      const html = `<script id="anubis_challenge" type="application/json">${JSON.stringify(challenge)}</script><script id="anubis_base_prefix" type="application/json">""</script>`;
      call("solveAnubis", "https://rezka.ag/films/x.html", html, {});
    } finally {
      vm.runInContext("http", plugin.context).GET = originalGet;
    }
    expect(captured).toHaveLength(1);
    const url = new URL(captured[0]);
    expect(url.pathname).toBe("/.within.website/x/cmd/anubis/api/pass-challenge");
    expect(url.searchParams.get("id")).toBe("abc-123");
    expect(url.searchParams.get("redir")).toBe("/films/x.html");
    const hash = new Bun.CryptoHasher("sha256").update("deadbeef" + url.searchParams.get("nonce")).digest("hex");
    expect(url.searchParams.get("response")).toBe(hash);
    expect(hash.startsWith("000")).toBe(true);
  });
});
