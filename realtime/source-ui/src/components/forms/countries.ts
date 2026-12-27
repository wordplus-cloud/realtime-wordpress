// The countries of a form: their ISO 3166-1 codes, their names in the page's language by the browser's own
// Intl.DisplayNames (no list of names to carry), and the lines of an address in the order each of a few common
// countries writes them, else a general order. The answer keeps the code (`PT`), the server names it (the SDK's geo).

/** The codes of ISO 3166-1 alpha-2, every country and territory people pick. */
export const COUNTRY_CODES: readonly string[] = (
    'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC ' +
    'CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD ' +
    'GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH ' +
    'KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW ' +
    'MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC ' +
    'SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY ' +
    'UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'
).split( ' ' );

/** The page's language: its `lang`, else the browser's, else English. */
export function pageLanguage(): string {
    if ( typeof document !== 'undefined' && document.documentElement.lang ) return document.documentElement.lang;
    if ( typeof navigator !== 'undefined' && navigator.language ) return navigator.language;
    return 'en';
}

/** A country's name in a language, its code where the browser has no names. */
export function countryName( code: string, language = pageLanguage() ): string {
    try {
        const names = new Intl.DisplayNames( [ language, 'en' ], { type: 'region' } );
        return names.of( code ) ?? code;
    } catch {
        return code;
    }
}

/** Every country as a code and its name, in the order of the names in that language. */
export function countryOptions( language = pageLanguage() ): Array<{ value: string; label: string }> {
    let names: Intl.DisplayNames | null = null;
    try {
        names = new Intl.DisplayNames( [ language, 'en' ], { type: 'region' } );
    } catch {
        names = null;
    }
    const list = COUNTRY_CODES.map( ( code ) => ( { value: code, label: names?.of( code ) ?? code } ) );
    let collator: Intl.Collator | null = null;
    try {
        collator = new Intl.Collator( language );
    } catch {
        collator = null;
    }
    return list.sort( ( a, b ) => ( collator ? collator.compare( a.label, b.label ) : a.label < b.label ? -1 : 1 ) );
}

/** A line of an address. */
export type AddressPart = 'line' | 'city' | 'postcode' | 'region';

/** How a country writes an address: its rows, each of its parts, and what it calls its region and postcode. */
export interface AddressLayout {
    rows     : AddressPart[][];
    region   : 'state' | 'province' | 'county' | 'region' | null;
    postcode : 'zip' | 'postal' | 'postcode';
}

const POSTCODE_BEFORE_CITY: AddressLayout = { rows: [ [ 'line' ], [ 'postcode', 'city' ] ], region: null, postcode: 'postcode' };

/** The layouts of a few common countries: the rest write the line, the city, the region and the postcode. */
export const ADDRESS_LAYOUTS: Record<string, AddressLayout> = {
    US: { rows: [ [ 'line' ], [ 'city', 'region', 'postcode' ] ], region: 'state', postcode: 'zip' },
    CA: { rows: [ [ 'line' ], [ 'city', 'region', 'postcode' ] ], region: 'province', postcode: 'postal' },
    AU: { rows: [ [ 'line' ], [ 'city', 'region', 'postcode' ] ], region: 'state', postcode: 'postcode' },
    GB: { rows: [ [ 'line' ], [ 'city' ], [ 'postcode' ] ], region: null, postcode: 'postcode' },
    IE: { rows: [ [ 'line' ], [ 'city', 'region' ], [ 'postcode' ] ], region: 'county', postcode: 'postcode' },
    IT: { rows: [ [ 'line' ], [ 'postcode', 'city', 'region' ] ], region: 'province', postcode: 'postcode' },
    ES: { rows: [ [ 'line' ], [ 'postcode', 'city' ], [ 'region' ] ], region: 'province', postcode: 'postcode' },
    DE: POSTCODE_BEFORE_CITY, AT: POSTCODE_BEFORE_CITY, CH: POSTCODE_BEFORE_CITY, FR: POSTCODE_BEFORE_CITY,
    BE: POSTCODE_BEFORE_CITY, NL: POSTCODE_BEFORE_CITY, PL: POSTCODE_BEFORE_CITY, PT: POSTCODE_BEFORE_CITY,
    HR: POSTCODE_BEFORE_CITY, DK: POSTCODE_BEFORE_CITY, SE: POSTCODE_BEFORE_CITY, NO: POSTCODE_BEFORE_CITY,
    FI: POSTCODE_BEFORE_CITY, CZ: POSTCODE_BEFORE_CITY, IL: POSTCODE_BEFORE_CITY,
};

export const GENERAL_ADDRESS: AddressLayout = { rows: [ [ 'line' ], [ 'city', 'region' ], [ 'postcode' ] ], region: 'region', postcode: 'postcode' };

/** How the address of a country is written. */
export const addressLayout = ( country: string ): AddressLayout => ( Object.prototype.hasOwnProperty.call( ADDRESS_LAYOUTS, country ) ? ADDRESS_LAYOUTS[ country ] : GENERAL_ADDRESS );
