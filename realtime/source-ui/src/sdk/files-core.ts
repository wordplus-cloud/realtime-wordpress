import type { ChatFile } from "./use-chat.ts";

// The files' rules with no React in them: a file's kind and badge, a size as people read it, the uploader for an app's
// route, and the addresses a file may be shown at. chat-files.tsx draws the files with them and gives them on (the chat
// entry and the root), and the files entry (src/files.ts) gives them alone, to a page that takes files up and draws
// them in the kit's markup with no framework (Live Support's form on a page).

/** How a file is drawn and coloured: its badge's colour in Better Messages. */
export type FileKind = "image" | "video" | "audio" | "pdf" | "doc" | "code" | "archive" | "file";

const DOCS = new Set( [ "doc", "docx", "odt", "txt", "rtf", "md", "xls", "xlsx", "ppt", "pptx", "csv", "ods", "odp" ] );
const CODE = new Set( [ "json", "js", "ts", "tsx", "jsx", "html", "css", "scss", "py", "rb", "php", "sh", "yaml", "yml", "xml" ] );
const ARCHIVES = new Set( [ "zip", "rar", "7z", "tar", "gz", "bz2" ] );

/** A file's kind, by its media type, else by its extension. */
export function kindOf( type: string | undefined, name: string | undefined ): FileKind {
    const media = ( type ?? "" ).toLowerCase();
    if ( media.startsWith( "image/" ) ) return "image";
    if ( media.startsWith( "video/" ) ) return "video";
    if ( media.startsWith( "audio/" ) ) return "audio";
    if ( media === "application/pdf" ) return "pdf";
    const ext = extensionOf( name );
    if ( ext === "pdf" ) return "pdf";
    if ( DOCS.has( ext ) ) return "doc";
    if ( CODE.has( ext ) ) return "code";
    if ( ARCHIVES.has( ext ) ) return "archive";
    return "file";
}

/** A file's extension, lower case, or "". */
export const extensionOf = ( name: string | undefined ) => ( name?.includes( "." ) ? name.split( "." ).pop() ?? "" : "" ).toLowerCase();

/** The few letters on a file's badge: its extension, or its kind's where that is long or missing. */
export function badgeOf( name: string | undefined, kind: FileKind ): string {
    const ext = extensionOf( name );
    if ( ext && ext.length <= 4 ) return ext.toUpperCase();
    return { image: "IMG", video: "VID", audio: "AUD", pdf: "PDF", doc: "DOC", code: "CODE", archive: "ZIP", file: "FILE" }[ kind ];
}

/** A size as people read it: 820 KB, 4.2 MB. */
export function bytesLabel( n: number | undefined ): string {
    if ( ! n ) return "";
    if ( n < 1024 ) return `${ n } B`;
    if ( n < 1024 * 1024 ) return `${ ( n / 1024 ).toFixed( 0 ) } KB`;
    if ( n < 1024 * 1024 * 1024 ) return `${ ( n / 1024 / 1024 ).toFixed( 1 ) } MB`;
    return `${ ( n / 1024 / 1024 / 1024 ).toFixed( 2 ) } GB`;
}

/**
 * Takes a file up to the app's server: called with the file, a function it tells how far it got (0 to 1), and a
 * signal that cancels it when the user removes the file. Answers the file as the app keeps it, or throws, its
 * message shown on the file where it is a sentence of the app's.
 */
export type ChatUploader = ( file: File, progress: ( done: number ) => void, signal: AbortSignal ) => Promise<ChatFile>;

/** Why a file did not go up, in the app's own words where its server gave some. */
export class UploadError extends Error {}

/**
 * The uploader for the app's route: `POST` with the page's cookies, as a form of the `file` and the chat's `room`,
 * answered with the file as JSON (`ChatFile`), or with an error status and `{ error: "…" }`, whose words the file shows.
 * An app that gives no link of a file until its message is sent answers its `id` (and `name`) alone: the file then
 * opens from the browser's own copy of it (`blob:`, which `shownUrl` takes) until the message brings its link.
 */
export function routeUploader( route: string, room: string ): ChatUploader {
    return ( file, progress, signal ) => new Promise<ChatFile>( ( resolve, reject ) => {
        const xhr = new XMLHttpRequest();
        xhr.open( "POST", route );
        xhr.upload.onprogress = ( e ) => {
            if ( e.lengthComputable && e.total > 0 ) progress( e.loaded / e.total );
        };
        xhr.onload = () => {
            let answer: unknown = null;
            try {
                answer = JSON.parse( xhr.responseText );
            } catch {
                // Not JSON: the status says enough.
            }
            if ( xhr.status >= 200 && xhr.status < 300 ) {
                const kept = answer as Partial<ChatFile> | null;
                // With its link, as always, or held until sent: its id alone, the address the browser's own copy.
                if ( kept && ( typeof kept.url === "string" && kept.url || ! kept.url && "" + ( kept.id ?? "" ) !== "" ) ) {
                    resolve( { id: String( kept.id ?? kept.url ), url: kept.url || URL.createObjectURL( file ), name: kept.name ?? file.name, type: kept.type ?? file.type, size: kept.size ?? file.size,
                               ...( kept.width && kept.height ? { width: kept.width, height: kept.height } : {} ), ...( kept.thumb ? { thumb: kept.thumb } : {} ) } );
                    return;
                }
            }
            const words = ( answer as { error?: unknown } | null )?.error;
            reject( new UploadError( typeof words === "string" && words.length <= 160 ? words : "" ) );
        };
        xhr.onerror = () => reject( new UploadError( "" ) );
        xhr.onabort = () => reject( new DOMException( "Removed", "AbortError" ) );
        signal.addEventListener( "abort", () => xhr.abort(), { once: true } );
        const form = new FormData();
        form.append( "room", room );
        form.append( "file", file, file.name );
        xhr.send( form );
    } );
}

/**
 * The address a file opens at, where it may be shown: the page's own site, a host the app named (`fileHosts`, such as
 * its storage's), or a picture this page made of a file it is sending. Anything else, which a member could put in a
 * message of their own, is not shown: no picture or link of another site's, and never a script's address.
 */
export function shownUrl( url: string | undefined, hosts: string[] = [] ): string | null {
    if ( ! url ) return null;
    if ( url.startsWith( "blob:" ) ) return url;
    const here = typeof location === "undefined" ? null : location;
    if ( ! here ) return url.startsWith( "/" ) && ! url.startsWith( "//" ) ? url : null;
    let address: URL;
    try {
        address = new URL( url, here.href );
    } catch {
        return null;
    }
    if ( address.protocol !== "https:" && address.protocol !== "http:" ) return null;
    if ( address.origin !== here.origin && ! hosts.includes( address.host ) && ! hosts.includes( address.origin ) ) return null;
    // A path of the site's own as it was given, as the server renders it too.
    return url.startsWith( "/" ) && ! url.startsWith( "//" ) ? url : address.href;
}
