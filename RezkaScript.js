/*
 * HDrezka (rezka.ag) source for Grayjay.
 *
 * - Films are PlatformVideo; series are PlatformPlaylist with one entry per
 *   episode (".../12345-name.html#s=1&e=3").
 * - Video and voiceover are independent: video-only HLS per quality plus
 *   audio-only HLS per voiceover, cut on the fly by rezka's CDN (see
 *   buildSeparateSources). A setting falls back to rezka's muxed MP4 files.
 * - Login uses Grayjay's login browser; some regions only get streams when
 *   logged in.
 * - rezka sits behind Anubis; plain-client user agents pass, and the plugin
 *   can solve the proof of work if challenged.
 */

const PLATFORM = "HDrezka";

// Must stay in sync with the "Mirror" dropdown options in RezkaConfig.json.
const MIRRORS = [
    "https://rezka.ag",
    "https://hdrezka.me",
    "https://hdrezka.website",
    "https://rezka-ua.tv",
    "https://hdrezka.kim",
    "https://hdrezka.sh"
];

// Hosts whose item links this plugin opens (rewritten to the chosen mirror).
// Each one answered a live request in Dec 2026 (page, redirect, or error page).
const KNOWN_HOSTS = [
    "rezka.ag", "hdrezka.ag", "hdrezka.me", "hdrezka.website", "rezka-ua.tv",
    "hdrezka.kim", "hdrezka.sh", "hdrezka.co", "hdrezka.cm", "rezka.fi",
    "standby-rezka.tv", "hdrezka.re", "rezka-ag.net"
];

// Anubis (the bot wall in front of rezka) only challenges browser-like
// user agents, so requests identify as a plain HTTP client.
const USER_AGENT = "Grayjay/1.0 (Rezka plugin)";

// Must stay in sync with the "Preferred voiceover" dropdown options.
const TRANSLATOR_PREF = { SITE_DEFAULT: 0, ORIGINAL: 1, UKRAINIAN: 2, DUBBING: 3 };

// Must stay in sync with the "Home feed" dropdown options.
const HOME_FEEDS = [
    { path: "/films/", filter: "watching" },
    { path: "/films/", filter: "popular" },
    { path: "/films/", filter: "last" },
    { path: "/new/", filter: "" }
];

// Resolution metadata per rezka quality label. "1080p Ultra" is the same
// resolution as "1080p" at a higher bitrate; it gets one extra pixel row so
// Grayjay's "simplify sources" de-duplication (which groups by pixel count
// and language) keeps both entries in the quality picker.
const QUALITIES = {
    "240p": [426, 240],
    "360p": [640, 360],
    "480p": [854, 480],
    "720p": [1280, 720],
    "1080p": [1920, 1080],
    "1080p Ultra": [1920, 1081],
    "2K": [2560, 1440],
    "4K": [3840, 2160]
};

const ITEM_PATH_REGEX = /^\/(films|series|cartoons|animation|show)\/[^/]+\/(\d+)-[^/]*\.html$/;

let config = {};
let settings = {};

source.enable = function (conf, sett, savedState) {
    config = conf ?? {};
    settings = sett ?? {};
};

source.getHome = function (continuationToken) {
    const feed = HOME_FEEDS[settingIndex("homeFeed", 0, HOME_FEEDS.length)];
    return new ListingPager(function (page) {
        const pagePath = page > 1 ? `${feed.path}page/${page}/` : feed.path;
        return baseUrl() + pagePath + (feed.filter ? `?filter=${feed.filter}` : "");
    });
};

source.searchSuggestions = function (query) {
    if (typeof query !== "string" || query.trim().length < 2)
        return [];
    const response = http.POST(`${baseUrl()}/engine/ajax/search.php`, encodeForm({ q: query.trim() }), ajaxHeaders(), true);
    if (!response.isOk)
        return [];
    const titles = [];
    const regex = /<span class="enty">([\s\S]*?)<\/span>/g;
    let m;
    while ((m = regex.exec(response.body)) !== null) {
        const title = decodeEntities(stripTags(m[1]));
        if (title && titles.indexOf(title) === -1)
            titles.push(title);
    }
    return titles;
};

source.getSearchCapabilities = function () {
    return { types: [Type.Feed.Mixed], sorts: [], filters: [] };
};

source.search = function (query, type, order, filters, continuationToken) {
    return new ListingPager(function (page) {
        let url = `${baseUrl()}/search/?do=search&subaction=search&q=${encodeURIComponent(query)}`;
        if (page > 1)
            url += `&page=${page}`;
        return url;
    });
};

source.isChannelUrl = function (url) {
    return false;
};

source.getChannel = function (url) {
    throw new ScriptException("HDrezka has no channels");
};

source.getChannelContents = function (url, type, order, filters, continuationToken) {
    return new ContentPager([], false);
};

source.isContentDetailsUrl = function (url) {
    return parseItemUrl(url) !== null;
};

source.isPlaylistUrl = function (url) {
    const item = parseItemUrl(url);
    return item !== null && item.episode === null && (item.category === "series" || item.seriesHint);
};

source.getPlaylist = function (url) {
    const item = parseItemUrl(url);
    if (!item)
        throw new ScriptException("Not an HDrezka URL: " + url);
    const page = fetchItemPage(item.pageUrl);
    const meta = parseMeta(page, item);
    const episodes = parseEpisodes(page);
    const videos = episodes.map(function (ep) {
        return new PlatformVideo({
            id: new PlatformID(PLATFORM, `${meta.id}-s${ep.season}e${ep.episode}`, config.id),
            // Generic labels ("Серия 3") add nothing to "S1E3"; keep only real episode titles.
            name: `${meta.title} — S${ep.season}E${ep.episode}${ep.name && !/^Серия \d+$/.test(ep.name) ? " · " + ep.name : ""}`,
            thumbnails: thumbnailsFor(meta.poster),
            author: authorFor(meta),
            uploadDate: meta.uploadDate,
            duration: meta.duration,
            viewCount: -1,
            url: `${item.pageUrl}#s=${ep.season}&e=${ep.episode}`,
            isLive: false
        });
    });
    return new PlatformPlaylistDetails({
        id: new PlatformID(PLATFORM, meta.id, config.id),
        name: meta.title,
        thumbnails: thumbnailsFor(meta.poster),
        author: authorFor(meta),
        datetime: meta.uploadDate,
        url: item.pageUrl,
        videoCount: videos.length,
        thumbnail: meta.poster,
        contents: new VideoPager(videos, false)
    });
};

source.getContentDetails = function (url) {
    const item = parseItemUrl(url);
    if (!item)
        throw new ScriptException("Not an HDrezka URL: " + url);
    const page = fetchItemPage(item.pageUrl);
    const meta = parseMeta(page, item);
    const init = parsePlayerInit(page);
    if (!init)
        throw new UnavailableException("This HDrezka page has no player (trailer-only or removed title).");

    let season = null;
    let episode = null;
    if (init.isSeries) {
        season = item.season ?? init.season;
        episode = item.episode ?? init.episode;
    }

    const translators = parseTranslators(page, init, meta);
    const preferred = pickPreferredTranslator(translators, init.translatorId);
    const wanted = settingBool("loadAllTranslators", true)
        ? [preferred].concat(translators.filter(function (t) { return t !== preferred; }))
        : [preferred];

    const results = fetchStreams(meta.id, wanted, init, season, episode);

    const subtitles = collectSubtitles(results);
    const separate = settingBool("separateAudio", true) && separateSourcesSupported();
    const sources = separate ? buildSeparateSources(results, preferred, meta.duration) : buildMuxedSources(results, preferred, meta.duration);
    const videoSources = sources.video;

    if (videoSources.length === 0) {
        const blocked = page.includes("b-player__restricted");
        // Grayjay still holds login cookies, but rezka served the guest page.
        if (bridge.isLoggedIn() && isGuestPage(page))
            throw new ScriptLoginRequiredException("Your HDrezka login has expired. Log in to the HDrezka source again.");
        if (!bridge.isLoggedIn())
            throw new ScriptLoginRequiredException(blocked
                ? "HDrezka blocks this video in your region for guests. Log in to the HDrezka source to watch it."
                : "HDrezka returned no streams for guests. Log in to the HDrezka source and try again.");
        throw new UnavailableException(blocked
            ? "HDrezka blocks this video in your region."
            : "HDrezka returned no playable streams for this title.");
    }

    const name = init.isSeries ? `${meta.title} — S${season}E${episode}` : meta.title;
    const idValue = init.isSeries ? `${meta.id}-s${season}e${episode}` : meta.id;
    const detailsUrl = init.isSeries ? `${item.pageUrl}#s=${season}&e=${episode}` : item.pageUrl;

    return new PlatformVideoDetails({
        id: new PlatformID(PLATFORM, idValue, config.id),
        name: name,
        thumbnails: thumbnailsFor(meta.poster),
        author: authorFor(meta),
        uploadDate: meta.uploadDate,
        duration: meta.duration,
        viewCount: -1,
        url: detailsUrl,
        shareUrl: detailsUrl,
        isLive: false,
        description: buildDescription(meta, translators, preferred, separate, sources.excluded ?? []),
        video: sources.audio
            ? new UnMuxVideoSourceDescriptor(sources.video, sources.audio)
            : new VideoSourceDescriptor(sources.video),
        live: null,
        rating: meta.imdbRating !== null ? new RatingScaler(meta.imdbRating / 10) : null,
        subtitles: subtitles,
        getContentRecommendations: function () {
            return new ContentPager(parseRecommendations(page), false);
        }
    });
};

/** The "watch more" list on an item page (no extra request). */
function parseRecommendations(page) {
    const start = page.indexOf('class="b-sidelist"');
    return start === -1 ? [] : parseListing(page.substring(start));
}

/** rezka shows the "Вход" (log in) link only to guests. */
function isGuestPage(page) {
    return page.indexOf('class="b-tophead__login"') !== -1;
}

// ---------------------------------------------------------------------------
// Video/audio source descriptors
// ---------------------------------------------------------------------------

/**
 * Default mode: independent Video and Audio menus.
 *
 * rezka's CDN (nginx-vod-module) cuts each MP4 into HLS on the fly and can
 * select tracks by URL:
 *   <file>.mp4:hls:manifest-v1.m3u8     video only  (segments seg-N-v1.ts)
 *   <file>.mp4:hls:manifest-v2-a1.m3u8  audio only, but its playlist lists
 *                                        seg-N-a1.ts, which the CDN answers
 *                                        with the whole MP4; the audio-only
 *                                        segment is seg-N-v2-a1.ts, so a
 *                                        request modifier rewrites the names.
 * Video comes from one voiceover's files; each voiceover becomes an audio
 * source taken from its best file (higher qualities carry 190 kbps audio,
 * lower ones 96 kbps). Only voiceovers from the same cut are combined: rezka
 * flags camrip and director's-cut versions, which are different videos.
 */
function buildSeparateSources(results, preferred, duration) {
    if (results.length === 0)
        return { video: [], audio: null };
    const preferredResult = results.find(function (r) { return r.translator === preferred; }) ?? results[0];
    const group = results.filter(function (r) { return sameCut(r.translator, preferredResult.translator); });
    // Take the video from whichever voiceover in the group offers the most qualities.
    let videoResult = preferredResult;
    for (const r of group) {
        if (r.streams.length > videoResult.streams.length)
            videoResult = r;
    }

    // Everything the fallback may switch between, shared by this title's sources.
    const content = {
        duration: duration,
        // Qualities, lowest first.
        videos: videoResult.streams.map(function (stream) {
            return { name: stream.quality, dims: QUALITIES[stream.quality] ?? guessDimensions(stream.quality), file: stream.url };
        }),
        // Voiceovers; each lists its files best first (higher qualities carry better audio).
        voices: group.map(function (r) {
            return {
                name: voiceoverName(r.translator),
                language: voiceoverLanguage(r.translator),
                original: isOriginalAudio(r.translator),
                files: r.streams.map(function (stream) { return stream.url; }).reverse()
            };
        }),
        defaultVoice: 0
    };
    content.defaultVoice = Math.max(0, group.indexOf(preferredResult));
    const fullHd = content.videos.findIndex(function (v) { return v.name === "1080p"; });
    content.defaultVideo = fullHd >= 0 ? fullHd : content.videos.length - 1;

    return {
        video: content.videos.map(function (_, i) { return makeVideoTrack(content, i); }),
        audio: content.voices.map(function (_, i) { return makeAudioTrack(content, i, 0, i === content.defaultVoice); }),
        // Voiceovers of a different cut (camrip, director's cut) can't share this video.
        excluded: results.filter(function (r) { return group.indexOf(r) === -1; }).map(function (r) { return voiceoverName(r.translator); })
    };
}

/**
 * Fallback mode ("Separate voiceover and quality menus" off, or Grayjay Desktop):
 * - Desktop gets rezka's muxed HLS playlists (`HLSSource`): Desktop's player
 *   rejects unmuxed HLS pairs, and its `VideoUrlSource` + subtitle path throws
 *   in `DashBuilder` without `IStreamMetaDataSource`, whereas muxed HLS handles
 *   subtitles through `/Details/SubtitleHLS`.
 * - Android with "Separate voiceover and quality menus" off keeps muxed MP4
 *   files (`VideoUrlSource`) as a non-HLS fallback.
 * Each voiceover is a `language` group, which Grayjay shows as filter buttons
 * above the quality list.
 */
function buildMuxedSources(results, preferred, duration) {
    const useHls = !separateSourcesSupported();
    const video = [];
    for (const result of results) {
        const variants = result.streams.map(function (stream) {
            const dims = QUALITIES[stream.quality] ?? guessDimensions(stream.quality);
            const entry = {
                width: dims[0],
                height: dims[1],
                name: stream.quality,
                duration: duration,
                url: useHls ? muxedHlsUrl(stream.url) : stream.url,
                language: voiceoverLabel(result.translator),
                original: result.translator === preferred
            };
            if (!useHls) {
                entry.container = "video/mp4";
                entry.codec = "";
                entry.bitrate = 0;
            }
            return entry;
        });
        for (let i = 0; i < variants.length; i++)
            video.push(makeMuxedSource(variants, i, [i], useHls));
    }
    return { video: video, audio: null };
}

/** Each subtitle language once (voiceovers often ship the same subtitle files). */
function collectSubtitles(results) {
    const subtitles = [];
    const seen = {};
    for (const result of results) {
        for (const sub of result.subtitles) {
            if (seen[sub.name])
                continue;
            seen[sub.name] = true;
            subtitles.push({ name: sub.name, url: sub.url, format: "text/vtt", language: sub.language || undefined });
        }
    }
    return subtitles;
}

/**
 * Grayjay Desktop (bridge.buildPlatform "desktop") refuses an HLS video + HLS
 * audio pair when it picks the starting source ("Unmuxed sources require
 * IStreamMetaDataSource info to translate to dash"; DetailsController.SourceAuto
 * in Grayjay.Desktop), so Desktop gets the muxed MP4 files. Android plays the pair.
 */
function separateSourcesSupported() {
    return bridge.buildPlatform !== "desktop";
}

/** Muxed HLS playlist URL for a rezka MP4 (carries both video and audio). */
function muxedHlsUrl(mp4Url) {
    return `${mp4Url}:hls:manifest.m3u8`;
}

/** HLS playlist URL for a subset of a rezka MP4's tracks ("v1" = video, "v2-a1" = audio). */
function hlsTrackUrl(mp4Url, tracks) {
    return `${mp4Url}:hls:manifest-${tracks}.m3u8`;
}

/** seg-N-a1.ts (served as the whole MP4) -> seg-N-v2-a1.ts (audio-only segment). */
function audioOnlySegmentUrl(url) {
    return url.replace(/:hls:seg-(\d+)-a(\d+)\.ts(?=$|\?)/, ":hls:seg-$1-v2-a$2.ts");
}

// ---------------------------------------------------------------------------
// CDN fallback
//
// The CDN hosts (voidviral.org, stream.voidboost.one) redirect every file to
// one fixed node, the same node for both hosts, and some nodes don't answer
// from some networks; one dead node stops playback. A different file of the
// same title lives on another node. So sources implement Grayjay's
// getFallbackSource(): on a playback error the plugin checks which of the
// playing playlists (video, audio) still answers and swaps only the dead one:
// video to the nearest quality, audio to the same voiceover from another
// quality's file. If both answer, the error was transient and the same pair is
// retried. Grayjay makes up to 3 attempts per source change. The request
// modifiers record what is playing, since Grayjay would otherwise restart with
// the default quality and voiceover.
// ---------------------------------------------------------------------------

// What the player last requested a playlist for:
// video { content, index }, audio { content, voice, file }.
const activeTracks = { video: null, audio: null };

function videoPlaylistUrl(content, index) {
    return hlsTrackUrl(content.videos[index].file, "v1");
}

function audioPlaylistUrl(content, voice, file) {
    return hlsTrackUrl(content.voices[voice].files[file], "v2-a1");
}

function makeVideoTrack(content, index) {
    const video = content.videos[index];
    const source = new HLSSource({
        name: video.name,
        width: video.dims[0],
        height: video.dims[1],
        duration: content.duration,
        url: videoPlaylistUrl(content, index),
        priority: true
    });
    attachTrackHooks(source, content, function (url) {
        if (isPlaylistRequest(url))
            activeTracks.video = { content: content, index: index };
        return url;
    });
    return source;
}

function makeAudioTrack(content, voice, file, isDefault) {
    const v = content.voices[voice];
    const source = new HLSSource({
        name: v.name,
        duration: content.duration,
        url: audioPlaylistUrl(content, voice, file),
        language: v.language,
        // `priority` makes Grayjay start with this voiceover.
        priority: isDefault,
        original: v.original
    });
    attachTrackHooks(source, content, function (url) {
        if (isPlaylistRequest(url))
            activeTracks.audio = { content: content, voice: voice, file: file };
        return audioOnlySegmentUrl(url);
    });
    return source;
}

function isPlaylistRequest(url) {
    return /:hls:manifest-[^/]*\.m3u8/.test(url);
}

/**
 * Grayjay looks for these functions on the source object itself. The request
 * modifier runs for the playlist and every segment, in playback and downloads.
 */
function attachTrackHooks(source, content, onRequest) {
    source.getRequestModifier = function () {
        const modifier = new RequestModifier({ allowByteSkip: false });
        modifier.modifyRequest = function (url, headers) {
            return { url: onRequest(url), headers: headers };
        };
        return modifier;
    };
    source.getFallbackSource = function () {
        return fallbackFor(content);
    };
}

function fallbackFor(content) {
    const video = activeTracks.video && activeTracks.video.content === content
        ? activeTracks.video : { content: content, index: content.defaultVideo };
    const audio = activeTracks.audio && activeTracks.audio.content === content
        ? activeTracks.audio : { content: content, voice: content.defaultVoice, file: 0 };

    const responses = http.batch()
        .GET(videoPlaylistUrl(content, video.index), { "User-Agent": USER_AGENT }, false)
        .GET(audioPlaylistUrl(content, audio.voice, audio.file), { "User-Agent": USER_AGENT }, false)
        .execute();

    let videoIndex = video.index;
    let audioFile = audio.file;
    if (!isPlaylistOk(responses[0]))
        videoIndex = nearestOtherQuality(content, video.index);
    if (!isPlaylistOk(responses[1]))
        audioFile = (audio.file + 1) % content.voices[audio.voice].files.length;
    log(`HDrezka fallback: video ${content.videos[video.index].name} -> ${content.videos[videoIndex].name}, `
        + `audio ${content.voices[audio.voice].name} file ${audio.file} -> ${audioFile}`);
    return new UnMuxVideoSourceDescriptor(
        [makeVideoTrack(content, videoIndex)],
        [makeAudioTrack(content, audio.voice, audioFile, true)]);
}

function isPlaylistOk(response) {
    return !!response && response.isOk && typeof response.body === "string" && response.body.startsWith("#EXTM3U");
}

/** The next lower quality, or the next higher one when already at the lowest. */
function nearestOtherQuality(content, index) {
    if (content.videos.length < 2)
        return index;
    return index > 0 ? index - 1 : index + 1;
}

function nearestUntriedIndices(length, index, tried) {
    const out = [];
    for (let d = 1; d < length; d++) {
        if (index - d >= 0 && tried.indexOf(index - d) === -1)
            out.push(index - d);
        if (index + d < length && tried.indexOf(index + d) === -1)
            out.push(index + d);
    }
    return out;
}

/**
 * Muxed source that falls back through untried qualities of the same voiceover,
 * probing HLS playlists to skip dead CDN nodes without bouncing back.
 */
function makeMuxedSource(variants, index, tried, useHls) {
    const source = useHls ? new HLSSource(variants[index]) : new VideoUrlSource(variants[index]);
    const seen = tried ? tried.slice() : [index];
    source.getFallbackSource = function () {
        const candidates = nearestUntriedIndices(variants.length, index, seen);
        if (candidates.length === 0)
            return null;
        let next = candidates[0];
        const nextSeen = seen.slice();
        if (useHls) {
            const batch = http.batch();
            for (const c of candidates)
                batch.GET(variants[c].url, { "User-Agent": USER_AGENT }, false);
            const responses = batch.execute();
            let picked = false;
            for (let i = 0; i < candidates.length; i++) {
                nextSeen.push(candidates[i]);
                if (isPlaylistOk(responses[i])) {
                    next = candidates[i];
                    picked = true;
                    break;
                }
            }
            if (!picked) {
                nextSeen.length = seen.length;
                nextSeen.push(next);
            }
        } else {
            nextSeen.push(next);
        }
        log(`HDrezka muxed fallback: ${variants[index].name} -> ${variants[next].name}`);
        return new VideoSourceDescriptor([makeMuxedSource(variants, next, nextSeen, useHls)]);
    };
    return source;
}

function sameCut(a, b) {
    return a.isCamrip === b.isCamrip && a.isDirector === b.isDirector;
}

function isOriginalAudio(translator) {
    return /оригинал|original/i.test(translator.name);
}

/** Best-effort ISO 639-1 code of a voiceover (rezka voiceovers are Russian unless flagged). */
function voiceoverLanguage(translator) {
    const text = translator.name + " " + translator.language;
    if (/украин|україн|ukrain/i.test(text))
        return "uk";
    if (/казах/i.test(text))
        return "kk";
    if (/грузин/i.test(text))
        return "ka";
    if (isOriginalAudio(translator))
        return Language.UNKNOWN;
    return "ru";
}

// ---------------------------------------------------------------------------
// Listing pages (home + search)
// ---------------------------------------------------------------------------

class ListingPager extends ContentPager {
    constructor(pageUrlFor, page) {
        const current = page ?? 1;
        const html = fetchHtml(pageUrlFor(current));
        super(parseListing(html), hasNextPage(html));
        this.pageUrlFor = pageUrlFor;
        this.page = current;
    }

    nextPage() {
        this.page += 1;
        const html = fetchHtml(this.pageUrlFor(this.page));
        this.results = parseListing(html);
        this.hasMore = this.results.length > 0 && hasNextPage(html);
        return this;
    }
}

function parseListing(html) {
    const results = [];
    const blocks = html.split('<div class="b-content__inline_item"').slice(1);
    for (const block of blocks) {
        const url = matchOne(block, /data-url="([^"]+)"/);
        const id = matchOne(block, /data-id="(\d+)"/);
        if (!url || !id)
            continue;
        const link = /<div class="b-content__inline_item-link">\s*<a [^>]*>([\s\S]*?)<\/a>\s*<div[^>]*>([\s\S]*?)<\/div>/.exec(block);
        const title = decodeEntities(stripTags(link ? link[1] : ""));
        const infoLine = decodeEntities(stripTags(link ? link[2] : ""));
        const poster = matchOne(block, /<img src="([^"]+)"/);
        const category = matchOne(block, /<span class="cat ([a-z]+)">/) ?? "";
        const episodeInfo = decodeEntities(stripTags(matchOne(block, /<span class="info">([\s\S]*?)<\/span>/) ?? ""));
        const year = parseInt(matchOne(infoLine, /^(\d{4})/) ?? "", 10);
        const uploadDate = isNaN(year) ? 0 : Date.UTC(year, 0, 1) / 1000;
        const author = new PlatformAuthorLink(
            new PlatformID(PLATFORM, "hdrezka", config.id),
            infoLine || PLATFORM,
            baseUrl() + "/",
            null);
        const isSeries = category === "series" || episodeInfo.length > 0;
        const localUrl = rebaseUrl(url);

        if (isSeries) {
            results.push(new PlatformPlaylist({
                id: new PlatformID(PLATFORM, id, config.id),
                name: episodeInfo ? `${title} (${episodeInfo})` : title,
                thumbnails: thumbnailsFor(poster),
                author: author,
                datetime: uploadDate,
                // The fragment marks the URL as a series for isPlaylistUrl,
                // because cartoons/anime paths are shared by films and series.
                url: localUrl + "#series",
                videoCount: -1,
                thumbnail: poster
            }));
        } else {
            results.push(new PlatformVideo({
                id: new PlatformID(PLATFORM, id, config.id),
                name: title,
                thumbnails: thumbnailsFor(poster),
                author: author,
                uploadDate: uploadDate,
                duration: -1,
                viewCount: -1,
                url: localUrl,
                isLive: false
            }));
        }
    }
    return results;
}

function hasNextPage(html) {
    return /<a [^>]*href="[^"]*"[^>]*>\s*<span class="b-navigation__next/.test(html);
}

// ---------------------------------------------------------------------------
// Item pages
// ---------------------------------------------------------------------------

function parseItemUrl(url) {
    if (typeof url !== "string")
        return null;
    const match = /^https?:\/\/(?:www\.)?([^/#?]+)(\/[^#?]*)(?:\?[^#]*)?(?:#(.*))?$/.exec(url.trim());
    if (!match)
        return null;
    const host = match[1].toLowerCase();
    if (KNOWN_HOSTS.indexOf(host) === -1)
        return null;
    const pathMatch = ITEM_PATH_REGEX.exec(match[2]);
    if (!pathMatch)
        return null;
    const fragment = match[3] ?? "";
    const season = parseInt(matchOne(fragment, /(?:^|&)s=(\d+)/) ?? "", 10);
    const episode = parseInt(matchOne(fragment, /(?:^|&)e=(\d+)/) ?? "", 10);
    return {
        pageUrl: baseUrl() + match[2],
        category: pathMatch[1],
        id: pathMatch[2],
        season: isNaN(season) ? null : season,
        episode: isNaN(episode) ? null : episode,
        seriesHint: /(?:^|&)series(?:&|$)/.test(fragment)
    };
}

function fetchItemPage(pageUrl) {
    return fetchHtml(pageUrl);
}

function parseMeta(html, item) {
    const title = decodeEntities(stripTags(matchOne(html, /<h1 itemprop="name">([\s\S]*?)<\/h1>/) ?? "")) || "HDrezka";
    const originalTitle = decodeEntities(stripTags(matchOne(html, /<div class="b-post__origtitle"[^>]*>([\s\S]*?)<\/div>/) ?? ""));
    const poster = matchOne(html, /<div class="b-sidecover">\s*<a href="([^"]+)"/)
        ?? matchOne(html, /<meta property="og:image" content="([^"]+)"/);
    const description = decodeEntities(stripTags(matchOne(html, /<div class="b-post__description_text">([\s\S]*?)<\/div>/) ?? "")).trim();
    const imdb = parseFloat(matchOne(html, /b-post__info_rates imdb">[\s\S]*?<span class="bold">([\d.]+)<\/span>/) ?? "");
    const imdbVotes = matchOne(html, /b-post__info_rates imdb">[\s\S]*?<span class="bold">[\d.]+<\/span>\s*<i>\(([^)]*)\)<\/i>/);
    const kp = parseFloat(matchOne(html, /b-post__info_rates kp">[\s\S]*?<span class="bold">([\d.]+)<\/span>/) ?? "");
    const siteRating = parseFloat(matchOne(html, /<span itemprop="average">([\d.]+)<\/span>/) ?? "");
    const year = parseInt(matchOne(html, /href="[^"]*\/year\/(\d{4})\/"/) ?? "", 10);
    const minutes = parseInt(matchOne(html, /itemprop="duration">\s*(\d+)/) ?? "", 10);
    const director = decodeEntities(stripTags(matchOne(html, /itemprop="director"[\s\S]*?<span itemprop="name">([\s\S]*?)<\/span>/) ?? ""));
    const directorUrl = matchOne(html, /itemprop="director"[\s\S]*?<a href="([^"]+)"/);
    const country = decodeEntities(stripTags(matchOne(html, /<h2>Страна<\/h2>:<\/td>\s*<td>([\s\S]*?)<\/td>/) ?? ""));
    const genres = decodeEntities(stripTags(matchOne(html, /<h2>Жанр<\/h2>:<\/td>\s*<td>([\s\S]*?)<\/td>/) ?? ""));
    const translatorLine = decodeEntities(stripTags(matchOne(html, /<h2>В переводе<\/h2>:<\/td>\s*<td>([\s\S]*?)<\/td>/) ?? ""));

    return {
        id: item.id,
        title: title,
        originalTitle: originalTitle,
        poster: poster,
        description: description,
        imdbRating: isNaN(imdb) ? null : imdb,
        imdbVotes: imdbVotes,
        kpRating: isNaN(kp) ? null : kp,
        siteRating: isNaN(siteRating) ? null : siteRating,
        year: isNaN(year) ? null : year,
        uploadDate: isNaN(year) ? 0 : Date.UTC(year, 0, 1) / 1000,
        duration: isNaN(minutes) ? 0 : minutes * 60,
        director: director,
        directorUrl: directorUrl ? rebaseUrl(absoluteUrl(directorUrl)) : null,
        country: country,
        genres: genres,
        translatorLine: translatorLine
    };
}

/**
 * Reads the inline player bootstrap call:
 *   initCDNMoviesEvents(id, translatorId, camrip, ads, director, host, ..., {streams...})
 *   initCDNSeriesEvents(id, translatorId, season, episode, ..., host, ..., {streams...})
 */
function parsePlayerInit(html) {
    const match = /sof\.tv\.(initCDNMoviesEvents|initCDNSeriesEvents)\(([^{]*?)(\{[\s\S]*?\})\);/.exec(html)
        ?? /(initCDNMoviesEvents|initCDNSeriesEvents)\(([^{]*?)(\{[\s\S]*?\})\);/.exec(html);
    if (!match)
        return null;
    const args = match[2].split(",").map(function (a) { return a.trim().replace(/^'|'$/g, ""); });
    let options = {};
    try {
        options = JSON.parse(match[3]);
    } catch (e) {
        log("HDrezka: could not parse player options: " + e);
    }
    const isSeries = match[1] === "initCDNSeriesEvents";
    return {
        isSeries: isSeries,
        id: args[0],
        translatorId: args[1],
        isCamrip: isSeries ? "0" : (args[2] || "0"),
        isAds: isSeries ? "0" : (args[3] || "0"),
        isDirector: isSeries ? "0" : (args[4] || "0"),
        season: isSeries ? parseInt(args[2], 10) || 1 : null,
        episode: isSeries ? parseInt(args[3], 10) || 1 : null,
        streams: typeof options.streams === "string" ? options.streams : null,
        subtitle: options.subtitle,
        subtitleLanguages: options.subtitle_lns
    };
}

function parseTranslators(html, init, meta) {
    const translators = [];
    const list = matchOne(html, /<ul id="translators-list"[^>]*>([\s\S]*?)<\/ul>/);
    if (list) {
        const itemRegex = /<li ([^>]*)>([\s\S]*?)<\/li>/g;
        let m;
        while ((m = itemRegex.exec(list)) !== null) {
            const attrs = m[1];
            const id = matchOne(attrs, /data-translator_id="(\d+)"/);
            if (!id)
                continue;
            const title = decodeEntities(matchOne(attrs, /title="([^"]*)"/) ?? stripTags(m[2])).trim();
            const flag = matchOne(m[2], /<img [^>]*title="([^"]+)"/);
            translators.push({
                id: id,
                name: flag && title.indexOf(flag) === -1 ? `${title} (${flag})` : title,
                language: flag ?? "",
                isCamrip: matchOne(attrs, /data-camrip="(\d)"/) ?? "0",
                isAds: matchOne(attrs, /data-ads="(\d)"/) ?? "0",
                isDirector: matchOne(attrs, /data-director="(\d)"/) ?? "0",
                isPremium: /b-prem_translator/.test(attrs)
            });
        }
    }
    if (translators.length === 0) {
        translators.push({
            id: init.translatorId,
            name: meta.translatorLine || "Default",
            language: "",
            isCamrip: init.isCamrip,
            isAds: init.isAds,
            isDirector: init.isDirector,
            isPremium: false
        });
    }
    return translators;
}

function pickPreferredTranslator(translators, siteDefaultId) {
    const siteDefault = translators.find(function (t) { return t.id === siteDefaultId; }) ?? translators[0];
    const pref = settingIndex("preferredTranslator", TRANSLATOR_PREF.SITE_DEFAULT, 4);
    let match = null;
    if (pref === TRANSLATOR_PREF.ORIGINAL)
        match = translators.find(function (t) { return /оригинал|original/i.test(t.name); });
    else if (pref === TRANSLATOR_PREF.UKRAINIAN)
        match = translators.find(function (t) { return /украин|україн|ukrain/i.test(t.name + " " + t.language); });
    else if (pref === TRANSLATOR_PREF.DUBBING)
        match = translators.find(function (t) { return /дубляж|dubbing/i.test(t.name); });
    return match ?? siteDefault;
}

function parseEpisodes(html) {
    const episodes = [];
    const container = matchOne(html, /<div id="simple-episodes-tabs">([\s\S]*?)<\/div>/) ?? html;
    const itemRegex = /<li class="b-simple_episode__item[^"]*"([^>]*)>([\s\S]*?)<\/li>/g;
    let m;
    while ((m = itemRegex.exec(container)) !== null) {
        const season = parseInt(matchOne(m[1], /data-season_id="(\d+)"/) ?? "", 10);
        const episode = parseInt(matchOne(m[1], /data-episode_id="(\d+)"/) ?? "", 10);
        if (isNaN(season) || isNaN(episode))
            continue;
        episodes.push({ season: season, episode: episode, name: decodeEntities(stripTags(m[2])).trim() });
    }
    return episodes;
}

// ---------------------------------------------------------------------------
// Streams
// ---------------------------------------------------------------------------

/**
 * Returns [{ translator, streams: [{quality, url}], subtitles: [{name, url, language}] }]
 * for every translator that has playable streams.
 */
function fetchStreams(id, translators, init, season, episode) {
    const results = [];
    const pending = [];
    for (const translator of translators) {
        const isPageDefault = translator.id === init.translatorId
            && init.streams
            && (!init.isSeries || (season === init.season && episode === init.episode));
        if (isPageDefault)
            results.push(buildStreamResult(translator, init.streams, init.subtitle, init.subtitleLanguages));
        else
            pending.push(translator);
    }

    if (pending.length > 0) {
        const batch = http.batch();
        for (const translator of pending) {
            const form = init.isSeries
                ? { id: id, translator_id: translator.id, season: season, episode: episode, action: "get_stream" }
                : {
                    id: id, translator_id: translator.id, is_camrip: translator.isCamrip,
                    is_ads: translator.isAds, is_director: translator.isDirector, action: "get_movie"
                };
            batch.POST(`${baseUrl()}/ajax/get_cdn_series/?t=${Date.now()}`, encodeForm(form), ajaxHeaders(), true);
        }
        const responses = batch.execute();
        for (let i = 0; i < pending.length; i++) {
            const response = responses[i];
            if (!response || !response.isOk)
                continue;
            let data;
            try {
                data = JSON.parse(response.body);
            } catch (e) {
                continue;
            }
            if (!data || !data.success || typeof data.url !== "string" || !data.url)
                continue;
            results.push(buildStreamResult(pending[i], data.url, data.subtitle, data.subtitle_lns));
        }
    }

    // Keep the requested translator order (preferred first).
    results.sort(function (a, b) { return translators.indexOf(a.translator) - translators.indexOf(b.translator); });
    return results.filter(function (r) { return r.streams.length > 0; });
}

function buildStreamResult(translator, streamsString, subtitleString, subtitleLanguages) {
    return {
        translator: translator,
        streams: parseStreams(decodeStreams(streamsString)),
        subtitles: parseSubtitles(subtitleString, subtitleLanguages)
    };
}

/**
 * rezka obfuscates stream lists as "#h" + base64 with "//_//" separators and
 * base64-encoded junk made of the characters @ # ! ^ $ (2-3 chars each)
 * spliced in. Plain lists start with "[".
 */
function decodeStreams(data) {
    if (typeof data !== "string" || data.length === 0)
        return "";
    if (!data.startsWith("#"))
        return data;
    let cleaned = data.substring(2).split("//_//").join("");
    for (const junk of streamJunkTokens())
        cleaned = cleaned.split(junk).join("");
    const padded = cleaned + "===".slice((cleaned.length + 3) % 4);
    return utf8Decode(atob(padded));
}

let _streamJunkTokens = null;
function streamJunkTokens() {
    if (_streamJunkTokens)
        return _streamJunkTokens;
    const chars = ["@", "#", "!", "^", "$"];
    const tokens = [];
    for (const a of chars)
        for (const b of chars) {
            tokens.push(btoa(a + b));
            for (const c of chars)
                tokens.push(btoa(a + b + c));
        }
    // Longer tokens first so a 2-char token never eats part of a 3-char one.
    tokens.sort(function (x, y) { return y.length - x.length; });
    _streamJunkTokens = tokens;
    return tokens;
}

/** "[360p]url1 or url2,[480p]url3 or url4" -> [{quality, url}] preferring direct MP4. */
function parseStreams(decoded) {
    const streams = [];
    if (!decoded)
        return streams;
    for (const part of decoded.split(/,(?=\[)/)) {
        const m = /^\[([^\]]+)\]([\s\S]*)$/.exec(part.trim());
        if (!m)
            continue;
        const quality = stripTags(m[1]).trim();
        const urls = m[2].split(" or ").map(function (u) { return u.trim(); }).filter(function (u) { return /^https?:\/\//.test(u); });
        const mp4 = urls.filter(function (u) { return !/:hls:manifest\.m3u8$/.test(u); });
        // rezka lists each file on two CDN hosts; both redirect to the same node.
        if (mp4.length > 0)
            streams.push({ quality: quality, url: mp4[0] });
    }
    return streams;
}

/** "[Русский]https://...vtt,[English]https://...vtt" -> [{name, url, language}] */
function parseSubtitles(subtitleString, languages) {
    const subtitles = [];
    if (typeof subtitleString !== "string" || !subtitleString)
        return subtitles;
    for (const part of subtitleString.split(/,(?=\[)/)) {
        const m = /^\[([^\]]+)\](https?:\/\/\S+)$/.exec(part.trim());
        if (!m)
            continue;
        const code = languages && typeof languages === "object" ? (languages[m[1]] ?? "") : "";
        // rezka uses "ua" for Ukrainian; the ISO 639-1 code is "uk".
        subtitles.push({ name: m[1], url: m[2], language: code === "ua" ? "uk" : code });
    }
    return subtitles;
}

function guessDimensions(quality) {
    const height = parseInt(matchOne(quality, /(\d{3,4})p/) ?? "", 10);
    if (isNaN(height))
        return [0, 0];
    return [Math.round(height * 16 / 9), height];
}

// ---------------------------------------------------------------------------
// HTTP + Anubis
// ---------------------------------------------------------------------------

function fetchHtml(url) {
    let response = http.GET(url, pageHeaders(), true);
    if (response.isOk && isAnubisChallenge(response.body)) {
        solveAnubis(url, response.body, pageHeaders());
        response = http.GET(url, pageHeaders(), true);
    }
    if (!response.isOk)
        throw new ScriptException(`HDrezka request failed (${response.code}): ${url}`);
    if (isAnubisChallenge(response.body))
        throw new ScriptException("HDrezka bot protection (Anubis) could not be passed.");
    return response.body;
}

function isAnubisChallenge(body) {
    return typeof body === "string" && body.indexOf('id="anubis_challenge"') !== -1;
}

/**
 * Solves an Anubis proof-of-work challenge: find a nonce such that
 * sha256(randomData + nonce) starts with `difficulty` zero hex digits, then
 * hand it to the pass-challenge endpoint, which sets the auth cookie on the
 * client that made the request.
 */
function solveAnubis(pageUrl, html, headers) {
    const raw = matchOne(html, /<script id="anubis_challenge" type="application\/json">([\s\S]*?)<\/script>/);
    if (!raw)
        throw new ScriptException("Anubis challenge page without challenge data");
    const data = JSON.parse(raw);
    const challenge = data.challenge;
    const randomData = typeof challenge === "string" ? challenge : challenge.randomData;
    const challengeId = typeof challenge === "string" ? null : challenge.id;
    const rules = data.rules ?? {};
    const algorithm = rules.algorithm ?? "fast";
    if (algorithm !== "fast" && algorithm !== "slow")
        throw new ScriptException("Unsupported Anubis challenge type: " + algorithm);
    const difficulty = rules.difficulty ?? challenge.difficulty ?? 4;
    // Expected work is 16^difficulty hashes; 5 (~1M) is the most worth doing on a phone.
    if (difficulty > 5)
        throw new ScriptException("HDrezka bot protection is set too hard to solve in the app (difficulty " + difficulty + "). Try again later.");

    const prefix = "0".repeat(difficulty);
    const maxAttempts = 16 * Math.pow(16, difficulty);
    const started = Date.now();
    let nonce = 0;
    let hash = utility.sha256String(randomData + nonce);
    while (!hash.startsWith(prefix)) {
        nonce++;
        if (nonce > maxAttempts)
            throw new ScriptException("HDrezka bot protection could not be solved. Try again later.");
        hash = utility.sha256String(randomData + nonce);
    }

    const basePrefix = parseJsonScript(html, "anubis_base_prefix") ?? "";
    const origin = matchOne(pageUrl, /^(https?:\/\/[^/]+)/);
    const redir = pageUrl.substring(origin.length) || "/";
    let passUrl = `${origin}${basePrefix}/.within.website/x/cmd/anubis/api/pass-challenge`
        + `?response=${hash}&nonce=${nonce}&redir=${encodeURIComponent(redir)}&elapsedTime=${Date.now() - started}`;
    if (challengeId)
        passUrl += `&id=${encodeURIComponent(challengeId)}`;
    http.GET(passUrl, headers, true);
}

function parseJsonScript(html, id) {
    const raw = matchOne(html, new RegExp(`<script id="${id}" type="application/json">([\\s\\S]*?)</script>`));
    if (raw === null)
        return null;
    try {
        return JSON.parse(raw);
    } catch (e) {
        return null;
    }
}

function pageHeaders() {
    return {
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xhtml+xml",
        "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8"
    };
}

function ajaxHeaders() {
    return {
        "User-Agent": USER_AGENT,
        "Accept": "application/json, text/javascript, */*; q=0.01",
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "X-Requested-With": "XMLHttpRequest",
        "Origin": baseUrl(),
        "Referer": baseUrl() + "/"
    };
}

function encodeForm(form) {
    return Object.keys(form).map(function (k) {
        return encodeURIComponent(k) + "=" + encodeURIComponent(String(form[k]));
    }).join("&");
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function baseUrl() {
    return MIRRORS[settingIndex("mirror", 0, MIRRORS.length)];
}

function rebaseUrl(url) {
    const m = /^https?:\/\/[^/]+(\/.*)$/.exec(url);
    return m ? baseUrl() + m[1] : url;
}

function absoluteUrl(url) {
    return url.startsWith("/") ? baseUrl() + url : url;
}

function settingIndex(name, fallback, count) {
    const value = parseInt(settings?.[name], 10);
    if (isNaN(value) || value < 0 || value >= count)
        return fallback;
    return value;
}

function settingBool(name, fallback) {
    const value = settings?.[name];
    if (value === true || value === "true")
        return true;
    if (value === false || value === "false")
        return false;
    return fallback;
}

function thumbnailsFor(url) {
    return new Thumbnails(url ? [new Thumbnail(url, 720)] : []);
}

function authorFor(meta) {
    return new PlatformAuthorLink(
        new PlatformID(PLATFORM, meta.director || "hdrezka", config.id),
        meta.director || PLATFORM,
        meta.directorUrl || baseUrl() + "/",
        null);
}

function buildDescription(meta, translators, preferred, separate, excluded) {
    const lines = [];
    if (meta.originalTitle)
        lines.push(meta.originalTitle + (meta.year ? ` (${meta.year})` : ""));
    else if (meta.year)
        lines.push(String(meta.year));
    const ratings = [];
    if (meta.imdbRating !== null)
        ratings.push(`IMDb ${meta.imdbRating}${meta.imdbVotes ? ` (${meta.imdbVotes})` : ""}`);
    if (meta.kpRating !== null)
        ratings.push(`Кинопоиск ${meta.kpRating}`);
    if (meta.siteRating !== null)
        ratings.push(`HDrezka ${meta.siteRating}`);
    if (ratings.length)
        lines.push(ratings.join(" · "));
    if (meta.country)
        lines.push(meta.country + (meta.genres ? " · " + meta.genres : ""));
    if (meta.director)
        lines.push("Режиссер: " + meta.director);
    if (translators.length > 1) {
        lines.push("Озвучки: " + translators.map(function (t) { return t === preferred ? `${voiceoverName(t)} ✓` : voiceoverName(t); }).join(", "));
        if (separate)
            lines.push("🔊 Voiceover: ⚙ → Audio. Quality: ⚙ → Video.");
    }
    if (excluded.length > 0)
        lines.push(`Different video cut, not in the Audio menu: ${excluded.join(", ")}. Turn off "Separate voiceover and quality menus" to watch them.`);
    if (meta.description)
        lines.push("", meta.description);
    return lines.join("\n");
}

/** Translator name without rezka's "(+субтитры)" note; subtitles have their own menu section. */
function voiceoverName(translator) {
    return translator.name.replace(/\s*\(\+\s*субтитры\)/i, "").trim() || translator.name;
}

/** Label of the voiceover button in Grayjay's quality menu. */
function voiceoverLabel(translator) {
    return "🔊 " + voiceoverName(translator);
}

function matchOne(text, regex) {
    if (typeof text !== "string")
        return null;
    const m = regex.exec(text);
    return m ? m[1] : null;
}

function stripTags(html) {
    return String(html).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").replace(/ ([,.:;)])/g, "$1").trim();
}

function decodeEntities(text) {
    return String(text)
        .replace(/&nbsp;/g, " ")
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;|&apos;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&#(\d+);/g, function (_, code) { return String.fromCharCode(parseInt(code, 10)); })
        .replace(/&amp;/g, "&");
}

function utf8Decode(binary) {
    try {
        return decodeURIComponent(escape(binary));
    } catch (e) {
        return binary;
    }
}

