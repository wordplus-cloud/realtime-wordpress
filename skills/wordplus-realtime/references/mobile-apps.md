# Mobile apps

The iOS or Android app of your site joins the same rooms as its pages: a customer in the app and an agent in a browser see each other, and one line of PHP reaches both. Your rules and your users stay as they are. The app signs in to WordPress, and your site says who may join what, as it does for a page.

The app holds its own connection to WordPlus Cloud. It starts at `ws.wordplus.cloud` and moves within seconds to one realtime server, straight, as a page does. Your site only says who may join, and gives the keys.

This page is about rooms, presence and events:

| Your app | Connects with | |
|---|---|---|
| **React Native**, with Expo or without | [`@wordplus/realtime/native`](https://www.npmjs.com/package/@wordplus/realtime) | [below](#3-connect-in-react-native). Its calls and live streams are not published yet |
| **iOS**, in Swift | `WordPlusRealtime` | [below](#in-swift) |
| **Android**, in Kotlin | `cloud.wordplus:realtime` | [below](#in-kotlin) |
| **Capacitor and Ionic** | not with a site key | The app is a web page on an address of its own, `capacitor://localhost` or `https://localhost`, and a site key takes only the pages of its site: `wrong_origin` |

## Which subscription

**The rooms, presence and events of your site's app are on the subscription of your site,** under the same [fair use](limits.md#fair-use): an app for the users of this WordPress site, whose rules this site answers. An app with a server of its own takes [WordPlus Cloud for Apps](https://www.wordplus.cloud/pricing#apps), and has [guides of its own](https://docs.wordplus.cloud/mobile/getting-started/).

**Connect it with the SDK, not with the Pusher-compatible API.** The keys under **Sites → Realtime API keys** in your account are for plugins and code that run on the site. With the SDK the app connects straight to a realtime server, your rules decide who joins each room, and what it carries is [sealed](encryption.md).

## 1. Tell the app where to connect

The app needs two things, and neither is secret, as every page of the site carries them:

- **The site key,** `site_key()`.
- **The address of the routes** your rules answer at, `wordplus/v1/realtime`.

Give them by a route of your plugin, so the app follows when either changes:

```php
// GET /wp-json/my-shop/v1/app: where the app connects.
add_action( 'rest_api_init', function () {
	register_rest_route( 'my-shop/v1', '/app', array(
		'methods'             => 'GET',
		'permission_callback' => '__return_true',
		'callback'            => function () {
			return array(
				'app'      => wordplus_realtime()->site_key(),              // '' on a site without its credentials
				'endpoint' => rest_url( 'wordplus/v1/realtime' ),
			);
		},
	) );
} );
```

The site secret stays on the site. Never put it in an app.

## 2. Sign the app in

Your rules get the user WordPress knows, `get_current_user_id()`. A page is known by its cookie. An app has none, so it sends an `Authorization` header with every request, and anything that signs a REST request in to WordPress will do.

WordPress has a way built in: an [application password](https://developer.wordpress.org/rest-api/using-the-rest-api/authentication/#basic-authentication-with-application-passwords), made for one app, listed in the profile of the user and revoked there. This route makes one for a phone, from the sign-in form of your app:

1. **The name and password** are checked as the login page checks them.
2. **A site that has application passwords off,** for everyone or for this user, says so. They need HTTPS, and a security plugin may turn them off.
3. **The phone gets a password of its own,** and never keeps the one the user typed.

```php
// POST /wp-json/my-shop/v1/app/sign-in { login, password, device }
add_action( 'rest_api_init', function () {
	register_rest_route( 'my-shop/v1', '/app/sign-in', array(
		'methods'             => 'POST',
		'permission_callback' => '__return_true',
		'callback'            => function ( $request ) {
			// 1. The name and password, as on the login page.
			$user = wp_authenticate( (string) $request['login'], (string) $request['password'] );
			if ( is_wp_error( $user ) ) {
				return new WP_Error( 'sign_in_failed', 'The name or the password is wrong.', array( 'status' => 401 ) );
			}

			// 2. Application passwords are off.
			if ( ! wp_is_application_passwords_available_for_user( $user ) ) {
				return new WP_Error( 'no_app_passwords', 'This site does not sign apps in.', array( 'status' => 403 ) );
			}

			// 3. A password for this phone.
			$made = WP_Application_Passwords::create_new_application_password( $user->ID, array(
				'name' => 'My Shop on ' . sanitize_text_field( (string) $request['device'] ),
			) );
			if ( is_wp_error( $made ) ) {
				return $made;
			}

			return array(
				'id'       => $user->ID,
				'login'    => $user->user_login,
				'password' => $made[0],
				'uuid'     => $made[1]['uuid'],   // what revokes it
			);
		},
	) );
} );
```

Before it goes on a live site:

- **Limit the tries.** WordPress itself does not, on the login page or here. `wp_authenticate()` runs the checks of a plugin that limits logins.
- **Two-step login:** the route checks the name and the password alone, and a plugin that asks for a second step on the login page may never ask it here. Send those users to the approval page below.
- **What the password opens:** everything the REST API lets this user do, for an administrator the whole site. If the app is for customers, refuse the other roles before step 3.

Two other ways in:

- **The approval page of WordPress,** with no route to write: open `/wp-admin/authorize-application.php?app_name=My%20Shop&success_url=…` in the browser of the phone. The user logs in as they always do, two-step login included, approves, and WordPress opens your `success_url` with `user_login` and `password` added. Use an `https` address your app owns (a universal link or an app link), as any app may claim a scheme such as `myshop://`. It is a page of wp-admin, and WooCommerce keeps customers out of wp-admin, so a shop takes the route above.
- **A plugin that signs REST requests in with tokens,** JWT or OAuth. Nothing changes below but the header.

## 3. Connect, in React Native

```bash
npm install @wordplus/realtime react-native-get-random-values     # with Expo: npx expo install, for the second
```

```ts
// index.ts, the first line of your app: crypto.getRandomValues, which sealing needs
import 'react-native-get-random-values';
```

```ts
// realtime.ts
import { connect, type Realtime } from '@wordplus/realtime/native';

const SITE = 'https://shop.example.com/wp-json';

export interface Session { id: number; login: string; password: string; uuid: string }

/** The sign-in form: keep what it answers in the secure storage of the phone. */
export async function signIn( login: string, password: string ): Promise<Session> {
    const answer = await fetch( SITE + '/my-shop/v1/app/sign-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify( { login, password, device: 'iPhone' } ),
    } );
    if ( ! answer.ok ) throw new Error( ( await answer.json() ).code );   // sign_in_failed …
    return answer.json();
}

/** How WordPress knows the user of the app, on every request. */
export const headersOf = ( session: Session ) => ( {
    Authorization: 'Basic ' + btoa( session.login + ':' + session.password ),
} );

/** One connection an app, kept while the user is signed in. */
export async function connectAs( session: Session ): Promise<Realtime> {
    const { app, endpoint } = await fetch( SITE + '/my-shop/v1/app' ).then( ( r ) => r.json() );

    return connect( { app, endpoint, headers: headersOf( session ) } );
}
```

`connect()` asks your site for the keys and the identity of the user, then connects. From there the app is like any page. The status of an order, with the rule of `order:{id}` from [getting started](getting-started.md#3-a-first-room):

```tsx
import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import type { Realtime } from '@wordplus/realtime/native';

export function OrderStatus( { rt, id }: { rt: Realtime; id: number } ) {
    const [ status, setStatus ] = useState( 'placed' );
    const [ live, setLive ] = useState( false );

    useEffect( () => {
        const order = rt.join( `order:${ id }` );
        order.on( 'joined', () => setLive( true ) );
        order.on( 'updated', ( data: { status: string } ) => setStatus( data.status ) );
        order.on( 'error', ( e: { code: string } ) => console.warn( e.code ) );   // forbidden, no_rule …
        return () => rt.leave( `order:${ id }` );
    }, [ rt, id ] );

    return <Text>{ status }{ live ? ' · live' : '' }</Text>;
}
```

`rt` has what a page has: [rooms and their history](rooms.md#joining-in-the-browser), [presence and who is online](presence.md), [events from the app](events.md#sending) and [the site users](encryption.md#the-site-users). The ready-made screens are web elements, so a native app draws its own.

## 4. Send

Your plugin sends as it does for the pages, and every page and app in the room gets it:

```php
wordplus_realtime()->to( 'order:42' )->emit( 'updated', array( 'status' => 'shipped' ) );
wordplus_realtime()->to_user( 42 )->emit( 'notice', array( 'text' => 'Your order shipped' ) );   // rt.on( 'notice', … )
```

When the app itself asks for the change, it names its connection, and `except( wordplus_realtime()->tab() )` then leaves it out ([not back to the tab that made the change](sending.md#not-back-to-the-tab-that-made-the-change)):

```ts
await fetch( SITE + '/my-shop/v1/orders/42/pay', {
    method: 'POST',
    headers: { ...headersOf( session ), 'X-Realtime-Tab': rt.tab },
} );
```

## In Swift

The package is [realtime-swift](https://github.com/wordplus-cloud/realtime-swift), and the same two routes serve it:

```swift
import WordPlusRealtime

let basic = "Basic " + Data("\(login):\(password)".utf8).base64EncodedString()

let rt = Realtime(RealtimeOptions(
    app: siteKey,                                                             // from /my-shop/v1/app
    endpoint: URL(string: "https://shop.example.com/wp-json/wordplus/v1/realtime")!,
    headers: { ["Authorization": basic] }                                     // asked for before each request
))
rt.connect()

let order = rt.join("order:42")
order.on("updated") { data, _ in status = data["status"]?.string ?? status }
order.on("error") { error, _ in print(error["code"]?.string ?? "") }
```

The iOS guide has [rooms](https://docs.wordplus.cloud/ios/rooms/), [presence](https://docs.wordplus.cloud/ios/presence/) and [events](https://docs.wordplus.cloud/ios/events/) in full. Where it shows the routes of your server, yours are the WordPress ones above.

## In Kotlin

```kotlin
// app/build.gradle.kts
implementation("cloud.wordplus:realtime:1.0.0")
implementation("com.squareup.okhttp3:okhttp:4.12.0")   // RealtimeOptions( … ) needs it beside version 1.0.0
```

```kotlin
import android.util.Base64
import android.util.Log
import androidx.core.content.ContextCompat
import cloud.wordplus.realtime.Realtime
import cloud.wordplus.realtime.RealtimeOptions
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

val basic = "Basic " + Base64.encodeToString("$login:$password".toByteArray(), Base64.NO_WRAP)

val rt = Realtime(RealtimeOptions(
    app = siteKey,                                                            // from /my-shop/v1/app
    endpoint = "https://shop.example.com/wp-json/wordplus/v1/realtime",
    headers = { mapOf("Authorization" to basic) },                            // asked for before each request
    callbackExecutor = ContextCompat.getMainExecutor(context),                // handlers on the main thread
))
rt.connect()

val order = rt.join("order:42")
order.on("updated") { data, _ -> status = data.jsonObject["status"]?.jsonPrimitive?.content ?: status }
order.on("error") { error, _ -> Log.w("shop", error.toString()) }
```

The Android guide has [rooms](https://docs.wordplus.cloud/android/rooms/), [presence](https://docs.wordplus.cloud/android/presence/) and [events](https://docs.wordplus.cloud/android/events/) in full. Where it shows the routes of your server, yours are the WordPress ones above.

## While the app runs

- **In the background** the phone pauses the app and its connection. It reconnects by itself when the app is back, joins its rooms again, and gets what it missed from a room that keeps [history](rooms.md#history-and-nothing-lost-on-a-reconnect), for 5 minutes at most. After longer, read what changed from your site.
- **Notifications while the app is closed** are push notifications of your own, not rooms.
- **A token that runs out** (JWT, OAuth): the app asks your site again through the day, for rooms and keys. In React Native, make the `headers` object once, give that one to `connect()`, and change its `Authorization` when the token changes: the next request reads it. In Swift and Kotlin `headers` is a function, so answer the new one.
- **Signing out:** `rt.close()`, then the app revokes its password with a last request, `DELETE /wp-json/wp/v2/users/me/application-passwords/{uuid}`.
- **Signing a user out from the site:** revoke the password with `WP_Application_Passwords::delete_application_password( $user_id, $uuid )`, then `wordplus_realtime()->for_user( $user_id )->disconnect()` takes them out of every room at once ([a user](sending.md#a-user)).

## When it does not connect

| What you see | Why |
|---|---|
| `rt.on( 'error' )` with `not_licensed` | The site key is not one WordPlus Cloud knows. It is `site_key()`, not the key under Realtime API keys |
| `wrong_origin` | The code runs in a web page that is not on the site: a Capacitor app, or a web view with files of its own |
| `keys_failed` with `status` 401, or `auth_failed` on a room | WordPress refuses the sign-in: the application password is wrong or was revoked. Ask the user to sign in again |
| `forbidden` for a user your rule lets in | WordPress does not know the user. Ask `GET /wp-json/wp/v2/users/me` with the same header: a 401 there says the web server drops the `Authorization` header before WordPress sees it |
| `over_capacity` | A staging copy of a site has its [25 people online](limits.md#staging-copies) |

The other codes are in [errors](errors.md).
