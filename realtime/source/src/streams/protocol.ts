// Easy Stream protocol, version 1: what a site signs, what the cloud answers, and
// what travels over the chat socket. Types and limits only, so the browser client and the backend
// helpers share them without pulling in each other's code.
//
// Under Live Stream's names: the grant's audience and key label, and the endpoints under /live-stream/v1. The cloud
// still takes the names before them (`easy-stream`, `easy-stream grant v1`, /easy-stream/v1), which earlier clients use.

export const GRANT_AUDIENCE = 'live-stream';
export const GRANT_KEY_LABEL = 'live-stream grant v1';
export const GRANT_MAX_LIFETIME_S = 7 * 24 * 3600;

export const STREAM_ID = /^[A-Za-z0-9-]{1,64}$/;
export const USER_ID = /^[\w.@-]{1,64}$/;
// A grant's `lang`: two or three letters, then up to three parts of a locale or a tag, 16 characters at most.
export const LANG = /^(?=.{2,16}$)[A-Za-z]{2,3}(?:[_-][A-Za-z0-9]{1,8}){0,3}$/;

export const JOIN_PATH = '/live-stream/v1/join';
// Where an encoder (OBS) posts its offer over WHIP, with the stream's ingest key as its bearer token, and
// the identity it has in the stream's room.
export const WHIP_PATH = '/live-stream/v1/whip';
export const INGEST_IDENTITY = 'ingest';
// A site's live streams, once (`?site=`), with how many watch each: a Live now list's, and a page's that follows a stream
// without watching it.
export const LIVE_PATH = '/live-stream/v1/live';
// A site's server turns a stream's reactions off or on, with a host's grant for it: `{ grant, on }`.
export const REACTIONS_PATH = '/live-stream/v1/reactions';
// ... or says how far behind live its viewers watch, 2 to 30 s: `{ grant, delay }`.
export const DELAY_PATH = '/live-stream/v1/delay';
export const CHAT_MAX = 500;
export const SLOW_MAX_S = 300;
// A reaction is one emoji, which a site chooses for its streams: these where it chooses none. The cloud takes any one
// emoji, and the names players sent before (REACTION_EMOJI's) as their emoji. A player offers the site's and shows no
// other.
export const REACTIONS = [ '❤️', '👏', '😂', '😮', '🔥' ] as const;
export const REACTION_EMOJI : Readonly<Record<string, string>> = { heart: '❤️', clap: '👏', laugh: '😂', wow: '😮', fire: '🔥' };
// The largest picture a viewer may choose, by its short side: Full HD comes only on auto, to a player that needs it.
// Under a bigger picture, 1440p or Ultra HD, Full HD may be chosen too (chosenMaxSide(), of the short sides sent): Ultra
// HD goes out with Full HD and 360p under it, and its viewers count as Ultra HD whichever they take.
export const CHOSEN_MAX_SIDE = 720;
export const chosenMaxSide = ( sides : readonly number[] ) : number => sides.some( ( side ) => side > 1080 ) ? 1080 : CHOSEN_MAX_SIDE;

export type Role = 'host' | 'guest' | 'viewer';
export type Source = 'camera' | 'microphone' | 'screen';
export type Quality = '720p' | '1080p';
// What a host may choose in the studio: Quality's two, 1440p and 2160p, Ultra HD, each in either
// detail.
export type Resolution = Quality | '1440p' | '2160p';
export type Detail = 'standard' | 'high';
// What a stream's viewers cost follows the bitrate its host sends. Each choice's, kbit/s: the most its top
// layer takes, a camera's or a screen's in any codec, and what the studio tells OBS to send.
export const CHOICE_KBPS : Readonly<Record<Resolution, Readonly<Record<Detail, number>>>> = {
    '720p': { standard: 2500, high: 4500 },
    '1080p': { standard: 4500, high: 7500 },
    '1440p': { standard: 7500, high: 10000 },
    '2160p': { standard: 12000, high: 17000 }
};
// The most a stream takes from OBS over WHIP. A browser sends 360 lines beside every size, under 1 Mbit/s. OBS's Total Layers are
// even parts of its picture, in size and in bitrate (its WHIPSimulcastEncoders.hpp), so the smallest of three has 360
// lines at 1.5 Mbit/s under Full HD, 480 at 2.5 under 1440p and 720 at 4 under Ultra HD, nothing a slow connection takes.
// An app that sends RTMP may send more (IngestReply.rtmp_most): the cloud makes its smaller sizes, 360 lines among them.
export const ENCODER_MOST : Resolution = '1080p';
// What a viewer of a stream counts for, toward the site's unmetered viewers and in credits above them, by the level its
// bitrate falls in, each up to and with its kbit/s: a half in HD at Standard, one up to INCLUDED_KBPS (HD in High, Full HD
// at Standard), 5/3 in Full HD at High and 1440p at Standard, 5/2 in 1440p at High, and in Ultra HD 10/3 at Standard and 5
// at High. So 50 unmetered viewers are 100, 50, 30, 20, 15 and 10 of them. Above the last
// level, which only an encoder reaches, one more for each WEIGHT_STEP_KBPS begun, the last level's own price, up to
// WEIGHT_MAX. All are whole sixths, which the cloud counts in.
export const INCLUDED_KBPS = 5000;
export const WEIGHTS : ReadonlyArray<readonly [ kbps : number, weight : number ]> = [ [ 2500, 1 / 2 ], [ INCLUDED_KBPS, 1 ], [ 7500, 5 / 3 ], [ 10000, 5 / 2 ], [ 12000, 10 / 3 ], [ 17000, 5 ] ];
export const WEIGHT_STEP_KBPS = 3400;
export const WEIGHT_MAX = 20;
export const weightOf = ( kbps : number ) : number => WEIGHTS.find( ( [ most ] ) => kbps <= most )?.[ 1 ] ?? Math.min( WEIGHT_MAX, Math.ceil( kbps / WEIGHT_STEP_KBPS ) );
export type ChatRight = 'write' | 'read';
export type Reaction = string;

// The claims a site signs. The order here is the order signers write them in, so the same claims
// give the same token in every language (vectors/grants.json).
export interface GrantClaims {
    iss : string;
    aud? : typeof GRANT_AUDIENCE;
    str : string;
    role : Role;
    sub? : string;
    name? : string;
    avatar? : string;
    // The person's language, as the site has it (a WordPress locale, `uk`, `pt_BR`, or a BCP 47 tag, `pt-BR`), LANG's:
    // the cloud hands it to the media server with them, and a recording's transcript takes it for what they say.
    lang? : string;
    chat? : ChatRight;
    mod? : boolean;
    src? : Source[];
    // The site's own cap on the picture this person sends. Without it, the site's plan sets the best (the join's
    // `you.quality`); the WordPress plugin sends none, its hosts choosing in the studio. Without it, Ultra HD may be
    // chosen, which a cap never names: the top cap is no cap.
    q? : Exclude<Resolution, '2160p'>;
    // The site's own cap on the detail: 'standard' keeps this host to Standard detail, whatever the resolution. Without
    // it, High may be chosen.
    d? : 'standard';
    // false: the stream takes no guests. This person neither raises a hand nor comes on stage, and a
    // host invites nobody.
    stage? : boolean;
    // The stream's chat rules, which every grant for it carries as `stage`:
    // - `offline`: the chat while the stream isn't live, before it starts and after it ends ('open' or 'closed';
    //   without it, open before the start and closed after the end); its moderators always write;
    // - `links`: false takes links only from its moderators;
    // - `fresh`: a host's going live empties the chat;
    // - `people`: who sees who is here ('mods', the default, or 'all');
    // - `viewers`: who is told how many watch ('all', the default, or 'mods': its hosts and moderators alone).
    offline? : 'open' | 'closed';
    links? : boolean;
    fresh? : boolean;
    people? : 'all' | 'mods';
    viewers? : 'all' | 'mods';
    // false: the stream takes no reactions, as its site has it set. The stream's own state, which the site changes the
    // moment its setting does (REACTIONS_PATH), rules once there is one.
    reactions? : boolean;
    // true: the site hears this person's watch at its webhook, as they start and stop watching the stream live
    // (stream.joined and stream.left). Only for someone signed in (`sub`). An app hears them without it.
    track? : boolean;
    // true, in a host's grant: the stream goes live as its encoder connects over WHIP, with nobody in the studio, and
    // again after it ended by itself (its room closed with nobody in it). After a host's end, its encoder stays out
    // until a host takes the stream's key again. Its chat is emptied then where `fresh` says so.
    autostart? : boolean;
    // In a host's grant, whether they are told what the stream costs its site as it runs (the socket's `cost`): true for
    // the site's administrators, who pay for it, false for any other host. Without it nothing is said either way, as from
    // a site before it.
    cost? : boolean;
    org? : string[];
    iat? : number;
    exp : number;
}

export const CLAIM_ORDER = [ 'iss', 'aud', 'str', 'role', 'sub', 'name', 'avatar', 'lang', 'chat', 'mod', 'src', 'q', 'd', 'stage', 'offline', 'links', 'fresh', 'people', 'viewers', 'reactions', 'track', 'autostart', 'cost', 'org', 'iat', 'exp' ] as const;

export type StreamPhase = 'idle' | 'live' | 'ended';

export interface StreamState {
    id : string;
    state : StreamPhase;
    started_at : number | null;
    ended_at : number | null;
    // A live stream's encoder gone from its room since then (ms): the cloud ends it once it stays gone. Absent while it
    // sends, and from a cloud before it.
    encoder_lost_at? : number;
    // With it, the size of the picture that had the cloud take OBS off the air, larger than it takes from OBS
    // (ENCODER_MOST): OBS has to start again with a smaller one. Absent where it just stopped.
    encoder_over? : { width : number, height : number };
    // How far behind live its viewers watch, s, as its site set it (DELAY_PATH), over what the page says, which may be
    // from before it changed; `delay { seconds }` says when it does. Absent where the site has not set it, and from a
    // cloud before it.
    delay? : number;
    // What a live stream goes out with, as its host chose it (`live`), which its viewers count at: what everyone on stage
    // shares of a viewer (share.ts). Absent while it isn't live, where its studio said none, and from a cloud before it.
    chosen? : Chosen;
}

export interface Chosen {
    quality : Resolution;
    detail : Detail;
}

// A stream in a site's live list (LIVE_PATH): `{ ok: true, live: LiveStream[] }`.
export interface LiveStream {
    id : string;
    started_at : number;
    viewers : number;
}

export interface You {
    identity : string;
    role : Role;
    name : string;
    chat : ChatRight;
    mod : boolean;
    // Whether this person may come on stage (or for a host, invite): the grant's `stage`. Absent from
    // a cloud that predates it, which means yes.
    stage? : boolean;
    src? : Source[];
    // The best picture this person may send: 1080p, on every plan that streams, or 720p where the grant's `q`
    // caps it. Only the join says it, not the socket's hello. It stays the best of those two for older players,
    // which take any other value for 720p.
    quality? : Quality;
    // The most this host may choose, from the grant's `q` and `d` alone: every plan that streams has all
    // of it, each viewer weighted by what it sends them (weightOf()). Absent from a cloud before it, which takes
    // `quality` and Standard.
    allowed? : { quality : Resolution, detail : Detail };
    // What the stream goes out with while it is live, as its host declared it (`live`, or the OBS key's for an encoder's
    // autostart), within `allowed`: a studio opened again on a live stream sends this, not its own default. A host's
    // join only, absent while the stream is not live and from a cloud before it.
    chosen? : { quality : Resolution, detail : Detail };
    // The chat's rules for this person, from the socket's hello; absent from a cloud before them. `offline`: the chat
    // while the stream isn't live ('open', 'closed', or null: open before the start, closed after the end; always
    // 'open' for a moderator). `links`: whether their links are taken. `people`: whether they may see who is here.
    offline? : 'open' | 'closed' | null;
    links? : boolean;
    people? : boolean;
    // Whether this host is told what the stream costs its site as it runs (`cost`), where the grant says: false for a host
    // who doesn't pay for it, whose studio shows nothing of credits. Absent where the grant says nothing.
    cost? : boolean;
}

// Someone signed in and watching or on the stream (`people`). `timeoutUntil`: for moderators, until when they may not write.
// `kind`, in the list a moderator asks for with `everyone`, which has the anonymous too: `member` signed in, `chat_guest`
// a guest of the site's chat by the name they gave it, `visitor` someone nobody knows (named "Guest" by the cloud).
export interface Person {
    identity : string;
    name : string;
    avatar : string | null;
    role : Role;
    timeoutUntil? : number;
    kind? : PersonKind;
}

export type PersonKind = 'member' | 'chat_guest' | 'visitor';

// Someone banned from the stream (`bans`), by who they were when banned; `name` '' and `at` null for one banned
// before names were kept.
export interface Banned {
    identity : string;
    name : string;
    avatar : string | null;
    at : number | null;
}

export interface MediaSeat {
    url : string;
    token : string;
}

export interface JoinReply {
    ok : true;
    stream : StreamState;
    you : You;
    media : MediaSeat;
    // A viewer's link to the stream in chunks on the mesh's nodes (low-latency HLS),
    // where the cloud cuts the stream: `url` the stream's base, its token in the path, `expires` in ms. A new one from
    // the chat socket's `chunks`. Absent for a host or guest, a stream not cut, and from a cloud before it.
    chunks? : ChunksLink;
    // The most viewers the stream's room takes (the beta's 50); absent from a cloud before it.
    audience? : number;
    // `url`: the socket's origin, the join's own when absent. `multi`: the socket can carry every stream of the
    // browser, each a `watch`; absent from a cloud before it.
    chat : { url? : string, path : string, namespace : string, token : string, multi? : boolean };
    // For a host, what the site has left to stream with, as WordPlus Cloud last said; null while it hasn't. Absent from
    // a cloud before 2026-10-12, and for anyone else.
    usage? : Usage | null;
}

export interface ChunksLink {
    url : string;
    expires : number;
    // Where it fetches from: the mesh's nodes, or the overflow, a CDN's pull zone in front of them that takes a busy
    // stream's new viewers (since 2026-12-08; absent from a cloud before it: the nodes). A renewal sends it back.
    origin? : ChunksOrigin;
}

export type ChunksOrigin = 'mesh' | 'overflow';

// What the site's account has left to stream with, in WordPlus Cloud's credits (a credit is a minute of a stream's
// viewer above the site's unmetered ones; one balance an account, its plan's each UTC month, then bought credits, then
// up to a month's allowance borrowed), from the join (a host's) and the check.
export interface Usage {
    // As WordPlus Cloud last said; null where it said nothing: the plan's credits left this month × 60 (0 while
    // borrowing), the bought credits, and how far into next month's allowance the account has borrowed × 60 (0, null
    // or absent when it hasn't), and that allowance, the most it may borrow, × 60.
    included_left_seconds : number | null;
    credits_left : number | null;
    borrowed_seconds? : number | null;
    allowance_seconds? : number | null;
    // Whether its streams take new viewers above the unmetered ones: false once a month's allowance is borrowed too,
    // until more are bought.
    admit : boolean;
    // The viewers at once the site's streams take unmetered, taking no credits and always let in (50 a WordPress
    // site); null where the cloud says none, absent from a cloud before 2026-10-13.
    unmetered_viewers? : number | null;
    // Where the account buys credits.
    buy_url : string | null;
    // What credits cost to buy, 1,000 of them in a currency (its three letters), for the cost in money; null where the
    // cloud doesn't know, absent from a cloud before it.
    credit_price? : CreditPrice | null;
    // The credits a live minute from an app over RTMP takes, by the size of its picture; null or absent where the cloud says none.
    rtmp_per_minute? : Partial<Record<Resolution, number>> | null;
    // When WordPlus Cloud said it, ms.
    at : number;
}

export interface CreditPrice {
    per_1000 : number;
    currency : string;
}

// What a stream costs its site as it runs, told a host whose grant says `cost`: the hello's `cost` and the event of that
// name, at each count of the viewers (every 5 s), while the stream is live. A credit is a minute of a viewer above the
// site's unmetered ones, each viewer counted by what the stream sends (weightOf()).
// - The site's, all its live streams together: `viewers` the people, `counted` what they count, `unmetered` how many of
//   those take nothing (null where the site has none), `rate` the credits they take a minute.
// - `stream`, this stream's own: its viewers, what each counts for (`weight`) and all of them (`counted`), its share of
//   the credits a minute, and the credits it has taken since it went live. Null where the count didn't have it yet.
// - `beside`: what a stream takes for something other than its viewers, none of it in `rate` and `credits`, and
//   `beside_rate` all the site's live streams' a minute. An empty list takes nothing; absent, the cloud doesn't say (one
//   before 2026-12-25, or while it doesn't know the price).
export interface StreamCost {
    at : number;
    viewers : number;
    counted : number;
    unmetered : number | null;
    rate : number;
    beside_rate? : number;
    stream : { viewers : number, weight : number, counted : number, rate : number, credits : number, beside? : CostItem[] } | null;
}

// Something a stream takes credits for beside its viewers: what it takes a minute now, 0 once it is over, and has taken
// since the stream went live. `recording`: the cloud's. `rtmp`: sending over RTMP, which no cloud says yet. A kind a studio
// doesn't know counts all the same.
export interface CostItem {
    kind : 'recording' | 'rtmp' | ( string & {} );
    rate : number;
    credits : number;
}

// The check a site's admin and a host's studio ask (`POST`, `{grant}`): whether the cloud takes the site's grants,
// and what it has left.
export const CHECK_PATH = '/live-stream/v1/check';

// `no_hours`: a viewer, while the site's streams take no new ones (its account's credits spent, a month's allowance
// borrowed too; the code kept from when they were hours).
export type JoinError = 'bad_request' | 'bad_grant' | 'expired' | 'not_licensed' | 'not_included' | 'wrong_origin' | 'banned' | 'rate' | 'no_hours' | 'server';

export interface JoinFailure {
    ok : false;
    error : JoinError;
    retry_after? : number;
}

export interface ChatMessage {
    id : string;
    from : { id : string, name : string, avatar : string | null, role : Role };
    text : string;
    at : number;
}

export interface Hand {
    identity : string;
    name : string;
    at : number;
}

// What everyone sees on stage, as the host chose: everyone in a grid, the one speaking large, or one
// person (or OBS's picture, `ingest`) alone. `corner`: where the camera of the one sharing a screen sits over
// it, as the host dragged it, its left and top as shares of the room the stage leaves it (0 to 1); none is the
// bottom corner.
export interface Layout {
    mode : 'grid' | 'speaker' | 'spotlight';
    identity : string | null;
    corner? : Corner;
}

export interface Corner {
    x : number;
    y : number;
}

export const LAYOUTS = [ 'grid', 'speaker', 'spotlight' ] as const;

// A timeout lasts from a minute to a day.
export const TIMEOUT_MIN_S = 60;
export const TIMEOUT_MAX_S = 24 * 3600;

// A player's account of how the stream plays for it, `trace { lines }`, which the cloud keeps beside the media servers'
// record of the stream's room: numbers and moments only, never a name, an address or a word of the chat. Each line at
// most TRACE_LINE_MAX characters, TRACE_BATCH_MAX a batch, a batch every TRACE_EVERY_MS at most, and TRACE_SESSION_MAX
// lines a player in all. Answered `{ ok }`; a cloud before it answers nothing, and a player waits for no answer.
export const TRACE_LINE_MAX = 300;
export const TRACE_BATCH_MAX = 50;
export const TRACE_EVERY_MS = 5000;
export const TRACE_SESSION_MAX = 1000;

// What a viewer watching in chunks plays, `played { report }`, which the cloud keeps for the operators' live view beside
// the media servers' report of each WebRTC session (since 2026-12-09, realtime-client 1.0.108): the same figures a WebRTC
// client tells its node, under the same names, and what only chunks have (how far behind live, its stalls, its HTTP).
// Numbers and the browser's names only, never a name, an address or a word of the chat. Sent every PLAYED_EVERY_MS, or
// as the cloud's answer asks (`{ ok, every }`, slower for a big audience), and at once when it stops playing, never two
// within PLAYED_MIN_MS. Its browser once, and again when the answer asks (`client: true`). At most PLAYED_MAX_BYTES as
// JSON. A cloud before it answers nothing, and the player goes on every PLAYED_SILENT_MS.
export const PLAYED_EVERY_MS = 10_000;
export const PLAYED_SILENT_MS = 60_000;
export const PLAYED_MIN_MS = 3000;
export const PLAYED_MAX_BYTES = 6000;
export const PLAYED_TRACKS_MAX = 16;

export interface ChunkPlayed {
    // ms this report covers, since the one before (or since the player started)
    span : number;
    // the host it fetches from now (a node's own name, the shared name, or the overflow's), and which of them
    node : string;
    origin : ChunksOrigin;
    // how far behind live it plays and how much it holds ahead, ms; null before it plays
    behindMs : number | null;
    aheadMs : number;
    // since the last report: the times it stopped for want of data, and for how long, ms
    stalls : number;
    stalledMs : number;
    // since the last report: what came, kbit/s; its download speed as it measures the parts that came alone; the
    // fastest answer to its index (a round trip and the node's reply), ms; requests and those that failed, by status
    // ("0" for no answer at all)
    kbps : number;
    speedKbps? : number;
    rttMs? : number;
    requests : number;
    errors? : Record<string, number>;
    // its rate while catching up with live, where it plays faster than 1
    rate? : number;
    // its own judgement of its connection, as WebRTC's connection quality is said
    quality? : 'excellent' | 'good' | 'poor' | 'lost';
    tracks : ChunkPlayedTrack[];
    // the browser, the first report and after it changed
    client? : ChunkClient;
    // its machine and page since the last report, as a WebRTC client's health report says them
    health? : ChunkHealth;
}

export interface ChunkPlayedTrack {
    // whose, and which of theirs, as the node's index names them
    from : string;
    sid : string;
    kind : 'video' | 'audio';
    // a shared screen and its sound since realtime-client 1.0.148. A cloud before that takes them for the first two
    source : 'camera' | 'microphone' | 'screen' | 'screen_audio';
    codec? : string;
    kbps : number;
    // a picture's: its height now, the heights it may load (largest first), frames shown a second, dropped, freezes
    // and their ms (as WebRTC counts a freeze), and the ms it was not shown (its tile hidden, the page in the background)
    height? : number;
    heights? : number[];
    fps? : number;
    dropped? : number;
    freezes? : number;
    freezeMs? : number;
    hiddenMs? : number;
    // a sound's channels
    channels? : number;
}

export interface ChunkClient {
    // "Chrome 143", "Safari 26", "macOS 15", "iOS 26.5", "Windows 11", "Android 15"; the device where it says it
    browser? : string;
    os? : string;
    device? : string;
    deviceType? : 'phone' | 'tablet' | 'desktop';
    // the network's type and Chromium's estimate of it, "4g,8.5,100" (class, Mbit/s down, ms round trip)
    network? : string;
    netQuality? : string;
    // the product and its version showing the stream ("live-stream" "0.2.4"), and this client's
    app? : string;
    appVersion? : string;
    realtimeClient? : string;
}

export interface ChunkHealth {
    cpu? : 'nominal' | 'fair' | 'serious' | 'critical';
    cpuMs? : number;
    hangs? : number;
    hangMs? : number;
    hiddenMs? : number;
    battery? : boolean;
    machine? : { cores? : number, memGb? : number, gpu? : string };
}

export interface Hello {
    stream : StreamState;
    you : You;
    viewers : number;
    // The most watching at once since the stream went live, at least `viewers`; 0 while it isn't live. Absent from a
    // cloud before 2026-10-12.
    peak? : number;
    slow : number;
    history : ChatMessage[];
    hands : Hand[];
    // Absent from a cloud that predates them: none pinned, the grid, not timed out.
    pinned? : ChatMessage | null;
    layout? : Layout;
    // Until when this person may not write in the chat, in ms.
    timeout? : number | null;
    // Whether the stream takes reactions now; `reacting { on }` says when that changes. Absent from a cloud before it:
    // it does.
    reactions? : boolean;
    // What the page does with the stream's pictures while it is hidden, by how many watch against the number the cloud
    // sets: keeps each coming at its smallest layer (`low`), or pauses them (`pause`); `hidden` says when that changes.
    // Absent from a cloud before 2026-10-23: paused.
    hidden? : HiddenPictures;
    // For a host whose grant says `cost`, what the stream costs its site as it last was counted, while it is live; the
    // event `cost` says it anew at each count.
    cost? : StreamCost;
}

export type HiddenPictures = 'low' | 'pause';

export type Ack<T extends object = {}> = ( { ok : true } & T ) | { ok : false, error : string };

// The answer to a host's `ingest`: the stream's key for streaming from OBS, and the WHIP endpoint's path
// on the cloud's origin.
export interface IngestReply {
    key : string;
    path : string;
    // Where an app or device that sends RTMP is pointed, with the same key as its stream name. Absent where the cloud
    // takes none, and from a cloud before it.
    rtmp? : string;
    // The largest picture this host may send over RTMP, where that is above ENCODER_MOST: with a small copy beside it, which
    // the cloud makes.
    rtmp_most? : Resolution;
    // Why the stream's encoder was turned away, where that was within the last minute.
    refused? : EncoderRefused;
}

// Why the cloud did not take an encoder that sends RTMP, which only sees that it was cut off: a picture that is not
// H.264, none at all, one larger than its host may send (its size), a sound that is not AAC or MP3, no room for another stream,
// or no credits left for one.
export interface EncoderRefused {
    reason : 'codec' | 'no_picture' | 'too_big' | 'sound_codec' | 'full' | 'no_credits';
    width? : number;
    height? : number;
    at : number;
}

// The answer to a `watch` on a socket of several streams: the watch, which the stream's requests name (`w`), the
// stream's key, which its events carry last, and its hello.
export interface Watched {
    w : string;
    key : string;
    hello : Hello;
}

// Server to client events on the chat socket. Each carries last whom it is for: the stream's key, the key and
// `/mods`, or the key, `/` and an identity (a socket of one stream may leave it be).
export interface ServerEvents {
    hello : ( hello : Hello ) => void;
    state : ( state : StreamState ) => void;
    chat : ( message : ChatMessage ) => void;
    chat_deleted : ( p : { id : string } ) => void;
    reactions : ( counts : Partial<Record<Reaction, number>> ) => void;
    // The audience, and the stream's peak since it went live (absent from a cloud before 2026-10-12).
    viewers : ( p : { n : number, peak? : number } ) => void;
    // How far behind live the stream's viewers watch, as its site has just set it (StreamState's `delay`).
    delay : ( p : { seconds : number } ) => void;
    // What the page does with the stream's pictures while hidden, once that changes (the hello's `hidden`).
    hidden : ( p : { pictures : HiddenPictures } ) => void;
    slow : ( p : { seconds : number } ) => void;
    hands : ( hands : Hand[] ) => void;
    // To the stream's hosts and moderators: its encoder was turned away, and why.
    encoder_refused : ( p : EncoderRefused ) => void;
    // To them: an app that sends RTMP has just connected, its picture still to come.
    encoder_coming : ( p : object ) => void;
    invited : () => void;
    unstaged : () => void;
    banned : () => void;
    pinned : ( p : { message : ChatMessage | null } ) => void;
    layout : ( layout : Layout ) => void;
    // To a guest whose microphone the host muted.
    muted : () => void;
    // To someone timed out of the chat.
    timeout : ( p : { until : number } ) => void;
    // A stream taken off the overflow: a viewer on it whose draw (a number from 0 to 1 it took once) is under `share`
    // renews its link asking for `origin`, a share more each step (since 2026-12-08).
    chunks_move : ( p : { origin : ChunksOrigin, share : number } ) => void;
}
