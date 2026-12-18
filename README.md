# HDrezka source for Grayjay

A [Grayjay](https://grayjay.app) plugin for [rezka.ag](https://rezka.ag) (HDrezka). It was built to watch public-domain classics that HDrezka hosts, like *Night of the Living Dead* (1968), *Charade* (1963) and *Plan 9 from Outer Space*, inside Grayjay.

**Status: beta.** The script is signed, and every change is checked in CI. It has been tested on Grayjay for Android (Pixel 7). See [Known limitations](#known-limitations).

## Install

<img src="docs/install-qr.png" alt="QR code for the plugin config URL" width="164" align="right" />

In Grayjay, go to **Sources → Add Source** and either:

- **Install by QR** and scan the code on the right, or
- **Install by URL** with
  `https://raw.githubusercontent.com/VesselWave/grayjay-rezka/main/RezkaConfig.json`.

On the phone itself you can also open `grayjay://plugin/https://raw.githubusercontent.com/VesselWave/grayjay-rezka/main/RezkaConfig.json`.

Then open the HDrezka source and tap **Login**. In some regions HDrezka only serves video to logged-in accounts.

Updates come from the same URL. Grayjay offers them when `version` in the config goes up.

## Files

| File | Purpose |
|---|---|
| `RezkaConfig.json` | Plugin config: id, URLs, allowed hosts, login, settings |
| `RezkaScript.js` | Plugin script |
| `RezkaIcon.png` / `RezkaIcon.svg` | Icon: HDrezka's round "HD REZKA" mark. The letter paths come from rezka's own logo SVG; the orange-to-red gradient is sampled from its `hd_logo.png`. |
| `scripts/sign.ts` | Signs the script and writes the signature into the config |
| `test/` | Unit and release tests, plus a live end-to-end run in a stubbed Grayjay runtime |

## Features

- **Home**: a HDrezka list, chosen in settings: films watched now, popular films, latest films, or everything new.
- **Search**: films come back as videos. Series come back as playlists with one entry per episode. Suggestions come from HDrezka's live search as you type.
- **Recommended tab**: the "watch more" list from the film's page.
- **Details**: title, poster, year, duration, director, country, genres, IMDb / Кинопоиск / HDrezka ratings, the description, and subtitles (VTT, each language listed once).
- **Qualities**: each quality rezka offers is its own row in Grayjay's quality menu: 360p, 480p, 720p, 1080p, 1080p Ultra, and 2K/4K when the title has them.
- **Voiceovers (translators)**: see below.
- **Login** through Grayjay's built-in login flow.
- **Mirrors**: rezka.ag, hdrezka.me, hdrezka.website, rezka-ua.tv, hdrezka.kim and hdrezka.sh. Links from any of them (plus a few other rezka domains) open in the plugin.

### Settings

| Setting | Default | Effect |
|---|---|---|
| Separate voiceover and quality menus | on | Independent Video and Audio menus (HDrezka's HLS streams). Off: combined MP4 files on Android, with voiceovers as filter buttons above the quality list. Grayjay Desktop always uses combined HLS streams (see below). |
| Preferred voiceover | Site default | Which voiceover plays first: site default, original audio, Ukrainian, or dubbing. |
| Load all voiceovers | on | One request per voiceover when a title opens. Off: only the preferred one. |
| Home feed | Films: watching now | Which HDrezka list the Home tab shows. |
| Mirror | rezka.ag | Domain for all requests. Login only works on rezka.ag. |

### Voiceover and quality menus

The quality menu (⚙ in the player) has independent sections:

- **Video**: the qualities. Changing it keeps the current voiceover.
- **Audio**: one row per voiceover (Tycoon, Film Prestige, Цікава Ідея (Украинский), Оригинал, …). Changing it keeps the current quality.
- **Subtitles**: one row per language (Русский, English, Українська).

The voiceover chosen by the **Preferred voiceover** setting plays first. The options are site default, original audio, Ukrainian, or dubbing. If a title has no voiceover of that kind, the site default is used. The description lists every voiceover and marks the preferred one with ✓.

#### How it works

rezka only publishes MP4 files with video and audio muxed together, one file per voiceover and quality. Its CDN (nginx-vod-module) can also cut any of those files into HLS on the fly and pick tracks by URL:

| URL suffix | Content |
|---|---|
| `<file>.mp4:hls:manifest-v1.m3u8` | video only (`seg-N-v1.ts`) |
| `<file>.mp4:hls:manifest-v2-a1.m3u8` | audio-only playlist, but it lists `seg-N-a1.ts`, which the CDN answers with the whole MP4 |
| `<file>.mp4:hls:seg-N-v2-a1.ts` | the real audio-only segment |

So the plugin returns an `UnMuxVideoSourceDescriptor`:

- The **video sources** are video-only HLS, one per quality. They come from the voiceover with the most qualities.
- The **audio sources** are audio-only HLS, one per voiceover, each from its best file. Higher qualities carry 190 kbps AAC; 720p and below carry 96 kbps. Each audio source has a request modifier that rewrites `seg-N-a1.ts` to `seg-N-v2-a1.ts`. Grayjay applies it to every playlist and segment request, for playback and for downloads.
- The preferred voiceover has `priority: true`, which Grayjay's default audio pick honours.

Mixing one voiceover's video with another's audio is safe when both come from the same cut. For *Night of the Living Dead* the two masters differ in length by 5 s, but frames match at the same timestamps from 2 min to 96 min (SSIM 0.96–0.98); the extra seconds are after the end. rezka flags camrip and director's-cut voiceovers, which really are different videos, so only voiceovers with the same flags as the preferred one are combined.

Each voiceover costs one request to `ajax/get_cdn_series/`, and they all go out together through `http.batch()`. Turn off **Load all voiceovers** to load only the preferred one.

#### Display details

- "1080p Ultra" is 1080p at a higher bitrate. The plugin reports it as 1920×1081. Grayjay groups video sources by pixel count, and with a duplicate size it would either merge Ultra into 1080p ("simplify sources") or sort it after 4K.
- Grayjay adds its own **Stream Video** / **Stream Audio** sections above Video and Audio for every HLS source. They list the tracks ExoPlayer loaded and can be ignored. Audio rows show "0bps" because Grayjay doesn't read a bitrate for HLS audio sources.

#### CDN fallback

Requests to rezka's CDN hosts are redirected to a node chosen by the file: always the same node, and the same one for both hosts (`voidviral.org` and `stream.voidboost.one`). Some nodes don't answer from some networks; on the test phone one node timed out and playback stopped. Every source implements Grayjay's `getFallbackSource()`, which the player calls on a playback error (up to 3 times):

1. The request modifiers record which video quality and voiceover file are playing.
2. On an error, the plugin requests both playlists in parallel.
3. If the video playlist doesn't answer, video moves to the nearest other quality (a different file, so a different node).
4. If the audio playlist doesn't answer, the same voiceover is taken from another quality's file.
5. If both answer, the error was transient and the same pair is retried.

In the muxed mode, the fallback is the nearest other quality of the same voiceover.

#### Fallback: combined MP4 files

Turn off **Separate voiceover and quality menus** to use rezka's muxed MP4 files directly. Grayjay then shows voiceovers as filter buttons (🔊 Tycoon, 🔊 Оригинал, …) above the quality list. A button only filters the list; the audio changes when you tap a quality row under it.

## Login

`authentication` opens `https://rezka.ag/login/` in Grayjay's login browser. When the `dle_user_id` and `dle_password` cookies appear, login is complete. After that, every request goes through Grayjay's authenticated client.

Login matters more than it might seem. **In some regions (the US, for example) HDrezka blocks playback for guests.** The page shows "это видео не доступно в вашем регионе" and the stream API returns `url: false`. Logged-in accounts get the streams. When that happens to a guest, the plugin throws `ScriptLoginRequiredException`, and Grayjay offers to log in.

The login cookies belong to `rezka.ag`. Keep the **Mirror** setting on `rezka.ag` while logged in. The other mirrors only work for guest browsing.

## Bot protection (Anubis)

rezka.ag sits behind [Anubis](https://anubis.techaro.lol). Anubis only challenges browser-like User-Agents, so the plugin sends `Grayjay/1.0 (Rezka plugin)` and normally never sees a challenge. If one does show up, the plugin solves it. It finds a nonce where `sha256(randomData + nonce)` starts with `difficulty` zero hex digits (using Grayjay's `Utilities.sha256String`), then calls Anubis' `pass-challenge` endpoint. That endpoint sets the cookie on the plugin's HTTP client. Both paths are covered by tests.

## Stream decoding

rezka returns stream lists as `[360p]url1 or url2,[480p]…`. Sometimes the list is obfuscated: `#h` plus base64 with `//_//` separators, and base64 junk tokens built from 2–3 of the characters `@ # ! ^ $` spliced in. `decodeStreams()` strips the junk and decodes the base64. Plain lists pass through unchanged. Unit tests cover both forms.

## Development

For quick iteration, Grayjay's DevServer (Settings → Developer → Start Server, then open `http://<phone-ip>:11337/dev`) can load a config URL and inject the plugin.

## Testing

```sh
bun install          # dev deps: @types/bun, typescript
bun run check        # unit tests, release checks, typecheck (what CI runs)
bun run e2e          # live run against rezka.ag, guest + logged in
bun test/e2e.ts --guest
```

The release checks (`test/release.test.ts`) fail when:

- the script changed after signing,
- the version has no changelog entry,
- a setting has an invalid default,
- the dropdown options no longer match the script's tables, or
- a mirror or CDN host is missing from `allowUrls`.

`test/runtime.ts` downloads Grayjay's real `source.js` (pinned commit, cached in `test/.cache/`) and runs it in a `node:vm` context together with the plugin. The context gets stubs for `bridge`, `http` (synchronous, through `curl`, with per-client cookie jars, redirects followed with cookies, `batch()`, and `allowUrls` enforcement) and `utility`.

`test/e2e.ts` does the following:

- Loads the home feed.
- Searches each film from [publicdomainmovies.info/top-movies](https://publicdomainmovies.info/top-movies/), first in English, then by its Russian title. It confirms each match by checking the original title on the details page.
- Opens the details and checks every video and audio source. For each one it loads the HLS playlist, passes a segment from the middle through the source's request modifier as Grayjay does, and range-requests it with Grayjay's player User-Agent. It expects MPEG-TS under 20 MB, which catches the CDN's whole-MP4 fallback. It also checks the muxed fallback mode, where it range-requests the MP4 files.
- Forces an Anubis challenge and checks that the solver passes it.
- Logs in through `ajax/login/` with `.secrets/rezka.env`, then repeats the checks and compares the results. That file holds `REZKA_LOGIN` and `REZKA_PASSWORD`. It is read as data, never sourced, and never printed.
- Opens a series playlist and an episode.

## Releasing

1. Change `RezkaScript.js` and bump `version` in `RezkaConfig.json`.
2. Add a `changelog` entry for the new version. Grayjay shows it in the update prompt.
3. Run `bun run sign`. It signs the script with `.secrets/grayjay-signing.pem`, or the key at `GRAYJAY_SIGNING_KEY`, and refuses a key that doesn't match the published `scriptPublicKey`.
4. Run `bun run check` and `bun run e2e`.
5. Push to `main`. Installed apps pick up the new version from `sourceUrl`.

**The signing key is the plugin's identity.** Grayjay only installs an update over an existing install if it's signed with the same key; otherwise users have to uninstall and reinstall. Keep a backup of `.secrets/grayjay-signing.pem` outside this machine, for example in a password manager. It is gitignored and never committed.

## Test results

### End-to-end (2026-12-18, from a US IP)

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
- Combined-MP4 mode (v2): the quality menu shows one button per voiceover (Tycoon, Film Prestige, Дольский, Цікава Ідея (Украинский), Оригинал), each with its own qualities. Switching to *1080p Ultra · Оригинал* kept playing.
- Separate menus (v4/v5): Video lists 360p to 4K, Audio lists the five voiceovers, and Subtitles lists one row per language. Playback started on the video-only and audio-only HLS streams. Switching the voiceover kept the selected 2K quality. Right after that, one CDN node timed out from the phone's network and playback stopped; the CDN fallback in v5 handles that case, and it hasn't been exercised on the phone yet.
- The new icon shows in Sources; the plugin updated in place from v3 to v5.
- Searching the series shows it as a playlist (44 videos), and S1E2 played.

## Known limitations

- Stream URLs are signed and expire after a few hours. Grayjay fetches fresh ones each time a video is opened.
- `allowUrls` lists the mirrors and the CDN hosts seen so far (`*.voidboost.*`, `*.voidviral.org`). The player fetches video files outside the plugin sandbox, so a new CDN host does not break playback.
- Series episode lists come from the default voiceover. An episode that only exists in another voiceover won't be listed.
- There are no channels or comments. HDrezka has no equivalent concept the plugin could map.
- **Grayjay Desktop** always gets combined HLS streams (`manifest.m3u8`): voiceovers are filter buttons above the quality list, not a separate Audio menu. Desktop's automatic source pick (`SourceAuto` in Grayjay.Desktop's `DetailsController`) rejects an HLS video + HLS audio pair with "Unmuxed sources require IStreamMetaDataSource info to translate to dash", and its `DashBuilder` also requires `IStreamMetaDataSource` when pairing a `VideoUrlSource` MP4 with subtitles—whereas a combined `HLSSource` handles both playback and `/Details/SubtitleHLS` subtitles. The plugin reads `bridge.buildPlatform` and switches on `"desktop"`.
- Casting has not been tested. If it fails with separate menus, try turning off **Separate voiceover and quality menus**.
- Voiceovers from a different cut (camrip, director's cut) aren't in the Audio menu, because their video doesn't line up with the others. The description names them; the combined-MP4 mode plays them.

## License

[MIT](LICENSE)
