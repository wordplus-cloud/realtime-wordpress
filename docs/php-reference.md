# PHP reference

Everything is on `wordplus_realtime()`, the newest copy of the package on the site. Call it from `plugins_loaded` on.

## Rooms

| Method | Returns | |
|---|---|---|
| `room( $pattern, $rule = null, $options = array() )` | `$this` | owns the rooms whose names match `$pattern` (`order:{id}`). `$rule( $user_id, $params, $room )` answers `false`, `true`, or `array( 'info' => …, 'emit' => …, 'readOnly' => … )`. `$options`: `presence`, `count`, `history`, `emit`, `webhook`, `occupancy` (`room.occupied` and `room.vacated`: `false` never, a number of seconds, at most 60, the vacated waits for the room to fill again, when neither is said), `public`, `seal` ([rooms](rooms.md), [presence](presence.md)) |
| `on( $type, $handler )` | `$this` | what WordPress's cron pulls from the realtime server: a page event by its name, `room.occupied`, `room.vacated`, `member.joined`, `member.left`, `call.ended`, `group.joined`, `group.left`, `stream.live`, `stream.ended`, or `*` ([sending](sending.md#events-from-wordplus-cloud)) |
| `pull()` | | what WordPress's cron runs: the site's events since the last run, handed to the handlers; each minute while there is one, each hour otherwise |
| `to( $rooms )->except( $tab )->emit( $event, $data = null, $options = array() )` | ids by room, or `WP_Error` | an event to up to 1,000 rooms, kept where they keep history. `$options['seal']` false sends it plain ([sending](sending.md)) |
| `to_user( $users )->emit( $event, $data = null )` | ids, or `WP_Error` | an event to every connection of the users, sealed with the key of each |
| `batch( $events )` | the ids of each, or `WP_Error` | several emits, each `rooms`, `users`, `event`, `data`, `except`, `seal` |
| `in( $room )` | `WordPlus_Realtime_Room` | `count()`, `members()`, `history( $ask )`, `forget( $id = null )`, `kick( $user )` |
| `histories( $asks )` | `array` | many rooms' history in one request, `room => array( 'after' => …, 'limit' => … )`, each as `in( $room )->history()` gives it, by room (a realtime server without the batch is asked room by room) |
| `online()` | `WordPlus_Realtime_Online` | `has( $user )`, `count()`, `list( $cursor, $limit )`, `states( $users )` |
| `list_rooms( $page = array() )` | array, or `WP_Error` | the rooms someone is in now: `count`, `rooms` (`name`, `count`, `connections`), `next`. `$page`: `prefix`, `cursor`, `limit` ([sending](sending.md#the-rooms-in-use)) |
| `for_user( $id )` | `WordPlus_Realtime_User` | `get()`, `disconnect()`, `ask( $event, $data, $options )`, `refresh()`: their state, out of everything at once, their pages asked, and their entry and hidden state told now ([sending](sending.md#a-user)) |
| `usage()` | array, or `WP_Error` | `connections` (`now`, `limit`) and the `credits` of the account |
| `webhooks()` | `WordPlus_Realtime_Webhooks` | `deliveries()`, `resend( $id )`, `test()` |
| `list_calls()`, `call( $name )` | array, `WordPlus_Realtime_Call` | the group calls going on, and `get()`, `mute( $user, $track )`, `permit( $user, [ 'publish' => true ] )`, `spotlight( $user, $on )`, `remove( $user )`, `end()` |
| `list_streams()`, `stream( $name )` | array, `WordPlus_Realtime_Stream` | the streams live now, and `get()`, `people()`, `chat( $limit )`, `say( $text, $name, $avatar )`, `delete_message( $id )`, `clear_chat()`, `pin( $id )`, `slow( $seconds )`, `timeout( $user, $seconds )`, `untimeout( $user )`, `kick( $user )`, `ban( $user )`, `unban( $user )`, `bans()`, `reactions( $on )`, `end()` ([live streams](streams.md#from-the-server)) |
| `tab()` | string | the tab that asked, from the page `X-Realtime-Tab` header, for `except()` |
| `authorize( $rooms, $user_id )` | array | what the auth route answers: `token`, `exp`, `keys`, `denied` |
| `public_grants()` | array | the grant of the public rooms with no rule, which every page carries |
| `may_join( $room, $user_id )` | bool | whether the room rule lets the user in, as the auth route asks it |
| `room_options( $room )` | array or `null` | the options of a room, with their defaults and the cloud limits |
| `webhook( $raw, $headers, $path )` | `true` or `WP_Error` | a webhook as it came, checked and handed to the handlers: what the webhook route does |
| `script()` | handle | the page script with its settings in `window.wordplusRealtimeConfig`. An empty handle on a site without credentials |

## Calls

| Method | Returns | |
|---|---|---|
| `calls( $pattern, $rule, $options = array() )` | `$this` | owns the calls between two people whose names match `$pattern`. `$rule( $user_id, $with, $params, $call, $side )` answers `false`, `true`, or `array( 'info' => … )` ([calls](calls.md)). `$side['role']` is `caller` or `callee`: which side asks. `$options['people']`: a callable `( $user_id, $call )` answering the user ids the call screen offers to add ([the call screen](call-screen.md#whom-it-offers-to-add)) |
| `group_calls( $pattern, $rule, $options = array() )` | `$this` | owns the group calls whose names match `$pattern`. `$rule( $user_id, $params, $name )` answers `false`, `true`, or `array( 'info' => …, 'publish' => …, 'subscribe' => …, 'admin' => …, 'hidden' => … )`, `admin` making them its host ([the host](group-calls.md#the-host)). `$options['encrypt']`: true to encrypt their media end to end ([group calls](group-calls.md)) |
| `streams( $pattern, $rule, $settings = array() )` | `$this` | owns the live streams whose names match `$pattern`. `$rule( $user_id, $params, $name )` answers `false`, a role (`host`, `viewer`), or `array( 'role' => …, 'info' => …, 'chat' => …, 'mod' => …, 'src' => …, 'quality' => … )`. `$user_id` 0, a visitor, is a viewer at most. `$settings`: `stage`, `reactions`, `people`, `chat` (`offline`, `links`, `fresh`), each a value or a callable of the parts of the name ([live streams](streams.md)) |
| `calls_script()` | handle | the calls script, `window.wordplusRealtimeCalls`, after the page script. The empty handle without credentials |
| `call_screen( $args = array() )` | bool | loads [the call screen](call-screen.md) and the other ready-made parts on the page. `$args['ring']` false: nothing rings on it |
| `ui()` | bool | the ready-made parts on a page where nothing rings |
| `stream_screen()` | bool | loads the live stream elements, `<live-stream>` and `<stream-studio>`, on the page. Calls ring as they did ([live streams](streams.md#drawn-ready)) |
| `stream_element( $name, $attributes = array() )` | string | a `<live-stream>` for the stream `$name`, escaped, after the site prefix, or `<stream-studio>` for `'view' => 'studio'`. `$attributes`: `view`, `title`, `cover`, `url`, `login-url`, `studio-url`, `chat`, `height`, `sticky` |
| `screen()` | array | the screen settings: `lang`, `strings`, `add`, and `prefix` when the site sets one |
| `element_prefix()` | string | the site prefix for the element names, from `wordplus_realtime_element_prefix`. Empty for their own |
| `element_name( $tag )` | string | an element name on this site: `chat-room`, or `shop-chat-room` |
| `call_user()` | int | who takes part in calls on this page: `user()` |
| `authorize_call( $request, $user_id )` | array | what the calls route answers: `token`, `exp`, `key`, `pair` and `member` for a call (and `ring` for a ring into it), `media_key` for the rooms of a call and an encrypted group call, `token` and `exp` for a stream, `people` for `array( 'people' => $call )`, `may` for `array( 'may' => … )`, `done` for a host act, or `denied` |
| `WordPlus_Realtime::call_key( $id, $caller, $callee )` | string | the key the two pages of a call seal their negotiation with |
| `link_token( $room, $id, $user_id )` | array | `token` and `exp` for one user's side of a link, a direct connection (a data channel) between two pages of `$room`, whose relay servers the page asks the rooms' socket for with `link_ice`; or `denied`: `no_user`, `bad_request`, `not_connected`. The server answers only a socket that holds the room as that user |

## Keys and the site users

[Encryption](encryption.md) explains them. On `wordplus_realtime()->keys()`:

| Method | Returns | |
|---|---|---|
| `seal( $value, $label )`, `seal_json( $data, $label )` | string or `null` | a value sealed with the key of a label: only those who may have that key open it |
| `open( $value )` | string or `null` | what a value this site sealed holds. `null` for anything else or anything changed |
| `WordPlus_Realtime_Keys::label_of( $value )` | string or `null` | the label of the key that opens a sealed value |
| `day_label()`, `user_label( $user_id )`, `room_label( $room )` | string | the day key, the key of a user, the newest key of a sealed room |
| `rotate_user( $user_id )`, `rotate_room( $room )` | | the next key, which someone who lost access never gets |
| `kind( $kind, $may_have, $newest = null )` | `$this` | keys of your own, `{kind}:{…}`: `$may_have( $rest, $user_id, $label )` says who may have one. `$newest( $rest, $label )` names the newest of the same thing |
| `may_have( $label, $user_id )` | bool | whether the user may have a key |
| `media( $what )` | string | the key the media of a room is encrypted with: `call|{call}|{call id}|{caller}|{callee}` for the rooms of a call, `room|{name}` for an encrypted group call. The calls route gives it with the token of a group call, and no other route gives it out |
| `proof( $what )` | string | a proof only the site makes, that a user is in a call or was rung into it ([calls](calls.md#how-it-works)) |
| `entry( $label )` | string | a key as the site hands it to a browser |
| `user_entries( $user_id )` | string[] | the keys a user starts with: their own, and the day keys from yesterday to tomorrow |
| `profile( $user_id )` | array or `null` | the user entry in the site directory, sealed (`pd`, `pdh`) |
| `sealing()` | bool | whether the site seals (`wordplus_realtime_seal`) |

And on `wordplus_realtime()`:

| Method | Returns | |
|---|---|---|
| `user()` | int | who the site knows on this request: the signed-in user, a visitor's negative id (the one every WordPlus plugin on the site shares, else `wordplus_realtime_visitor_id`), or 0 |
| `identity( $user_id )` | `array( 'token', 'exp' )` or `null` | who the user is for the realtime server, with their directory entry, signed as the site |

## The site

| Method | Returns | |
|---|---|---|
| `available()` | bool | the site has its credentials |
| `credentials()` | `array( 'key', 'secret' )` or `null` | the site key and the secret to sign with now |
| `site_key()` | string | the site key, or `''` |
| `connect()->url( $return_to )` | URL | The WordPlus Cloud approval, back to `$return_to` with `wordplus_realtime=connected`, `denied` or `failed` |
| `server()`, `api_server()` | URL | where browsers connect, and where the site requests go |
| `config()` | array | what the page gets in `window.wordplusRealtimeConfig` |
| `cors()` | `WordPlus_Realtime_Cors` | how the routes answer pages on other websites ([below](#pages-on-other-websites)) |
| `version()` | string | the version of this copy |

## Routes

| Route | |
|---|---|
| `POST /wp-json/wordplus/v1/realtime/auth` | `{ rooms }` → `{ token, exp, keys?, denied }` |
| `POST /wp-json/wordplus/v1/realtime/calls` | `{ line: true }`, `{ call, id, role, to or from, type }`, `{ room, type }` or `{ stream }` → `{ token, exp, key? }` or `{ denied }`. `{ people }` → `{ people }`, `{ may }` → `{ may }`, and a host act `{ moderate, act, user }` → `{ done }` |
| `POST /wp-json/wordplus/v1/realtime/keys` | `{ labels }` → `{ keys }`, those the user may have. `{ labels: [] }` → the keys they start with and their `identity` |
| `POST /?rest_route=/wordplus/v1/realtime/webhook` | from the realtime server, signed with the site webhook key: `{ events }` → 204 |

Anyone may ask the first three. Your rules decide. A refusal is an answer, not an HTTP error. A page on another website asks them too, from an origin a plugin lists ([below](#pages-on-other-websites)).

## Pages on other websites

A site may show its rooms on websites that are not WordPress, as Live Support shows its chat. The site lists their origins in WordPlus Cloud, and the realtime server then takes a page there by its Origin. The page asks the three routes above from there, and they answer it by CORS:

- **An origin a plugin lists** in the filter `wordplus_allowed_origins` gets its own origin back in `Access-Control-Allow-Origin`, exactly, with `Vary: Origin`, `POST`, the headers `Content-Type` and `X-WordPlus-Visitor`, and a preflight kept 10 minutes. Never `Access-Control-Allow-Credentials`, so no cookie of the site goes with a request from there. The visitor is known by `X-WordPlus-Visitor` alone.
- **Any other origin** gets no `Access-Control-Allow-Origin`, which WordPress itself gives every origin, so its page reads nothing. The action `wordplus_origin_refused` (`$origin, $route`) says so, and the WordPlus SDK counts these by address.
- **The site pages** (the hosts of `home_url()` and `site_url()`, with or without `www.`) and **a request without an Origin** (the realtime server, an app) are answered as WordPress answers them.

An origin is listed as WordPlus Cloud lists it: `https://example.com`, `https://*.example.com` for every subdomain at any depth but never `example.com` itself, or what a website is built on, such as `http://localhost:3000`. A bare name is https. Lower case, and the default port of its scheme left out.

```php
add_filter( 'wordplus_allowed_origins', function ( $origins, $route ) {
	return array_merge( $origins, array( 'https://kettlepro.example', 'https://*.brewschool.example' ) );
}, 10, 2 );
```

List only what WordPlus Cloud took as live for the site, or the page reads the routes and the realtime server still refuses it (`wrong_origin`). In the browser such a page opens its rooms with `embedded: true` ([JavaScript reference](javascript-reference.md#on-another-website)).

## Filters

| Filter | Default | |
|---|---|---|
| `wordplus_realtime_token_ttl` | 21600 | the life of a room token in seconds, at most a day |
| `wordplus_realtime_call_token_ttl` | 21600 | the lifetime of a calls token, at most 6 hours |
| `wordplus_realtime_visitor_id` | 0 | the id of a visitor, a negative number: who joins presence rooms, takes part in calls and gets keys. Asked when no WordPlus plugin on the site knows the visitor already |
| `wordplus_realtime_hidden` | false | `true` keeps a user out of who is online (`$hidden, $user_id`). When it changes, `for_user( $id )->refresh()` |
| `wordplus_realtime_seal` | true | whether what the site sends through WordPlus Cloud goes sealed |
| `wordplus_realtime_user_has_keys` | true | `false` keeps every key from a user you cut off (`$has, $user_id`) |
| `wordplus_realtime_profile` | name, avatar, author page | a user entry in the site directory (`$profile, $user_id`). Text is sealed |
| `wordplus_realtime_screen_strings` | none | the screen words by their English text |
| `wordplus_realtime_element_prefix` | none | a name of the site before every element name: `shop` makes `<shop-call-button>` ([the call screen](call-screen.md#their-names)) |
| `wordplus_realtime_config` | the page settings | what `script()` gives the page (`$config, $user_id`). `'perUser' => true` gives each user a connection of their own, for a browser that may hold several |
| `wordplus_allowed_origins` | none | the origins of the other websites the site pages are on (`$origins, $route`), which the auth, calls and keys routes answer ([pages on other websites](#pages-on-other-websites)). Every WordPlus plugin on the site shares it |
| `wordplus_realtime_server` | `https://ws.wordplus.cloud/` | where browsers connect |
| `wordplus_realtime_api_server` | `https://rest.wordplus.cloud/` | where the site requests and the leave of a closing page go |
| `wordplus_realtime_account` | `https://www.wordplus.cloud/` | where Connect sends the administrator |
| `wordplus_realtime_account_api` | `https://api.wordplus.cloud/` | where the Connect code is exchanged |

## The option

The credentials live in `wordplus_cloud_license`, which every WordPlus plugin on the site shares: on a network, that of the network when the site has none. The package only reads it, but Connect writes it.

The master key every other key is derived from lives in `wordplus_realtime_master_key`, that of the network on a network. It never leaves the site. Deleting it changes every key, and what was sealed before no longer opens.
