// Live streams: Easy Stream's player, studio, chat and stage, moved here whole, on the stream engine of
// @wordplus/realtime-client/streams, which their host gives them
// (EasyStreamProvider). Their look is Easy Stream's: the `wplus-live-stream-` classes, the --wplus-live-stream-* properties, and the
// appearance settings as props (appearance.ts). Their words are i18n.ts's, in the `wordplus-live-stream` text domain.
export {EasyStreamApp, AllInOne, phoneClasses, sideStyle, tallStyle, type EasyStreamAppProps} from "./app.tsx";
export {useKeyboardFit, useTyping, type KeyboardFit, type Typing} from "./keyboard.ts";
export {EasyStreamParts, PART_NAMES, VIDEO_PARTS, type EasyStreamPartsProps, type Part, type PartName, type PartOptions} from "./parts.tsx";
export {themeClass, themeStyle, contrastText, logoOf, onPhone, onScreen, placesOf, wideUpright, type Places, LOGO_INSET_MAX, LOGO_OFFSET_MAX, LOGO_REFERENCE, LOGO_WIDTH, safeImage, shapeOf, type Appearance, type Shape} from "./appearance.ts";
export {scheduleOf, SESSION_EARLY_MS, SESSION_KEPT_MS, THANKS_MS, type Schedule, type StreamSession} from "./sessions.ts";
export {EasyStreamProvider, chatReached, useClient, useStream} from "./context.tsx";
export {Stage, mainTrack, qualityChoices, shownQuality, type LogoPlace, type LogoSize, type TileInfo} from "./stage.tsx";
export {reactionIcon, offeredReactions, rises, REACTIONS_MAX} from "./reactions.ts";
export {EmojiGlyph} from "../helpers/emoji-glyph.tsx";
export {StatsPanel} from "./stats.tsx";
export {ShortcutList} from "./shortcuts.tsx";
export {Chat, People, BetterMessagesRoom, EmojiPicker, useSharedPicker, FullScreenRoom, RoomHomeContext, ROOM_ATTRIBUTE, type RoomHome} from "./chat.tsx";
export {detailsHidden, Info, inPlayer, ShareButton, showsPicture, type InfoShows} from "./info.tsx";
export {ViewerControls, InviteDialog, onStageControls} from "./controls.tsx";
export {Studio, StudioBody, StudioBar, StudioStatus, EncoderLost, Guests, useStudio, MicLevel, Summary, deviceName, deviceOf, preparingText, sendingHealth, sentText, sendsHere, type StudioControls} from "./studio.tsx";
export {StudioPage, type StudioPageOptions} from "./studio-page.tsx";
export {TestBadge, TestControls, TestPanel, TestStatus, TestSummary, openWatch, testEnded, testRunning, testsRun, useTest} from "./test-stream.tsx";
export {RoomButton, RoomBanner, RoomStage, type RoomControls} from "./better-messages.tsx";
export {configureStreamEffects, useStudioEffects, BackgroundChoice, NoiseChoice, BackgroundRow, NoiseRow, EffectRows, effectsShown, Glyph, type EffectGlyph, type StreamEffects, type StudioEffects} from "./effects.tsx";
export {usePlayer, PlayerProvider, WithAppearance, useNow, useShortcuts, pageUrl, PHONE, WINDOW_ATTRIBUTE, type StreamTexts} from "./player.tsx";
export {ConfirmProvider, useConfirm, DialogBox} from "./dialog.tsx";
export {VideoTrack, AudioTracks, startSound} from "./media.tsx";
export {returnSound, soundControls, spareSounds, takeSound} from "./sound.ts";
export {Screen, screenFor} from "./screens.tsx";
export {Icon} from "./icons.tsx";
export {HostNote} from "./host-note.tsx";
export {MenuButton, MenuChoice, MenuHeading, MenuItem, MenuToggle, useBeside} from "./menu.tsx";
export {EmojiField} from "./emoji-field.tsx";
export {CopyField, obsSettings, RtmpFields, RtmpPrice, rtmpSettings, SettingsList, WayChoice, type Settings} from "./encoder-steps.tsx";
export {DelayChoice} from "./studio.tsx";
export {CostCard, CostChip, choiceCost, many, takenBy} from "./cost.tsx";
export {count, dateTime, clock, money, until, pageLocale, relative, timeOfDay, whole} from "./format.ts";
export {googleCalendarUrl, icsFile, downloadIcs} from "./calendar.ts";
export {readPref, writePref, dropPref, isBoolean, isNumber, oneOf} from "./prefs.ts";
export {chooseEncoderApp, rtmpApp, useEncoderWay, useRtmpApp, waitingFor, type EncoderApp} from "./encoder-app.ts";
export {sharedTooltips, sharedEmoji, sharedMenus, sharedPickers, SHARED_PICKERS_TAG} from "../../inc/shared-page.ts";
export {useTooltips} from "./tooltip.ts";
export {errorText, reactionName} from "./words.ts";
export {RECORDING_CREDITS, RecMark, RecordButton, RecordingChip, RecordSetting, ReplayButton, startMessage, useAutoRecord, useRecordingActions, type StreamRecording, type StreamReplay} from "./recording.tsx";
export {LocalRecordButton, LocalRecordingChip, LocalRecordingNote, RecordControl, ScreenshotButton} from "./capture.tsx";
// The beat a hidden page keeps (a worker's), which the recording on the host's computer draws by, as the effects do.
export {tick, type Ticker} from "../../inc/ticker.ts";
export {
    canRecord, canScreenshot, Compositor, encoderMost, fileName, fitted, frameFor, initialsOf, LocalRecorder, mediaOf, pictureOf, piecesOf, recorderOf,
    recordingType, screenshot, SoundMix, soundsOf, type Box, type CaptureEnvironment, type Frame, type LocalRecordingState, type Piece, type RecordingType
} from "./local-capture.ts";
