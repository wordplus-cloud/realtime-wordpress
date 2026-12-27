<?php
defined( 'ABSPATH' ) || exit;

if ( ! class_exists( 'WordPlus_Realtime_Cors' ) ) {
	/**
	 * The site's routes a page on another website asks: a chat on websites outside WordPress, whose origins
	 * the site lists in WordPlus Cloud, which the realtime server then takes by their Origin. Its browser asks POST wordplus/v1/realtime/auth, /calls and /keys
	 * from there, which answer the origins every WordPlus plugin lists in one filter, `wordplus_allowed_origins` (FILTER),
	 * which the WordPlus SDK reads too, for its own routes (POST wordplus/v1/visitors).
	 *
	 * - **A listed origin** gets its own origin answered back, exactly, with `Vary: Origin`, POST and the headers its
	 *   requests carry (`Content-Type`, X-WordPlus-Visitor), and never `Access-Control-Allow-Credentials`, which WordPress
	 *   gives every origin: no cookie of the site goes with a request from there, and the visitor is known by
	 *   X-WordPlus-Visitor alone.
	 * - **Any other origin** gets no Access-Control-Allow-Origin, so its page reads nothing, and the refusal is announced
	 *   (REFUSED_ACTION), which the WordPlus SDK counts by address for a plugin to say where its chat was tried.
	 * - **The site's own pages** (the hosts of home_url() and site_url(), with or without `www.`) and **a request without an
	 *   Origin** (the realtime server, an app, a script on a server) are left as WordPress answers them.
	 *
	 * Origins are listed as WordPlus Cloud lists them and the realtime server reads them (better-messages-server's
	 * inc/channels/rules.ts, siteOriginsOf and originMatches): `scheme://host[:port]`, http or https, lower case, matched
	 * exactly, its scheme's own port left out; or `scheme://*.host[:port]` for every subdomain of host at any depth on
	 * that scheme and port, never host itself, and never before a name of one label. A bare name is taken as https.
	 */
	final class WordPlus_Realtime_Cors {
		/** The filter every WordPlus plugin fills with the origins of the other websites its pages are on. */
		const FILTER = 'wordplus_allowed_origins';

		/** Announced for a request from any other origin: `( $origin, $route )`. */
		const REFUSED_ACTION = 'wordplus_origin_refused';

		/** The routes a page on another website asks, as WordPress names a request's route. */
		const ROUTES = array( '/wordplus/v1/realtime/auth', '/wordplus/v1/realtime/calls', '/wordplus/v1/realtime/keys' );

		const ALLOW_METHODS = 'POST, OPTIONS';

		/** What such a page's requests carry besides the body: its type and the visitor (WordPlus_SDK_Visitors::HEADER). */
		const ALLOW_HEADERS = 'Content-Type, X-WordPlus-Visitor';

		/** How long the browser keeps a preflight's answer, so a chat asks it once in ten minutes, not before every request. */
		const MAX_AGE = 600;

		/** The origins kept from the filter, as the realtime server keeps at most SITE_ORIGINS_MAX. */
		const MAX_ORIGINS = 2000;

		/** An origin as listed, after lower case: rules.ts's SITE_ORIGIN. */
		const LISTED = '#^https?://(?:(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?|\[[0-9a-f:.]{2,45}\])(?::[0-9]{1,5})?$#D';

		/** @var callable|null how the headers go out, for tests: `( $set, $remove )` */
		private $sender = null;

		/** On a REST request: after WordPress's own CORS headers (rest_send_cors_headers(), at 10), which it replaces. */
		public function hook() {
			if ( ! has_action( 'rest_pre_serve_request', array( $this, 'serve' ) ) ) {
				add_filter( 'rest_pre_serve_request', array( $this, 'serve' ), 20, 3 );
			}
		}

		/** For tests: the headers handed to `$sender( $set, $remove )` in place of PHP's header(). */
		public function send_with( $sender ) {
			$this->sender = is_callable( $sender ) ? $sender : null;
		}

		/**
		 * The origins plugins list, each once, as listed origins are written (normalize()), what none could be left out.
		 *
		 * @param string $route The route asked, for a plugin that lists origins for some routes alone.
		 * @return string[]
		 */
		public static function origins( $route = '' ) {
			/**
			 * The origins of the other websites the site's pages are on, which its routes answer by CORS: each WordPlus
			 * plugin adds its own, such as Live Support the live websites WordPlus Cloud took. `https://example.com`,
			 * `https://*.example.com` for every subdomain, `http://localhost:3000`.
			 *
			 * @param string[] $origins The origins listed so far.
			 * @param string   $route   The route asked, such as `/wordplus/v1/realtime/auth`.
			 */
			$given = apply_filters( self::FILTER, array(), (string) $route );
			$kept  = array();

			foreach ( is_array( $given ) ? $given : array() as $origin ) {
				$origin = self::normalize( $origin );

				if ( null !== $origin ) {
					$kept[ $origin ] = true;
				}

				if ( count( $kept ) >= self::MAX_ORIGINS ) {
					break;
				}
			}

			return array_keys( $kept );
		}

		/**
		 * A listed origin as it is matched, or null for one no browser sends: lower case, https for a bare name, the
		 * scheme's own port left out.
		 *
		 * @param mixed $origin
		 * @return string|null
		 */
		public static function normalize( $origin ) {
			if ( ! is_string( $origin ) ) {
				return null;
			}

			$origin = strtolower( trim( $origin ) );

			if ( '' === $origin || strlen( $origin ) > 300 ) {
				return null;
			}

			if ( false === strpos( $origin, '://' ) ) {
				$origin = 'https://' . $origin;
			}

			if ( 1 !== preg_match( self::LISTED, $origin ) ) {
				return null;
			}

			$wildcard = strpos( $origin, '://*.' );

			if ( false !== $wildcard && false === strpos( preg_replace( '/:[0-9]+$/', '', substr( $origin, $wildcard + 5 ) ), '.' ) ) {
				return null;
			}

			return preg_replace( array( '#^(https://.+):443$#', '#^(http://.+):80$#' ), '$1', $origin );
		}

		/**
		 * A page's Origin as its parts, or null for one that is no address of a page (`null`, a path, another scheme).
		 *
		 * @param string $origin
		 * @return array{scheme: string, host: string, port: string}|null
		 */
		public static function parts( $origin ) {
			$origin = strtolower( trim( (string) $origin ) );

			if ( 1 !== preg_match( '#^(https?)://(\[[0-9a-f:.]{2,45}\]|[a-z0-9.-]{1,253})(?::([0-9]{1,5}))?$#D', $origin, $match ) ) {
				return null;
			}

			$port = isset( $match[3] ) ? $match[3] : '';

			if ( ( 'https' === $match[1] && '443' === $port ) || ( 'http' === $match[1] && '80' === $port ) ) {
				$port = '';
			}

			return array( 'scheme' => $match[1], 'host' => $match[2], 'port' => $port );
		}

		/**
		 * Whether a page's Origin is one listed (normalize()d): exactly, or a subdomain at any depth of a `*.` origin on
		 * its scheme and port, never the name itself.
		 *
		 * @param string   $origin
		 * @param string[] $listed
		 * @return bool
		 */
		public static function matches( $origin, array $listed ) {
			$page = self::parts( $origin );

			if ( null === $page ) {
				return false;
			}

			$exact = $page['scheme'] . '://' . $page['host'] . ( '' === $page['port'] ? '' : ':' . $page['port'] );

			foreach ( $listed as $entry ) {
				if ( false === strpos( (string) $entry, '://*.' ) ) {
					if ( (string) $entry === $exact ) {
						return true;
					}

					continue;
				}

				$base = self::parts( str_replace( '://*.', '://', (string) $entry ) );
				$tail = null === $base ? '' : '.' . $base['host'];

				if ( null !== $base && $page['scheme'] === $base['scheme'] && $page['port'] === $base['port'] && strlen( $page['host'] ) > strlen( $tail ) && substr( $page['host'], -strlen( $tail ) ) === $tail ) {
					return true;
				}
			}

			return false;
		}

		/** Whether a page's Origin is the site's own: the host of home_url() or site_url(), with or without `www.`. */
		public static function own( $origin ) {
			$page = self::parts( $origin );

			if ( null === $page ) {
				return false;
			}

			$bare = static function ( $host ) {
				$host = strtolower( (string) $host );

				return 0 === strpos( $host, 'www.' ) ? substr( $host, 4 ) : $host;
			};

			foreach ( array( home_url(), site_url() ) as $url ) {
				$host = wp_parse_url( (string) $url, PHP_URL_HOST );

				if ( is_string( $host ) && '' !== $host && $bare( $host ) === $bare( $page['host'] ) ) {
					return true;
				}
			}

			return false;
		}

		/**
		 * What a request with this Origin gets: null to leave WordPress's answer (no Origin, or the site's own pages), else
		 * whether it is `allowed`, the headers to `set` and those to `remove`, and the `origin` as the page sent it.
		 *
		 * @param string   $origin The request's Origin, '' for none.
		 * @param string[] $listed The listed origins (origins()).
		 * @return array{allowed: bool, origin: string, set: array<string, string>, remove: string[]}|null
		 */
		public static function answer( $origin, array $listed ) {
			$origin = trim( (string) $origin );

			if ( '' === $origin || self::own( $origin ) ) {
				return null;
			}

			if ( self::matches( $origin, $listed ) ) {
				return array(
					'allowed' => true,
					'origin'  => $origin,
					'set'     => array(
						'Access-Control-Allow-Origin'  => $origin,
						'Access-Control-Allow-Methods' => self::ALLOW_METHODS,
						'Access-Control-Allow-Headers' => self::ALLOW_HEADERS,
						'Access-Control-Max-Age'       => (string) self::MAX_AGE,
						'Vary'                         => 'Origin',
					),
					'remove'  => array( 'Access-Control-Allow-Credentials' ),
				);
			}

			return array(
				'allowed' => false,
				'origin'  => substr( $origin, 0, 300 ),
				'set'     => array( 'Vary' => 'Origin' ),
				'remove'  => array( 'Access-Control-Allow-Origin', 'Access-Control-Allow-Credentials', 'Access-Control-Allow-Methods' ),
			);
		}

		/**
		 * `rest_pre_serve_request`: the answer of a route a page on another website asks (ROUTES), its preflight too.
		 *
		 * @param bool                 $served
		 * @param mixed                $result
		 * @param WP_REST_Request|null $request
		 * @return bool
		 */
		public function serve( $served, $result = null, $request = null ) {
			if ( ! is_object( $request ) || ! method_exists( $request, 'get_route' ) ) {
				return $served;
			}

			$route = untrailingslashit( (string) $request->get_route() );

			if ( in_array( $route, self::ROUTES, true ) ) {
				$this->respond( (string) $request->get_header( 'origin' ), $route );
			}

			return $served;
		}

		/**
		 * The headers for a request from `$origin` sent, and a refusal announced: true for a listed origin, false for any
		 * other, null when the request is no page of another website.
		 *
		 * @param string $origin
		 * @param string $route
		 * @return bool|null
		 */
		public function respond( $origin, $route ) {
			$answer = self::answer( $origin, self::origins( $route ) );

			if ( null === $answer ) {
				return null;
			}

			$this->send( $answer['set'], $answer['remove'] );

			if ( ! $answer['allowed'] ) {
				/**
				 * A page of an origin no plugin lists asked a route that pages on other websites ask.
				 *
				 * @param string $origin The Origin it sent.
				 * @param string $route  The route.
				 */
				do_action( self::REFUSED_ACTION, $answer['origin'], (string) $route );
			}

			return $answer['allowed'];
		}

		/**
		 * @param array<string, string> $set
		 * @param string[]              $remove
		 */
		private function send( array $set, array $remove ) {
			if ( null !== $this->sender ) {
				call_user_func( $this->sender, $set, $remove );

				return;
			}

			if ( headers_sent() ) {
				return;
			}

			foreach ( $remove as $name ) {
				header_remove( $name );
			}

			foreach ( $set as $name => $value ) {
				if ( 'Vary' !== $name ) {
					header( $name . ': ' . $value );
				} elseif ( ! self::varies_by_origin( headers_list() ) ) {
					// WordPress sends its own for a request with an Origin: one is enough.
					header( 'Vary: Origin', false );
				}
			}
		}

		/** @param string[] $headers */
		private static function varies_by_origin( array $headers ) {
			foreach ( $headers as $header ) {
				if ( 1 === preg_match( '/^vary:.*\borigin\b/i', (string) $header ) ) {
					return true;
				}
			}

			return false;
		}
	}
}
