import {useEffect, useId, useRef, useState, type ReactNode} from "react";
import {CHOICE_KBPS, WEIGHTS, WEIGHT_STEP_KBPS, weightOf, type EasyStreamState, type Resolution, type Usage} from "@wordplus/realtime-client/streams";
import {__, _nx, _x, sprintf} from "./i18n.ts";
import {useStream} from "./context.tsx";
import {count, money, whole} from "./format.ts";
import {Icon} from "./icons.tsx";
import {useBeside} from "./menu.tsx";
import {usePlayer} from "./player.tsx";
import {RECORDING_CREDITS} from "./recording.tsx";

// What a stream costs as it runs, for those who pay for it: the credits it takes a minute, and what those cost in money,
// among the studio's figures, with a card that says why and how long the credits last. The cloud counts it every few
// seconds and tells only a host whose grant says so (`cost`: a WordPress site's administrators), so anyone else's studio
// has none of it and says nothing of credits.
//
// A credit is a minute of a viewer above the site's unmetered ones, each viewer counted by what the stream sends: in Full
// HD at High each counts as 1.67, so 90 of them are 150, 50 take nothing and 100 take a credit a minute each. The credits
// of the plan go first, then the bought ones, so the money is what the credits cost to buy, said as "about".
//
// Beside its viewers a stream takes credits for its recording, and for whatever else the cloud names (`beside`), each a
// row of the card's table with what it takes a minute and has taken so far.
// Everything the chip and the card say of the stream is all of it.

// Credits that last this many minutes at the stream's pace are running out.
const LOW_MINUTES = 30;
const SECONDS = 60;

// 100 → "100", 12.5 → "12.5", 12400 → "12,400": every digit of a balance, a decimal only under ten.
export const credits = ( n : number ) : string => n >= 10 ? whole( Math.round( n ) ) : count( Math.round( n * 10 ) / 10 );

// Which plural a number that may have decimals takes: 1 alone is one.
export const many = ( n : number ) => n === 1 ? 1 : Math.max( 2, Math.round( n ) );

// What so many credits cost to buy, in the currency WordPlus Cloud sells them in; null where it does not say.
function priceOf( n : number, usage : Usage | null | undefined ) : { amount : number, currency : string } | null {
    const price = usage?.credit_price;
    return price && price.per_1000 > 0 ? { amount: n * price.per_1000 / 1000, currency: price.currency } : null;
}

// "≈ $0.02", or "< $0.01" where it is less than a cent, both without words to translate.
function roughly( price : { amount : number, currency : string } ) : string {
    return price.amount > 0 && price.amount < 0.01 ? '< ' + money( 0.01, price.currency ) : '≈ ' + money( price.amount, price.currency );
}

// How long, as a person says it: 42 min, 1 h 27 min, 3 days.
function lasts( minutes : number ) : string {
    const m = Math.floor( minutes );
    if( m >= 48 * 60 ){
        const days = Math.floor( m / ( 24 * 60 ) );
        return sprintf( _nx( '%s day', '%s days', days, 'a length of time in days', 'wordplus-live-stream' ), count( days ) );
    }
    if( m >= 60 ) return sprintf( _x( '%1$s h %2$s min', 'a length of time: hours, then minutes', 'wordplus-live-stream' ), String( Math.floor( m / 60 ) ), String( m % 60 ) );
    return sprintf( _nx( '%s min', '%s min', m, 'a length of time in minutes', 'wordplus-live-stream' ), String( m ) );
}

// What the account has left: the credits of its plan and those it bought, or, with both spent, what it may still borrow
// from the next month. Null where the cloud says nothing of it.
function leftOf( usage : Usage | null | undefined ) : { plan : number, bought : number, borrowed : number, mayBorrow : number } | null {
    if( ! usage || ( usage.included_left_seconds === null && usage.credits_left === null ) ) return null;
    const borrowed = ( usage.borrowed_seconds ?? 0 ) / SECONDS;
    return {
        plan: ( usage.included_left_seconds ?? 0 ) / SECONDS,
        bought: usage.credits_left ?? 0,
        borrowed,
        mayBorrow: Math.max( 0, ( usage.allowance_seconds ?? 0 ) / SECONDS - borrowed )
    };
}

// A row of the card's table: what takes credits, how many a minute, and since the stream went live. `rate` null: off now.
// `taken` null: not known. `on`: known to go on, its price not told yet.
export interface CostRow {
    kind : string;
    rate : number | null;
    taken : number | null;
    on? : boolean;
}

// Everything the chip and the card say, worked out once from the state; null where this host is told nothing. `recording`:
// whether the stream is being recorded, null where the page cannot record it.
export function costOf( state : Pick<EasyStreamState, 'cost' | 'usage'>, recording : boolean | null ){
    const cost = state.cost;
    if( ! cost?.stream ) return null;

    // A cloud that names nothing beside the viewers (before 2026-12-25): the recording's price as this page knows it, and
    // not what it has taken.
    const told = cost.stream.beside;
    const beside : CostRow[] = told
        ? told.map( ( item ) => ( { kind: item.kind, rate: item.rate > 0 ? item.rate : null, taken: item.credits } ) )
        : recording ? [ { kind: 'recording', rate: RECORDING_CREDITS, taken: null } ] : [];
    // One the cloud has not counted yet, a few seconds after it started, or none.
    if( recording !== null && ! beside.some( ( row ) => row.kind === 'recording' ) ) beside.unshift( { kind: 'recording', rate: null, taken: 0, on: recording } );

    const sum = ( rows : CostRow[], of : 'rate' | 'taken' ) => rows.reduce( ( all, row ) => all + ( row[ of ] ?? 0 ), 0 );
    const extra = sum( beside, 'rate' );
    const rate = cost.stream.rate + extra;
    // Everything on the site draws from the same credits.
    const all = cost.rate + ( told ? Math.max( cost.beside_rate ?? 0, extra ) : extra );
    const taken = cost.stream.credits + sum( beside, 'taken' );
    const left = leftOf( state.usage );
    const have = left ? left.plan + left.bought : null;
    const free = cost.unmetered ?? 0;

    return {
        rate,
        rows: [ { kind: 'viewers', rate: cost.stream.rate, taken: cost.stream.credits }, ...beside ] as CostRow[],
        // With the other live streams of the site, where there are any.
        site: cost.viewers > cost.stream.viewers || all > rate + 0.005 ? all : null,
        price: priceOf( rate, state.usage ),
        taken,
        // Whether `taken` is all of it.
        whole: beside.every( ( row ) => row.taken !== null ),
        takenPrice: priceOf( taken, state.usage ),
        viewers: cost.stream.viewers,
        // As the people read it, to two decimals: the exact one is a fraction (5/3).
        weight: Math.round( cost.stream.weight * 100 ) / 100,
        each: cost.stream.counted,
        counted: cost.counted,
        free,
        // The viewers counted that take credits, and those that take none.
        paid: Math.max( 0, cost.counted - free ),
        left,
        minutes: all > 0 && left ? ( have! > 0 ? have! : left.mayBorrow ) / all : null
    };
}

export type StreamCosts = NonNullable<ReturnType<typeof costOf>>;

// The quality the stream is priced in now, by what the cloud counts a viewer as:
// "1080p with High detail". The cloud counts the size that
// goes out, the chosen one or a smaller, in the detail chosen, and in either detail no two sizes weigh the same, so the
// weight tells which. Where it counts more than was chosen (an encoder over its bitrate), or another device sends the
// stream and this one doesn't know the detail, the most a viewer gets says it: "a quality of up to 7.5 Mbps".
export function pricedQuality( state : Pick<EasyStreamState, 'sendQuality' | 'sendDetail'>, weight : number, sendsHere : boolean ) : string {
    const near = ( other : number ) => Math.abs( other - weight ) < 0.01;
    const detail = state.sendDetail ?? 'standard';
    const sizes = Object.keys( CHOICE_KBPS ) as Resolution[];
    const size = sendsHere ? sizes.slice( 0, sizes.indexOf( state.sendQuality ) + 1 ).find( ( r ) => near( weightOf( CHOICE_KBPS[ r ][ detail ] ) ) ) : undefined;
    if( size ){
        const name = sprintf( _x( '%dp', 'a picture\'s height, as in 720p', 'wordplus-live-stream' ), parseInt( size, 10 ) );
        return detail === 'high'
            ? sprintf( _x( '%s with High detail', 'a resolution, as 1080p, in "In 1080p with High detail, each viewer counts as 1.67."', 'wordplus-live-stream' ), name )
            : sprintf( _x( '%s with Standard detail', 'a resolution, as 1080p, in "In 1080p with Standard detail, each viewer counts as 1."', 'wordplus-live-stream' ), name );
    }
    const most = WEIGHTS.find( ( [ , of ] ) => near( of ) )?.[ 0 ] ?? weight * WEIGHT_STEP_KBPS;
    return sprintf( _x( 'a quality of up to %s Mbps', 'in "In a quality of up to 7.5 Mbps, each viewer counts as 1.67."', 'wordplus-live-stream' ), count( Math.round( most / 100 ) / 10 ) );
}

const perMinute = ( n : number ) => sprintf( _nx( '%s credit a minute', '%s credits a minute', many( n ), 'what a live stream takes', 'wordplus-live-stream' ), credits( n ) );

// A line of the card: what, and how much.
function Line( props : { label : string, children : ReactNode, warn? : boolean } ){
    return (
        <div className={ 'wplus-live-stream-cost__line' + ( props.warn ? ' wplus-live-stream-cost__line--warn' : '' ) }>
            <dt>{ props.label }</dt>
            <dd>{ props.children }</dd>
        </div>
    );
}

// What a row of the table is of. One a cloud after this studio adds is said without its name.
function rowName( kind : string ) : string {
    switch( kind ){
        case 'viewers': return _x( 'Viewers', 'what a live stream takes credits for', 'wordplus-live-stream' );
        case 'recording': return _x( 'Recording', 'what a live stream takes credits for', 'wordplus-live-stream' );
        case 'rtmp': return _x( 'Streaming over RTMP', 'what a live stream takes credits for', 'wordplus-live-stream' );
        default: return _x( 'Other', 'what a live stream takes credits for', 'wordplus-live-stream' );
    }
}

// Everything the stream takes credits for, a row each, and all of it with what that costs.
function CostTable( props : { cost : StreamCosts } ){
    const { cost } = props;
    return (
        <table className="wplus-live-stream-cost__table">
            <thead>
                <tr>
                    <th scope="col">{ __( 'What takes credits', 'wordplus-live-stream' ) }</th>
                    <th scope="col">{ _x( 'A minute', 'a column: the credits something takes a minute', 'wordplus-live-stream' ) }</th>
                    <th scope="col">{ _x( 'So far', 'a column: the credits something has taken since the stream went live', 'wordplus-live-stream' ) }</th>
                </tr>
            </thead>
            <tbody>
                { cost.rows.map( ( row, i ) => (
                    <tr key={ row.kind + i }>
                        <th scope="row">{ rowName( row.kind ) }</th>
                        { row.rate !== null
                            ? <td>{ credits( row.rate ) }</td>
                            : <td className="wplus-live-stream-cost__off">{ row.on ? '…' : _x( 'Off', 'a recording that is not running', 'wordplus-live-stream' ) }</td> }
                        <td>{ row.taken === null ? '–' : credits( row.taken ) }</td>
                    </tr>
                ) ) }
            </tbody>
            <tfoot>
                <tr>
                    <th scope="row">{ _x( 'Total', 'all the credits a live stream takes', 'wordplus-live-stream' ) }</th>
                    <td>
                        { credits( cost.rate ) }
                        { cost.price && cost.rate > 0 && <span className="wplus-live-stream-cost__money">{ roughly( cost.price ) }</span> }
                    </td>
                    <td>
                        { cost.whole ? credits( cost.taken ) : '–' }
                        { cost.whole && cost.takenPrice && cost.taken > 0 && <span className="wplus-live-stream-cost__money">{ roughly( cost.takenPrice ) }</span> }
                    </td>
                </tr>
            </tfoot>
        </table>
    );
}

// The card: what a minute costs, what takes it, and how long the credits last.
export function CostCard( props : { cost : StreamCosts, usage : Usage | null, quality : string } ){
    const { cost, usage } = props;
    const { left } = cost;
    const hour = cost.price && { ...cost.price, amount: cost.price.amount * 60 };
    const total = Math.max( cost.counted, cost.free );
    const used = total > 0 ? Math.min( cost.counted, cost.free ) / total * 100 : 0;
    const paid = total > 0 ? cost.paid / total * 100 : 0;
    const low = cost.minutes !== null && cost.minutes < LOW_MINUTES;

    return (
        <>
            <h3 className="wplus-live-stream-cost__title">{ __( 'What this stream costs now', 'wordplus-live-stream' ) }</h3>
            { cost.rate > 0 ? (
                <p className="wplus-live-stream-cost__now">
                    <strong>{ perMinute( cost.rate ) }</strong>
                    { cost.price && hour && (
                        <span>
                            { sprintf( _x( '%1$s a minute, %2$s an hour', 'what a live stream costs, as "≈ $0.02 a minute, ≈ $1.20 an hour"', 'wordplus-live-stream' ), roughly( cost.price ), roughly( hour ) ) }
                        </span>
                    ) }
                </p>
            ) : (
                <p className="wplus-live-stream-cost__now">
                    <strong>{ __( 'Nothing right now', 'wordplus-live-stream' ) }</strong>
                    <span>{ __( 'Everyone watching is within your unmetered viewers.', 'wordplus-live-stream' ) }</span>
                </p>
            ) }

            { cost.free > 0 && (
                <div className="wplus-live-stream-cost__meter">
                    <div className="wplus-live-stream-cost__bar" aria-hidden="true">
                        <span className="wplus-live-stream-cost__free" style={ { width: used + '%' } } />
                        <span className="wplus-live-stream-cost__paid" style={ { width: paid + '%' } } />
                    </div>
                    <p className="wplus-live-stream-cost__legend">
                        <span className="wplus-live-stream-cost__key wplus-live-stream-cost__key--free">
                            { sprintf( _x( '%1$s of %2$s unmetered', 'viewers who take no credits, of the most who can', 'wordplus-live-stream' ), credits( Math.min( cost.counted, cost.free ) ), credits( cost.free ) ) }
                        </span>
                        { cost.paid > 0 && (
                            <span className="wplus-live-stream-cost__key wplus-live-stream-cost__key--paid">
                                { sprintf( _nx( '%s takes credits', '%s take credits', many( cost.paid ), 'viewers above the unmetered ones', 'wordplus-live-stream' ), credits( cost.paid ) ) }
                            </span>
                        ) }
                    </p>
                    <p className="wplus-live-stream-cost__why">
                        { cost.weight !== 1 && cost.viewers > 1
                            ? sprintf(
                                _nx( '%1$s viewer counts as %2$s, because in %3$s each one counts as %4$s.', '%1$s viewers count as %2$s, because in %3$s each one counts as %4$s.', cost.viewers, 'how many watch, what they count together, the quality they count in, as "1080p with High detail", and what each counts, as 90, 150 and 1.67', 'wordplus-live-stream' ),
                                count( cost.viewers ), credits( cost.each ), props.quality, count( cost.weight )
                            )
                            : sprintf( _x( 'In %1$s, each viewer counts as %2$s.', 'the quality a stream is priced in, as "1080p with High detail", and what a viewer of it counts as, as 1.67', 'wordplus-live-stream' ), props.quality, count( cost.weight ) ) }
                    </p>
                </div>
            ) }

            <CostTable cost={ cost } />

            <dl className="wplus-live-stream-cost__lines">
                { cost.site !== null && <Line label={ __( 'All live streams of the site', 'wordplus-live-stream' ) }>{ perMinute( cost.site ) }</Line> }
                { left && ( left.borrowed > 0 ? (
                    <Line label={ __( 'Borrowed from next month', 'wordplus-live-stream' ) } warn>
                        { sprintf( _x( '%1$s of %2$s', 'credits borrowed, of the most that may be', 'wordplus-live-stream' ), credits( left.borrowed ), credits( left.borrowed + left.mayBorrow ) ) }
                    </Line>
                ) : (
                    <Line label={ __( 'Credits left', 'wordplus-live-stream' ) } warn={ low }>{ credits( left.plan + left.bought ) }</Line>
                ) ) }
                { cost.minutes !== null && (
                    <Line label={ __( 'At this pace they last', 'wordplus-live-stream' ) } warn={ low }>{ lasts( cost.minutes ) }</Line>
                ) }
            </dl>

            <p className="wplus-live-stream-cost__foot">
                { left && left.plan > 0
                    ? sprintf( _nx( 'Your plan still has %s credit this month, and it goes first.', 'Your plan still has %s credits this month, and they go first.', many( left.plan ), 'the credits of the plan left', 'wordplus-live-stream' ), credits( left.plan ) )
                    : cost.price ? __( 'The price is what credits cost to buy.', 'wordplus-live-stream' ) : null }
                { usage?.buy_url && <a href={ usage.buy_url } target="_blank" rel="noopener noreferrer">{ __( 'Buy credits', 'wordplus-live-stream' ) }</a> }
            </p>
        </>
    );
}

// Among the studio's figures while live, for a host who is told: what the stream takes now, opening the card.
// `sends`: whether this window sends the stream, or set up the encoder that does.
export function CostChip( props : { sends : boolean } ){
    const state = useStream();
    const { recording, preview } = usePlayer();
    const [ open, setOpen ] = useState( false );
    const box = useRef<HTMLDivElement>( null );
    const button = useRef<HTMLButtonElement>( null );
    const card = useRef<HTMLDivElement>( null );
    const id = useId();
    const cost = costOf( state, recording ? recording.state === 'on' : null );

    const close = ( refocus : boolean ) => {
        setOpen( false );
        if( refocus ) button.current?.focus();
    };
    useBeside( open && cost !== null, button, card, false, false, close );

    useEffect( () => {
        if( ! open ) return;
        card.current?.focus( { preventScroll: true } );
        const outside = ( event : PointerEvent ) => {
            if( box.current && ! box.current.contains( event.target as Node ) ) close( false );
        };
        document.addEventListener( 'pointerdown', outside );
        return () => document.removeEventListener( 'pointerdown', outside );
    }, [ open ] );

    if( ! cost || preview ) return null;

    const low = cost.minutes !== null && cost.minutes < LOW_MINUTES;
    return (
        <div ref={ box } className="wplus-live-stream-cost">
            <button
                ref={ button }
                type="button"
                className={ 'wplus-live-stream-chip wplus-live-stream-chip--button' + ( low ? ' wplus-live-stream-chip--warn' : cost.rate > 0 ? '' : ' wplus-live-stream-chip--good' ) }
                aria-haspopup="dialog"
                aria-expanded={ open }
                aria-controls={ open ? id : undefined }
                data-wplus-live-stream-tip={ open ? undefined : __( 'What this stream costs', 'wordplus-live-stream' ) }
                onClick={ () => setOpen( ! open ) }
            >
                <Icon name="coins" />
                { cost.rate > 0 ? perMinute( cost.rate ) : __( 'No cost now', 'wordplus-live-stream' ) }
                { cost.rate > 0 && cost.price && <span className="wplus-live-stream-chip__sub">{ roughly( cost.price ) }</span> }
                <Icon name="chevron-down" />
            </button>
            { open && (
                <div
                    ref={ card }
                    id={ id }
                    role="dialog"
                    aria-label={ __( 'What this stream costs now', 'wordplus-live-stream' ) }
                    tabIndex={ -1 }
                    className="wplus-live-stream-menu__list wplus-live-stream-menu__list--down wplus-live-stream-menu__list--start wplus-live-stream-cost__card"
                    onKeyDown={ ( event ) => {
                        if( event.key !== 'Escape' ) return;
                        event.preventDefault();
                        event.stopPropagation();
                        close( true );
                    } }
                >
                    <CostCard cost={ cost } usage={ state.usage } quality={ pricedQuality( state, cost.weight, props.sends ) } />
                </div>
            ) }
        </div>
    );
}

// Before going live, for a host who is told what streams cost: what the quality chosen means for it, in a sentence. Null
// where nothing is known to say. `later`: the larger resolution chosen, which goes out once a screen that large is
// shared, by its name and what a viewer then weighs, with its own price: a host whose camera gives 1080p read the same
// 1.67 credits whichever of 1080p, 1440p and 2160p they chose.
export function choiceCost( state : EasyStreamState, weight : number, later? : { name : string, weight : number } | null ) : string | null {
    const free = state.usage?.unmetered_viewers;
    if( state.you?.cost !== true || typeof free !== 'number' || free <= 0 ) return null;

    // Said of what goes out now and, after it, of the larger one, in the same words.
    const each = ( w : number ) => {
        const hour = priceOf( w * 60, state.usage );
        const takes = count( Math.round( w * 100 ) / 100 );
        return hour
            ? sprintf( _nx( 'Each one above them takes %1$s credit a minute, %2$s an hour.', 'Each one above them takes %1$s credits a minute, %2$s an hour.', many( w ), 'the credits a viewer takes a minute, and what an hour of them costs, as "≈ $0.02"', 'wordplus-live-stream' ), takes, roughly( hour ) )
            : sprintf( _nx( 'Each one above them takes %s credit a minute.', 'Each one above them takes %s credits a minute.', many( w ), 'the credits a viewer takes a minute', 'wordplus-live-stream' ), takes );
    };

    const viewers = Math.floor( free / weight + 1e-9 );
    const said = [ sprintf( _nx( 'Up to %s viewer at once takes no credits.', 'Up to %s viewers at once take no credits.', viewers, 'the viewers a site streams to unmetered in the quality chosen', 'wordplus-live-stream' ), count( viewers ) ), each( weight ) ];

    if( later && later.weight !== weight ){
        const fewer = Math.floor( free / later.weight + 1e-9 );
        said.push( sprintf(
            _nx( 'With a screen shared in %1$s, up to %2$s viewer at once takes no credits.', 'With a screen shared in %1$s, up to %2$s viewers at once take no credits.', fewer, 'a resolution, as 1440p, and the viewers a site streams to unmetered in it', 'wordplus-live-stream' ),
            later.name, count( fewer )
        ), each( later.weight ) );
    }
    return said.join( ' ' );
}

// What a stream took once it ended, all of it, for its summary: "1,840" and "≈ $0.37". Null for a host who is not told.
export function takenBy( state : EasyStreamState ) : { credits : string, price : string } | null {
    const cost = costOf( state, null );
    if( ! cost ) return null;
    // Its sign and its amount stay on one line, in a figure as narrow as the summary's.
    return { credits: credits( cost.taken ), price: cost.takenPrice && cost.taken > 0 ? roughly( cost.takenPrice ).replace( ' ', '\u00a0' ) : '' };
}
