# HDrezka source for Grayjay

A [Grayjay](https://grayjay.app) plugin for [rezka.ag](https://rezka.ag) (HDrezka). It was built to watch public-domain classics that HDrezka hosts, like *Night of the Living Dead* (1968), *Charade* (1963) and *Plan 9 from Outer Space*, inside Grayjay.

| File | Purpose |
|---|---|
| `RezkaConfig.json` | Plugin config: id, URLs, allowed hosts, login, settings |
| `RezkaScript.js` | Plugin script |
| `RezkaIcon.png` | Icon |
| `test/` | Bun harness that runs the script in a stubbed Grayjay runtime |

## Features

- **Home**: a HDrezka list, chosen in settings: films watched now, popular films, latest films, or everything new.
- **Search**: films come back as videos. Series come back as playlists with one entry per episode.
- **Details**: title, poster, year, duration, director, country, genres, IMDb / Кинопоиск / HDrezka ratings, the description, and subtitles (VTT, when the voiceover has them).
- **Qualities**: each quality rezka offers is its own video source: 360p, 480p, 720p, 1080p, 1080p Ultra, and 2K/4K when the title has them. Grayjay's quality picker shows all of them. Sources use the direct MP4 URLs, not rezka's HLS variants.
- **Voiceovers (translators)**: see below.
- **Login** through Grayjay's built-in login flow.
- **Mirrors**: rezka.ag, hdrezka.me, hdrezka.website, rezka-ua.tv, hdrezka.kim and hdrezka.sh. Links from any of them (plus older domains) open in the plugin.

### How voiceover selection works

Grayjay has no "audio track" picker for muxed MP4 files. It does group video sources by their `language` field, though. When sources carry more than one language, the quality menu shows a row of language buttons, and only that language's qualities appear under it. The source flagged `original: true` is chosen by default.

The plugin uses that:

- Every source gets `language = "<translator name>"`, e.g. `Tycoon`, `Film Prestige`, `Оригинал (+субтитры)` or `Цікава Ідея (Украинский)`. The quality menu then shows one button per voiceover.
- The voiceover picked by the **Preferred voiceover** setting gets `original: true`, so it plays first. The options are site default, original audio, Ukrainian, or dubbing. If a title has no voiceover of that kind, the site default is used.
- The description lists every voiceover and marks the preferred one with ✓.

To switch voiceover, open the quality menu, tap the voiceover's button, then **tap one of the quality rows under it**. The button on its own only filters the list, so the audio keeps playing the old voiceover until you pick a row. This is how Grayjay's language filter works, not something the plugin controls.

Each extra voiceover costs one request to `ajax/get_cdn_series/`, and they all go out together through `http.batch()`. Turn off **Load all voiceovers** to load only the preferred one.

Each source is named `"<quality> · <translator>"`. Grayjay's default "simplify sources" option merges sources that have the same pixel count and language. rezka's "1080p Ultra" is 1080p at a higher bitrate, so it is reported as 1920×1081. Without that, it would be merged into plain 1080p and disappear.

## Login

`authentication` opens `https://rezka.ag/login/` in Grayjay's login browser. When the `dle_user_id` and `dle_password` cookies appear, login is complete. After that, every request goes through Grayjay's authenticated client.

Login matters more than it might seem. **In some regions (the US, for example) HDrezka blocks playback for guests.** The page shows "это видео не доступно в вашем регионе" and the stream API returns `url: false`. Logged-in accounts get the streams. When that happens to a guest, the plugin throws `ScriptLoginRequiredException`, and Grayjay offers to log in.

The login cookies belong to `rezka.ag`. Keep the **Mirror** setting on `rezka.ag` while logged in. The other mirrors only work for guest browsing.

## Bot protection (Anubis)

rezka.ag sits behind [Anubis](https://anubis.techaro.lol). Anubis only challenges browser-like User-Agents, so the plugin sends `Grayjay/1.0 (Rezka plugin)` and normally never sees a challenge. If one does show up, the plugin solves it. It finds a nonce where `sha256(randomData + nonce)` starts with `difficulty` zero hex digits (using Grayjay's `Utilities.sha256String`), then calls Anubis' `pass-challenge` endpoint. That endpoint sets the cookie on the plugin's HTTP client. Both paths are covered by tests.

## Stream decoding

rezka returns stream lists as `[360p]url1 or url2,[480p]…`. Sometimes the list is obfuscated: `#h` plus base64 with `//_//` separators, and base64 junk tokens built from 2–3 of the characters `@ # ! ^ $` spliced in. `decodeStreams()` strips the junk and decodes the base64. Plain lists pass through unchanged. Unit tests cover both forms.

## Install

Grayjay installs plugins from a public URL that serves the config. `scriptUrl` and `iconUrl` resolve relative to it.

1. Host this repo's files somewhere public. For a GitHub repo `VesselWave/grayjay-rezka`, `sourceUrl` in the config already points to
   `https://raw.githubusercontent.com/VesselWave/grayjay-rezka/main/RezkaConfig.json`.
   If you host it elsewhere, change `sourceUrl`.
2. In Grayjay, go to **Sources → Add Source → Install by URL** and paste the config URL. You can also use **Install by QR** with a QR code of the URL:
   ```sh
   qrencode -t ansiutf8 'https://raw.githubusercontent.com/VesselWave/grayjay-rezka/main/RezkaConfig.json'
   ```
   or open `grayjay://plugin/<config URL>` on the phone.
3. Open the HDrezka source and tap **Login**.

The script is unsigned, so Grayjay shows a warning at install time. To sign it, set `scriptSignature` and `scriptPublicKey` as described in Grayjay's [Script Signing](https://github.com/futo-org/grayjay-android/blob/master/docs/Script%20Signing.md) docs, and bump `version` on every release.

For development, Grayjay's DevServer (Settings → Developer → Start Server, then open `http://<phone-ip>:11337/dev`) can load the config URL and inject the plugin.

## Testing

```sh
bun install          # dev deps: @types/bun, typescript
bun test             # offline unit tests: decoding, parsing, URL routing, Anubis solver
bun run typecheck
bun run e2e          # live run against rezka.ag, guest + logged in
bun test/e2e.ts --guest
```

`test/runtime.ts` downloads Grayjay's real `source.js` (pinned commit, cached in `test/.cache/`) and runs it in a `node:vm` context together with the plugin. The context gets stubs for `bridge`, `http` (synchronous, through `curl`, with per-client cookie jars, redirects followed with cookies, `batch()`, and `allowUrls` enforcement) and `utility`.

`test/e2e.ts` does the following:

- Loads the home feed.
- Searches each film from [publicdomainmovies.info/top-movies](https://publicdomainmovies.info/top-movies/), first in English, then by its Russian title. It confirms each match by checking the original title on the details page.
- Opens the details and range-requests every quality of the preferred voiceover plus one stream of every other voiceover. It sends Grayjay's player User-Agent and expects a `206` with `video/*`.
- Forces an Anubis challenge and checks that the solver passes it.
- Logs in through `ajax/login/` with `.secrets/rezka.env`, then repeats the checks and compares the results. That file holds `REZKA_LOGIN` and `REZKA_PASSWORD`. It is read as data, never sourced, and never printed.
- Opens a series playlist and an episode.

### Results (2026-12-18, from a US IP)

| Public-domain film | On rezka | Guest | Logged in |
|---|---|---|---|
| Bloody Pit of Horror (1965) | [Кровавая бездна ужаса](https://rezka.ag/films/horror/72414-krovavaya-bezdna-uzhasa-1965.html) | region-blocked | ✅ 2 voiceovers · 360p–1080p Ultra · 6/6 streams OK |
| She Shoulda Said No! (1949) | not found | — | — |
| The Sadist (1963) | [Садист](https://rezka.ag/films/thriller/82279-sadist-1963.html) | region-blocked | ✅ 2 voiceovers · 360p–1080p Ultra · 6/6 |
| Maniac (1934) | not found | — | — |
| Ben-Hur: A Tale of the Christ (1925) | [Бен-Гур](https://rezka.ag/films/adventures/83228-ben-gur-1925.html) | region-blocked | ✅ original + subtitles · 360p–1080p Ultra · 5/5 |
| Charade (1963) | [Шарада](https://rezka.ag/films/comedy/7327-sharada-1963.html) | region-blocked | ✅ 15 voiceovers · 360p–1080p Ultra · 19/19 |
| In the Land of the Head Hunters (1914) | not found | — | — |
| Night of the Living Dead (1968) | [Ночь живых мертвецов](https://rezka.ag/films/horror/2099-noch-zhivyh-mertvecov-1968.html) | region-blocked | ✅ 5 voiceovers · 360p–**4K** (incl. 1080p Ultra, 2K) · 9/9 |
| Attack of the Giant Leeches (1959) | not found | — | — |
| Plan 9 from Outer Space (1959; rezka lists 1957) | [План 9 из открытого космоса](https://rezka.ag/films/horror/48669-plan-9-iz-otkrytogo-kosmosa-1957.html) | region-blocked | ✅ 2 voiceovers · 360p–1080p Ultra · 6/6 |

Logged in, the series check also passed. *Сумеречная зона* (2002) returned 44 episodes, and S1E2 played.

### On-device check (Grayjay Android, Pixel 7)

- Installed from the raw GitHub config URL (`grayjay://plugin/…`). The plugin settings render.
- Login through Grayjay's login browser on `rezka.ag/login/` worked, and the source then showed *Logout*.
- Searching "Night of the Living Dead" lists HDrezka results next to YouTube. The film played, showing the original title, ratings, director and duration (1:36:41).
- The quality menu shows one button per voiceover (Tycoon, Film Prestige, Дольский, Цікава Ідея (Украинский), Оригинал). Each voiceover lists its own qualities, from 360p to 1080p Ultra, plus 2K/4K for Оригинал. Subtitles are listed too. Switching to *1080p Ultra · Оригинал* kept playing.
- Searching the series shows it as a playlist (44 videos), and S1E2 played.

## Known limitations

- Stream URLs are signed and expire after a few hours. Grayjay fetches fresh ones each time a video is opened.
- `allowUrls` lists the mirrors and the CDN hosts seen so far (`*.voidboost.*`, `*.voidviral.org`). The player fetches video files outside the plugin sandbox, so a new CDN host does not break playback.
- Series episode lists come from the default voiceover. An episode that only exists in another voiceover won't be listed.
- There are no channels, comments or recommendations. HDrezka has no equivalent concept the plugin could map.
