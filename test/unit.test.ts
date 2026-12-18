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

describe("menu labels", () => {
  test("voiceover buttons read as audio and drop rezka's subtitle note", () => {
    expect(call("voiceoverLabel", { name: "Оригинал (+субтитры)" })).toBe("🔊 Оригинал");
    expect(call("voiceoverLabel", { name: "Цікава Ідея (Украинский)" })).toBe("🔊 Цікава Ідея (Украинский)");
  });

  test("maps rezka's Ukrainian subtitle code to ISO 639-1", () => {
    expect(call("parseSubtitles", "[Українська]https://s/ua.vtt", { Українська: "ua" })[0].language).toBe("uk");
  });
});

describe("separate audio/video sources", () => {
  const t = (id: string, name: string, extra: Record<string, string> = {}) => ({ id, name, language: "", isCamrip: "0", isAds: "0", isDirector: "0", ...extra });
  const streams = (...qs: string[]) => qs.map((q) => ({ quality: q, url: `https://cdn/${q.replace(" ", "_")}.mp4` }));

  /** Replaces http.batch with one that answers playlist URLs per `alive(url)`. */
  function withPlaylists(alive: (url: string) => boolean, fn: () => void) {
    const http = vm.runInContext("http", plugin.context);
    const original = http.batch;
    http.batch = () => {
      const urls: string[] = [];
      const builder = { GET: (url: string) => (urls.push(url), builder), execute: () => urls.map((url) => (alive(url) ? { code: 200, isOk: true, body: "#EXTM3U\n" } : { code: 0, isOk: false, body: "" })) };
      return builder;
    };
    try {
      fn();
    } finally {
      http.batch = original;
    }
  }

  test("rewrites audio playlist segments to the audio-only form", () => {
    expect(call("audioOnlySegmentUrl", "https://n.cdn/x/abc.mp4:hls:seg-12-a1.ts")).toBe("https://n.cdn/x/abc.mp4:hls:seg-12-v2-a1.ts");
    expect(call("audioOnlySegmentUrl", "https://n.cdn/x/abc.mp4:hls:manifest-v2-a1.m3u8")).toBe("https://n.cdn/x/abc.mp4:hls:manifest-v2-a1.m3u8");
    expect(call("audioOnlySegmentUrl", "https://n.cdn/x/abc.mp4:hls:seg-3-v1.ts")).toBe("https://n.cdn/x/abc.mp4:hls:seg-3-v1.ts");
  });

  test("video from the voiceover with most qualities, audio per voiceover from its best file", () => {
    const tycoon = t("85", "Tycoon");
    const prestige = t("333", "Film Prestige");
    const original = t("238", "Оригинал (+субтитры)");
    const camrip = t("1", "Camrip voice", { isCamrip: "1" });
    const results = [
      { translator: tycoon, streams: streams("360p", "1080p", "1080p Ultra"), subtitles: [] },
      { translator: prestige, streams: streams("360p", "1080p Ultra", "4K"), subtitles: [] },
      { translator: original, streams: streams("360p", "1080p Ultra", "2K", "4K"), subtitles: [] },
      { translator: camrip, streams: streams("360p"), subtitles: [] },
    ];
    const out = call("buildSeparateSources", results, tycoon, 5800);
    expect(out.video.map((v: any) => [v.name, v.width, v.height])).toEqual([
      ["360p", 640, 360], ["1080p Ultra", 1920, 1081], ["2K", 2560, 1440], ["4K", 3840, 2160],
    ]);
    expect(out.video[3].url).toBe("https://cdn/4K.mp4:hls:manifest-v1.m3u8");
    expect(out.audio.map((a: any) => [a.name, a.language, a.priority, a.original])).toEqual([
      ["Tycoon", "ru", true, false],
      ["Film Prestige", "ru", false, false],
      ["Оригинал", "Unknown", false, true],
    ]);
    expect(out.audio[0].url).toBe("https://cdn/1080p_Ultra.mp4:hls:manifest-v2-a1.m3u8");
    expect(out.audio.every((a: any) => a.plugin_type === "HLSSource")).toBe(true);
    const modifier = out.audio[0].getRequestModifier();
    expect(modifier.modifyRequest("https://n/a.mp4:hls:seg-7-a1.ts", { A: "b" })).toEqual({ url: "https://n/a.mp4:hls:seg-7-v2-a1.ts", headers: { A: "b" } });
  });

  test("fallback replaces only the track whose node is dead and keeps the user's choice otherwise", () => {
    const tycoon = t("85", "Tycoon");
    const original = t("238", "Оригинал (+субтитры)");
    const out = call("buildSeparateSources", [
      { translator: tycoon, streams: streams("360p", "720p", "1080p"), subtitles: [] },
      { translator: original, streams: streams("360p", "720p", "1080p Ultra"), subtitles: [] },
    ], tycoon, 100);
    // The player loads 720p video and the Оригинал audio; the request modifiers record that.
    const v720 = out.video.find((v: any) => v.name === "720p");
    const orig = out.audio.find((a: any) => a.name === "Оригинал");
    v720.getRequestModifier().modifyRequest(v720.url, {});
    orig.getRequestModifier().modifyRequest(orig.url, {});

    // Dead video node: video moves to the nearest other quality, audio stays.
    withPlaylists((url) => !url.includes("/720p.mp4"), () => {
      const fb = v720.getFallbackSource();
      expect(fb.plugin_type).toBe("UnMuxVideoSourceDescriptor");
      expect(fb.videoSources.map((v: any) => v.name)).toEqual(["360p"]);
      expect(fb.audioSources.map((a: any) => [a.name, a.url])).toEqual([["Оригинал", "https://cdn/1080p_Ultra.mp4:hls:manifest-v2-a1.m3u8"]]);
    });
    // Dead audio node: same voiceover from the next file, video stays 720p.
    withPlaylists((url) => !url.includes("/1080p_Ultra.mp4"), () => {
      const fb = v720.getFallbackSource();
      expect(fb.videoSources.map((v: any) => v.name)).toEqual(["720p"]);
      expect(fb.audioSources.map((a: any) => [a.name, a.url, a.priority])).toEqual([["Оригинал", "https://cdn/720p.mp4:hls:manifest-v2-a1.m3u8", true]]);
    });
    // Both answer: transient error, retry the same pair.
    withPlaylists(() => true, () => {
      const fb = orig.getFallbackSource();
      expect([fb.videoSources[0].name, fb.audioSources[0].name, fb.audioSources[0].url]).toEqual(["720p", "Оригинал", orig.url]);
    });
  });

  test("muxed fallback keeps voiceovers as language filters and never bounces", () => {
    const tycoon = t("85", "Tycoon");
    const out = call("buildMuxedSources", [{ translator: tycoon, streams: streams("360p", "480p", "720p"), subtitles: [] }], tycoon, 100);
    expect(out.audio).toBeNull();
    expect(out.video[2]).toMatchObject({ plugin_type: "VideoUrlSource", name: "720p", language: "🔊 Tycoon", original: true, url: "https://cdn/720p.mp4" });
    const step1 = out.video[2].getFallbackSource().videoSources[0];
    expect(step1.url).toBe("https://cdn/480p.mp4");
    const step2 = step1.getFallbackSource().videoSources[0];
    expect(step2.url).toBe("https://cdn/360p.mp4");
    expect(step2.getFallbackSource()).toBeNull();
  });

  test("desktop muxed mode uses HLS and probes past dead CDN nodes", () => {
    const bridge = vm.runInContext("bridge", plugin.context);
    const originalPlatform = bridge.buildPlatform;
    bridge.buildPlatform = "desktop";
    try {
      const tycoon = t("85", "Tycoon");
      const out = call("buildMuxedSources", [{ translator: tycoon, streams: streams("360p", "480p", "720p", "1080p"), subtitles: [] }], tycoon, 100);
      expect(out.audio).toBeNull();
      expect(out.video[2]).toMatchObject({ plugin_type: "HLSSource", name: "720p", language: "🔊 Tycoon", original: true, url: "https://cdn/720p.mp4:hls:manifest.m3u8" });

      // 480p is dead, 1080p answers -> skips 480p, picks 1080p, then next fallback picks 360p, then stops.
      withPlaylists((url) => !url.includes("/480p.mp4"), () => {
        const fb1 = out.video[2].getFallbackSource().videoSources[0];
        expect(fb1.url).toBe("https://cdn/1080p.mp4:hls:manifest.m3u8");
        const fb2 = fb1.getFallbackSource().videoSources[0];
        expect(fb2.url).toBe("https://cdn/360p.mp4:hls:manifest.m3u8");
        expect(fb2.getFallbackSource()).toBeNull();
      });

      // Transient outage (none answer) -> retries nearest untried quality.
      withPlaylists(() => false, () => {
        const fb = out.video[2].getFallbackSource().videoSources[0];
        expect(fb.url).toBe("https://cdn/480p.mp4:hls:manifest.m3u8");
      });
    } finally {
      bridge.buildPlatform = originalPlatform;
    }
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

describe("production hardening", () => {
  /** Temporarily replaces a member of the plugin's `http` object. */
  function stubHttp(name: string, impl: (...args: any[]) => any, fn: () => void) {
    const http = vm.runInContext("http", plugin.context);
    const original = http[name];
    http[name] = impl;
    try {
      fn();
    } finally {
      http[name] = original;
    }
  }

  test("search suggestions come from rezka's live search", () => {
    const body = `<ul class="b-search__section_list"><li><a href="x"><span class="enty">Ночь кометы</span> (Night of the Comet, 2019)</a></li><li><a href="y"><span class="enty">Ночь живых мертвецов</span> (Night of the Living Dead, 1968)</a></li><li><a href="z"><span class="enty">Ночь кометы</span></a></li></ul>`;
    let posted = "";
    stubHttp("POST", (url: string, form: string) => ((posted = `${url} ${form}`), { code: 200, isOk: true, body }), () => {
      expect(plugin.source.searchSuggestions("night of")).toEqual(["Ночь кометы", "Ночь живых мертвецов"]);
    });
    expect(posted).toBe("https://rezka.ag/engine/ajax/search.php q=night%20of");
    expect(plugin.source.searchSuggestions("n")).toEqual([]);
  });

  test("recommendations parse the page's side list, including its 'misc' info line", () => {
    const page = `<div class="b-sidelist"> <div class="b-content__inline_item" data-id="25856" data-url="https://rezka-ag.net/films/horror/25856-holodnaya-luna-2016.html"> <div class="b-content__inline_item-cover"> <a href="#"> <img src="https://static/p.jpg" /> <span class="cat films"><i class="entity">Фильм</i></span> </a> </div> <div class="b-content__inline_item-link"> <a href="#">Холодная Луна</a> <div class="misc">2016, США, Ужасы</div> </div></div>`;
    const items = call("parseRecommendations", page);
    expect(items.map((i: any) => [i.name, i.url, i.author.name])).toEqual([["Холодная Луна", "https://rezka.ag/films/horror/25856-holodnaya-luna-2016.html", "2016, США, Ужасы"]]);
    expect(call("parseRecommendations", "<html></html>")).toEqual([]);
  });

  test("guest pages are recognised by rezka's log-in link", () => {
    expect(call("isGuestPage", `<a class="b-tophead__login" href="/login/">Вход</a>`)).toBe(true);
    expect(call("isGuestPage", `<a class="b-tophead-logout" href="/logout/">Выход</a>`)).toBe(false);
  });

  test("Anubis challenges above difficulty 5 are refused instead of hanging", () => {
    const html = `<script id="anubis_challenge" type="application/json">${JSON.stringify({ rules: { algorithm: "fast", difficulty: 8 }, challenge: { id: "x", randomData: "y" } })}</script>`;
    expect(() => call("solveAnubis", "https://rezka.ag/x.html", html, {})).toThrow(/too hard/);
  });

  test("voiceovers from another cut are reported, not mixed in", () => {
    const tr = (id: string, name: string, camrip = "0") => ({ id, name, language: "", isCamrip: camrip, isAds: "0", isDirector: "0" });
    const a = tr("1", "Tycoon");
    const b = tr("2", "Camrip voice", "1");
    const out = call("buildSeparateSources", [
      { translator: a, streams: [{ quality: "720p", url: "https://cdn/a.mp4" }], subtitles: [] },
      { translator: b, streams: [{ quality: "360p", url: "https://cdn/b.mp4" }], subtitles: [] },
    ], a, 10);
    expect(out.audio.map((x: any) => x.name)).toEqual(["Tycoon"]);
    expect(out.excluded).toEqual(["Camrip voice"]);
  });
});

describe("platform support", () => {
  test("separate audio/video only where the player supports it (not Grayjay Desktop)", () => {
    const bridge = vm.runInContext("bridge", plugin.context);
    const original = bridge.buildPlatform;
    try {
      bridge.buildPlatform = "android";
      expect(call("separateSourcesSupported")).toBe(true);
      bridge.buildPlatform = "desktop";
      expect(call("separateSourcesSupported")).toBe(false);
    } finally {
      bridge.buildPlatform = original;
    }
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
