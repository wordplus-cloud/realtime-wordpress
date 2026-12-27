// What playbackStats() and sendingDetail() answer (playback.ts and sending.ts measure them): plain data, with nothing
// of the RTC client's in it, so a public type can carry it without importing @wordplus/rtc-client.

export type LayerQuality = 'high' | 'medium' | 'low';

// A layer of a picture as its sender sends it (simulcast): 0 for a size the sender doesn't say (an encoder over WHIP).
export interface PictureLayer {
    quality : LayerQuality;
    width : number;
    height : number;
    // The most it takes, kbit/s, where its sender says.
    kbps? : number;
}

export interface VideoIn {
    codec : string | null;
    width : number;
    height : number;
    fps : number;
    kbps : number;
    // The sender's layer arriving, by its height; null where the sender's layers say no sizes.
    layer : LayerQuality | null;
    layers : PictureLayer[];
    lossPct : number;
    jitterMs : number;
    // How long frames wait to play, on average over the last second (the jitter buffer, with the media server's
    // playout delay).
    bufferMs : number;
    dropped : number;
    freezes : number;
    frozenMs : number;
    nacks : number;
    plis : number;
    decoder : string | null;
    hardware : boolean | null;
}

export interface AudioIn {
    codec : string | null;
    kbps : number;
    lossPct : number;
    jitterMs : number;
    bufferMs : number;
    // The share of the sound the browser made up for what didn't come, over the last second.
    concealedPct : number;
    // The share it played slower or faster than it came, over the last second, to grow or shrink its buffer: music
    // stretched so warbles. Absent where the browser doesn't count it.
    stretchedPct? : number;
}

// A picture or a sound that arrives, as VideoIn and AudioIn say it, and whose it is: the participant who sends it, and
// which of theirs, as their camera beside the screen they share.
export interface PictureIn extends VideoIn {
    from : string;
    source : 'camera' | 'screen';
}

export interface SoundIn extends AudioIn {
    from : string;
    source : 'microphone' | 'screen';
}

export interface TransportIn {
    // `udp` or `tcp`, and whether through a relay (TURN), over which protocol.
    protocol : string | null;
    relayed : boolean | null;
    relayProtocol : string | null;
    rttMs : number | null;
}

export interface MediaServer {
    // The address joined (the seat's), and the node and region that answered, where it says.
    url : string | null;
    node : string | null;
    region : string | null;
    version : string | null;
}

// What a sender's picture or sound is held back by: the browser's quality limitation, or none.
export type SendLimit = 'bandwidth' | 'cpu' | 'other' | null;

// One layer of a picture as it goes out (simulcast): its size and rate, what the encoder makes it with, and what the
// media server says of it (loss and round trip, from its receiver reports).
export interface LayerOut {
    rid : string | null;
    // Off while no viewer's player needs it: the media server turned it off (dynacast).
    active : boolean;
    width : number;
    height : number;
    fps : number;
    kbps : number;
    // What the browser's bandwidth estimate aims this layer at.
    targetKbps : number | null;
    // Sent again for what was lost.
    resentKbps : number;
    limited : SendLimit;
    encoder : string | null;
    hardware : boolean | null;
    lossPct : number;
    rttMs : number | null;
    nacks : number;
    plis : number;
    firs : number;
}

export interface VideoOut {
    source : 'camera' | 'screen';
    codec : string | null;
    // The picture the camera or screen gives the encoder.
    capture : { width : number, height : number, fps : number } | null;
    // The largest first.
    layers : LayerOut[];
    kbps : number;
    // How long the encoder was held back by each reason since the picture began going out.
    limitedMs : { bandwidth : number, cpu : number, other : number };
}

export interface AudioOut {
    // Which sound: the microphone, or a shared screen's.
    source : 'microphone' | 'screen';
    codec : string | null;
    // Whether it goes in RED, each packet carrying the frame before (the sender's first codec: the statistics name the
    // Opus inside), and its cap, in kbps. Null where the sender does not say.
    red : boolean | null;
    maxKbps : number | null;
    // Whether viewers are offered it in two channels (the media server's record of the track), null where it does not say.
    stereo : boolean | null;
    kbps : number;
    lossPct : number;
    jitterMs : number;
    rttMs : number | null;
    // The microphone's level, 0 to 1.
    level : number | null;
    muted : boolean;
}

export interface TransportOut extends TransportIn {
    // What the browser estimates it can send.
    availableKbps : number | null;
}

// What a host sends (sending.ts measures it): every picture and every sound, and the way out. `audio` is the microphone,
// or the one sound out, as a view from before `sounds` reads it.
export interface SendingStats {
    at : number;
    video : VideoOut[];
    audio : AudioOut | null;
    sounds : AudioOut[];
    transport : TransportOut | null;
}

export type PlaybackEventKind = 'joining' | 'joined' | 'first-frame' | 'stalled' | 'resumed' | 'reconnecting' | 'reconnected'
    | 'rejoined' | 'offline' | 'online' | 'quality' | 'error' | 'left' | 'published' | 'unpublished'
    // The picture too much for the connection (its share lost, or `paused` by the media server), then turned off here
    // and tried again (EasyStreamState's tooSlow).
    | 'too-slow' | 'picture-off' | 'picture-retry'
    // A viewer's hold on arrivals moved to the ms in its detail, by how its connection carries the stream (hold.ts).
    | 'hold'
    // A viewer in chunks moved to another origin, the host in its detail: the overflow's, or back to the nodes.
    | 'moved';

export interface PlaybackEvent {
    at : number;
    kind : PlaybackEventKind;
    detail? : string;
}

export interface PlaybackSession {
    // From the first join to the first frame; null until one came.
    startupMs : number | null;
    watchedMs : number;
    stalls : number;
    stalledMs : number;
    reconnects : number;
    rejoins : number;
    errors : number;
}

// A viewer watching in chunks (low-latency HLS over HTTPS): the host they come from (a node, or the overflow), how far
// behind the newest point cut it plays, and how much is buffered ahead of the playhead, ms.
export interface ChunksIn {
    origin : string;
    behindMs : number | null;
    aheadMs : number;
}

// `video` is the picture with the most pixels and `audio` one sound, as a view from before `videos` and `sounds` reads
// them. Those two hold every picture that plays and every sound, a shared screen's before the camera's and after the
// microphone's, as a host's SendingStats have them.
export interface PlaybackStats {
    at : number;
    server : MediaServer | null;
    video : VideoIn | null;
    audio : AudioIn | null;
    videos : PictureIn[];
    sounds : SoundIn[];
    transport : TransportIn | null;
    // While watching in chunks, null over WebRTC. Then the picture's and the sound's loss, jitter, freezes and repairs
    // are 0, as HTTPS has none to count, and their bufferMs is what is buffered ahead.
    chunks? : ChunksIn | null;
    session : PlaybackSession;
    events : PlaybackEvent[];
}
