# Changelog

## 1.1.0 - 2026-12-27

Every name that worked in 1.0.2 still works. Beside another plugin's older copy, this one answers for the whole site.

### Security

- **A webhook delivery is taken once.** A copy of a signed delivery is refused with `401` (`replayed_signature`) for as
  long as its signature holds, so a request caught on the way can't be sent again.
- A room, user or call name with a newline at its end is refused, as the other packages refuse it.

### New

- **Events come with WordPress's cron.** What happens in your rooms, calls and live streams is pulled each minute while a
  plugin handles it with `on()`, in place of a request to your site for each event. A handler hears an event a minute or
  so after it happened. There is nothing to set.
- **Fewer requests.** `batch()` sends its events in as few requests as WordPlus Cloud takes, each event still given its own
  ids. `histories()` reads the history of many rooms in one request.
- **`for_user( $id )->refresh()`** tells WordPlus Cloud at once that a user renamed, changed their picture or hid their
  status, so their open pages follow without waiting for their next token.
- **Occupancy.** A room's `occupancy` says when you hear `room.occupied` and `room.vacated`: at once as before, never, or
  after the room stayed empty for up to 60 seconds, so a reload says neither.
- **Spotlight.** The host of a group call puts up to four people on the main tiles for everyone, from the call screen, with
  `group.moderate( 'spotlight', user )` or from PHP with `call( $name )->spotlight()`.
- **Pages on other websites.** The auth, calls and keys routes answer the origins your plugin lists in the filter
  `wordplus_allowed_origins`, and no others.
- **Visitors shared by plugins.** `user()` takes the visitor that every WordPlus plugin on the site shares, where there is
  one, before it asks `wordplus_realtime_visitor_id`.
- **A direct link between two pages** of a room, through relay servers where no direct path works: `link_token()`.
- **A page left open for days** gets a fresh REST nonce by itself, so its user stays online.
- **The mobile app of your site** connects with the site's key: the guide is in `docs/mobile-apps.md`.

### Calls, screens and live streams

- **Look at the `quality` your stream rules answer.** The host now chooses the picture in the studio, up to Ultra HD where a
  rule names no `quality`, and a viewer of a larger picture counts for more, up to five in Ultra HD. Answer `720p`, `1080p`
  or `1440p` to set the most a host may choose. The table is in `docs/streams.md`, under Viewers and credits.
- **Calls that hold on a weak or changing connection.** Where the upload is short, a call sends a smaller picture and a
  lighter microphone, so the words get through first, and both come back by themselves.
- **A group call starts with the camera and the microphone off,** and the call screen offers to turn them on, so nothing
  starts before the person chooses. A call between two people that becomes a group call keeps both as they were.
- **The screens of `@wordplus/realtime-ui` 1.3.0,** with a leaner dock, layouts, picture in picture and
  Device Settings in calls, and a new player and studio for live streams.
- **Live stream styling was renamed.** The classes and properties of the live stream elements start with
  `wplus-live-stream-` where they started with `estream-`. If your theme styles them, rename the prefix and start those
  selectors with `:root:root`.

### Fixed

- A room's `history` takes any number, rounded down. `20.0`, which a setting may hand over, kept no history.
- A call that reconnected towards Firefox lost its sound and picture.
