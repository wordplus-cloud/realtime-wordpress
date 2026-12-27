// @wordplus/realtime-ui/files: the files' rules alone, with no React: a file's kind and the letters of its badge, a
// size as people read it, the uploader for an app's route, and the addresses a file may be shown at. The very functions
// the chat entry and the root give (sdk/files-core.ts), for a page that takes files up and draws them in the kit's
// markup with no framework at all: Live Support's form on a page, whose script stays a few KB. Its
// markup is StagedFiles' and DropStrip's (sdk/chat-files.tsx), its stylesheet styles/chat/_attachments.scss.

export { kindOf as fileKindOf, badgeOf as fileBadgeOf, bytesLabel, routeUploader, shownUrl, UploadError } from "./sdk/files-core.ts";
export type { FileKind, ChatUploader } from "./sdk/files-core.ts";
export type { ChatFile } from "./sdk/use-chat.ts";
