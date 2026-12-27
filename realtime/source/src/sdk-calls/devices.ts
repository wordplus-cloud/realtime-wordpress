/**
 * What a page sends in a call from the browser's own devices: `setCamera( true )` opens the camera at the size calls send
 * (room-publish.ts), hands its track to the call and stops it when turned off, so a page needs no getUserMedia of its own.
 * A track the page opened itself goes through `setTrack()` and stays the page's.
 */
import { cameraCapture, micCapture, type CallSettings } from '../calls/room-publish.js';
import { RealtimeError } from '../errors.js';
import type { MediaSource } from './media.js';

/** A device of the browser: its id for `{ deviceId }`, and its name, empty until the browser gave this site a device. */
export interface DeviceChoice {
    id: string;
    label: string;
}

/** The devices the browser has. */
export interface DeviceLists {
    cameras: DeviceChoice[];
    microphones: DeviceChoice[];
    speakers: DeviceChoice[];
}

/** Which device to open: the one last chosen, or the browser's own choice, unless named. */
export interface DeviceOptions {
    deviceId?: string;
}

/** The cameras, microphones and speakers this browser has. */
export async function listDevices(): Promise<DeviceLists> {
    const none: DeviceLists = { cameras: [], microphones: [], speakers: [] };
    const devices = (globalThis.navigator as Navigator | undefined)?.mediaDevices;
    if (!devices?.enumerateDevices) return none;
    let all: MediaDeviceInfo[];
    try {
        all = await devices.enumerateDevices();
    } catch {
        return none;
    }
    const pick = (kind: MediaDeviceKind) => all.filter((device) => device.kind === kind && device.deviceId !== '').map((device) => ({ id: device.deviceId, label: device.label }));
    return { cameras: pick('videoinput'), microphones: pick('audioinput'), speakers: pick('audiooutput') };
}

/** What the browser's refusal to open a device means, as a code. */
function refusalOf(error: unknown): RealtimeError {
    const name = (error as { name?: string } | null)?.name ?? '';
    if (['NotAllowedError', 'PermissionDeniedError', 'SecurityError'].includes(name)) return new RealtimeError('device_denied');
    if (['NotFoundError', 'DevicesNotFoundError', 'OverconstrainedError'].includes(name)) return new RealtimeError('device_missing');
    return new RealtimeError('device_busy');
}

type Send = (source: MediaSource, track: MediaStreamTrack | null) => void | Promise<void>;
type Settings = () => CallSettings | null | undefined;

/** The devices a call has open for its page. One at a time for each source, in the order asked, so on then off ends off. */
export class LocalDevices {
    private readonly open = new Map<MediaSource, { track: MediaStreamTrack; device?: string }>();
    private readonly chosen: { camera?: string; microphone?: string } = {};
    private queue: Promise<unknown> = Promise.resolve();
    private over = false;

    constructor(private send: Send, private settings: Settings) {}

    setCamera(on: boolean, options: DeviceOptions = {}): Promise<void> {
        return this.inTurn(() => (on ? this.turnOn('camera', options.deviceId) : this.turnOff('camera')));
    }

    setMicrophone(on: boolean, options: DeviceOptions = {}): Promise<void> {
        return this.inTurn(() => (on ? this.turnOn('microphone', options.deviceId) : this.turnOff('microphone')));
    }

    /** Shares a screen, or stops: whether one is shared now. A person who picks nothing in the browser's dialog is no error. */
    setScreenShare(on: boolean): Promise<boolean> {
        return this.inTurn(async () => {
            if (!on) {
                await this.turnOff('screen_share');
                await this.turnOff('screen_share_audio');
                return false;
            }
            if (this.open.has('screen_share')) return true;
            const devices = (globalThis.navigator as Navigator | undefined)?.mediaDevices;
            if (!devices?.getDisplayMedia) throw new RealtimeError('no_devices');
            let stream: MediaStream;
            try {
                stream = await devices.getDisplayMedia({ video: true, audio: true });
            } catch (error) {
                if ((error as { name?: string } | null)?.name === 'NotAllowedError') return false;
                throw refusalOf(error);
            }
            if (this.over) {
                for (const track of stream.getTracks()) track.stop();
                return false;
            }
            const video = stream.getVideoTracks()[0];
            const audio = stream.getAudioTracks()[0] ?? null;
            // The browser's own Stop Sharing ends it too.
            video.addEventListener('ended', () => void this.setScreenShare(false));
            this.open.set('screen_share', { track: video });
            await this.send('screen_share', video);
            if (audio) {
                this.open.set('screen_share_audio', { track: audio });
                await this.send('screen_share_audio', audio);
            }
            return true;
        });
    }

    /** A track came through `setTrack()`: a device this opened for that source is no longer sent, so it closes. */
    replaced(source: MediaSource, track: MediaStreamTrack | null): void {
        const held = this.open.get(source);
        if (!held || held.track === track) return;
        this.open.delete(source);
        held.track.stop();
    }

    /** Sent on through someone else from here on: a call that became a group call goes on with the same devices. */
    handTo(send: Send, settings: Settings): void {
        this.send = send;
        this.settings = settings;
    }

    /** Closes what is open, the call going on: a listener sends nothing, so their camera's light goes off too. */
    release(): void {
        for (const held of this.open.values()) held.track.stop();
        this.open.clear();
    }

    /** The call is over: what is open closes, and what is still opening closes as it opens. */
    stop(): void {
        this.over = true;
        this.release();
    }

    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const turn = this.queue.then(work, work);
        this.queue = turn.catch(() => {});
        return turn;
    }

    private async turnOn(source: 'camera' | 'microphone', deviceId?: string): Promise<void> {
        if (this.over) return;
        if (deviceId) this.chosen[source] = deviceId;
        const device = this.chosen[source];
        const held = this.open.get(source);
        if (held && held.device === device) return;

        const devices = (globalThis.navigator as Navigator | undefined)?.mediaDevices;
        if (!devices?.getUserMedia) throw new RealtimeError('no_devices');
        let stream: MediaStream;
        try {
            stream = await devices.getUserMedia(source === 'camera' ? { video: this.cameraAsked(device) } : { audio: this.microphoneAsked(device) });
        } catch (error) {
            throw refusalOf(error);
        }
        const track = stream.getTracks()[0];
        if (this.over) {
            track.stop();
            return;
        }
        // The new device goes out first, so the others see no gap; then the one before it closes.
        const before = this.open.get(source);
        this.open.set(source, { track, device });
        await this.send(source, track);
        before?.track.stop();
    }

    private async turnOff(source: MediaSource): Promise<void> {
        const held = this.open.get(source);
        this.open.delete(source);
        held?.track.stop();
        await this.send(source, null);
    }

    /** The camera at the size calls send, facing the user unless a device is named: asked for no size, Chrome opens 640x480. */
    private cameraAsked(device?: string): MediaTrackConstraints {
        const { width, height, frameRate } = cameraCapture(this.settings());
        return { width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: frameRate }, ...(device ? { deviceId: { exact: device } } : { facingMode: 'user' }) };
    }

    private microphoneAsked(device?: string): MediaTrackConstraints {
        return { ...micCapture(this.settings()), ...(device ? { deviceId: { exact: device } } : {}) };
    }
}
