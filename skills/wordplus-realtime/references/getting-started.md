# Getting started

The WordPlus realtime SDK gives any WordPress plugin, theme or custom code realtime features on a site with a WordPlus Cloud subscription:

- **Rooms:** events from your server to browsers and between browsers, with presence, live counts and 5 minutes of history for pages that reconnect. Who is online across the site. And sending to a user. See [rooms](rooms.md), [presence](presence.md), [sending from your server](sending.md) and [events from the page](events.md).
- **Calls between two people:** they ring in the browser and always connect, on three paths tried in turn: directly between the two browsers, through our relays (TURN) on the ports of the web, 443 and 80, and through our media servers when even the relays cannot reach. None of them takes credits. See [calls](calls.md).
- **Group calls:** a room on the WordPlus Cloud media servers, with a host who may mute and remove people. See [group calls](group-calls.md).
- **Live streams:** one person live to everyone watching, from the browser or OBS, with a chat, reactions and guests on stage. See [live streams](streams.md).
- **The Better Messages screens, ready-made:** the call screen, a call in the page or in its chat, who is in a room, the chat and the live stream player, with no JavaScript to write. See [the call screen](call-screen.md).
- **Encryption and the WordPress users:** what you send is sealed with keys only the site and its users hold, and the site users are one directory every plugin shares. See [encryption](encryption.md).

Everything rides the one connection a page shares with the WordPlus plugins. That connection goes straight to a realtime server and moves to another one without a drop when a server restarts.

**Try it live** at [wordpress.docs.wordplus.cloud](https://wordpress.docs.wordplus.cloud/): the [example plugin](example.md) as a demo, a shop of your own for a day, with Ben and Cara opening in windows of their own.

**What people build with it,** each with the rules and the pages it needs, the WordPress code among them: [live updates](https://docs.wordplus.cloud/use-cases/live-updates/), [chat](https://docs.wordplus.cloud/use-cases/chat/), [who is online](https://docs.wordplus.cloud/use-cases/online/), [support calls](https://docs.wordplus.cloud/use-cases/support-calls/), [meetings](https://docs.wordplus.cloud/use-cases/meetings/), [classes](https://docs.wordplus.cloud/use-cases/classes/) and [live streaming](https://docs.wordplus.cloud/use-cases/live-streaming/). How a call, a group call and a live stream start, run and end is in [how calls and streams work](https://docs.wordplus.cloud/use-cases/how-it-works/).

## 1. Install

```bash
composer require wordplus/realtime
```

The Composer autoloader includes `realtime.php`. Without Composer, unzip the package into your plugin, for example into its `vendor` folder, and require its `realtime.php` from your plugin main file. The zip of each version is on [GitHub](https://github.com/wordplus-cloud/realtime-wordpress/releases) and [packages.wordplus.cloud](https://packages.wordplus.cloud/composer/wordplus-realtime-1.0.2.zip), version 1.0.2 at this link.

WordPlus mirrors every version on its own Composer repository. To install from there instead of Packagist, run `composer config repositories.wordplus composer https://packages.wordplus.cloud/composer` first.

Every plugin may bundle its own copy. The newest copy on the site answers `wordplus_realtime()`, and the newest connector serves every page, so plugins built on different versions work side by side. Call `wordplus_realtime()` from `plugins_loaded` on.

## 2. The site credentials

The SDK works on a site that has its WordPlus Cloud credentials: a site key and a secret. Every WordPlus plugin on the site shares them in the option `wordplus_cloud_license`.

- **A site running a WordPlus plugin** (Better Messages, for example) has them once its licence is active.
- **Any other site** connects once, from your plugin settings page:

```php
if ( ! wordplus_realtime()->available() ) {
	printf(
		'<a class="button" href="%s">%s</a>',
		esc_url( wordplus_realtime()->connect()->url( admin_url( 'admin.php?page=my-plugin' ) ) ),
		esc_html__( 'Connect to WordPlus Cloud', 'my-plugin' )
	);
}
```

The administrator approves in their WordPlus Cloud account, which uses one of their subscription sites. They come back to your page with `wordplus_realtime=connected`, or `denied` or `failed`.

The secret never leaves the site server, and it signs nothing itself. Tokens, publishes and calls each use their own key derived from it.

**Only the pages of the site connect, and its own mobile app.** A page on another address, a subdomain included, is refused with `wrong_origin`. So neither the site key, which every page carries, nor its secret works on another website. An app in React Native, Swift or Kotlin is no page and has no address, so it connects with the site key and the sign-in of its user ([mobile apps](mobile-apps.md)).

## 3. A first room

A room for each order, named after it: `order:42`. The page of the order follows it as the shop moves it on.

Your plugin decides who may join. A page that joins asks your site first, and a rule answers: a function your plugin declares once for every room whose name fits `order:{id}`. WordPlus Cloud then holds the page to the answer. This rule says:

1. **A visitor who is not signed in** is refused.
2. **The customer of the order** joins.
3. **Anyone else** is refused.

```php
add_action( 'plugins_loaded', function () {
	// The rooms of the orders, such as order:42: $p['id'] is the order id in the name.
	wordplus_realtime()->room( 'order:{id}', function ( $user_id, array $p ) {
		// 1. A visitor who is not signed in.
		if ( $user_id <= 0 ) {
			return false;
		}

		// 2. The customer of the order.
		if ( my_shop_customer_of( (int) $p['id'] ) === $user_id ) {
			return true;
		}

		// 3. Anyone else.
		return false;
	}, array( 'history' => 20 ) );
} );
```

`history` keeps the last 20 events of each order room for 5 minutes, for a page that reconnects ([rooms](rooms.md)).

Send an event from your server:

```php
wordplus_realtime()->to( 'order:42' )->emit( 'updated', array( 'status' => 'paid' ) );
```

Listen in the browser. Your script depends on the SDK handle:

```php
wp_enqueue_script( 'my-shop', plugins_url( 'shop.js', __FILE__ ), array( wordplus_realtime()->script() ), '1.0.0', true );
```

```js
// Null on a site without its credentials: there is nothing to listen to there.
const rt = wordplusRealtimeClient.page();

if ( rt ) {
	rt.join( 'order:42' ).on( 'updated', ( data ) => showStatus( data.status ) );
}
```

- **`script()` always returns a handle.** On a site without credentials it returns an empty one, so your script still loads and `page()` answers `null`.
- **`page()` is the rooms of the page,** made once from `window.wordplusRealtimeConfig`, which `script()` prints. The code of every plugin and the call screen share them, so the page is one tab on the connection.

![Ann marks order 42 of Ben as paid in her browser, and the order page of Ben shows Paid at once](https://docs.wordplus.cloud/img/wordpress/channels-order-live.webp)

## 4. A first call

A call for each customer and their support agent, named after the two: `support:34:42`, the smaller id first, so both pages name the same call whichever of the two calls.

Your plugin decides who may call whom. A page that places or answers a call asks your site first, and a rule answers: a function your plugin declares once for every call whose name fits `support:{a}:{b}`. This rule says yes when:

1. **Both people are the two in the name.**
2. **One of them is a support agent**, a user with the `my_support` capability.

```php
add_action( 'plugins_loaded', function () {
	// Calls named after their two people, such as support:34:42.
	wordplus_realtime()->calls( 'support:{a}:{b}', function ( $user_id, $with, array $p ) {
		// 1. Both people are the two in the name.
		$named = array( (int) $p['a'], (int) $p['b'] );
		if ( ! in_array( $user_id, $named, true ) || ! in_array( $with, $named, true ) ) {
			return false;
		}

		// 2. One of them is a support agent.
		return user_can( $user_id, 'my_support' ) || user_can( $with, 'my_support' );
	} );
} );

add_action( 'wp_enqueue_scripts', function () {
	if ( is_user_logged_in() ) {
		wordplus_realtime()->call_screen();
	}
} );
```

Put a call button on a page:

```html
<call-button to="34" call="support:34:42" type="video" name="Ann">Call Ann</call-button>
```

Every open page of user 34 that loads the call screen rings. When they accept, the call window opens on both sides, and the call connects directly, through our relays or through our media servers, whichever the two networks allow ([how it connects](https://docs.wordplus.cloud/use-cases/how-it-works/#how-it-connects)). [Calls](calls.md) explains the rule, [the call screen](call-screen.md) the elements, and [support calls](https://docs.wordplus.cloud/use-cases/support-calls/) builds the whole thing.

![The browser of Ben calling Ann, and the page of Ann with the ring: Ben is calling you (video), with Decline and Accept](https://docs.wordplus.cloud/img/wordpress/calls-ringing.webp)

## What it needs

- **WordPlus Cloud:** a subscription that includes realtime and calls, and live streaming for [live streams](streams.md). Without them the connection, the call or the stream is refused with `not_included`.
- **PHP** 7.4 or newer.
- **Browsers:** any current browser. Calls need WebRTC, which every current browser has.

## Next

- Look at a complete plugin: [`examples/live-comments`](https://github.com/wordplus-cloud/realtime-wordpress/tree/main/examples/live-comments) (rooms and presence) and [`examples/video-support`](https://github.com/wordplus-cloud/realtime-wordpress/tree/main/examples/video-support) (calls, group calls and the call screen).
- Pick a use case, each with its WordPress rules: [use cases](https://docs.wordplus.cloud/use-cases/overview/).
- Coding with an AI agent? Point it at [`skills/wordplus-realtime`](https://github.com/wordplus-cloud/realtime-wordpress/tree/main/SKILL.md).
