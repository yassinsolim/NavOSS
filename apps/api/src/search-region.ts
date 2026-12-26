import type { CountryCode, ServiceArea } from '@navoss/contracts';

/** Which part of a query says where, rather than what: "Vancouver, WA 98660" is a Vancouver in WA. */
export interface SearchQualifiers {
  /** The query without its trailing state or province, postal code and country, or that code. */
  base: string;
  /** Declared areas the qualifier can mean. "BC" is British Columbia and Baja California. */
  areaIds: ReadonlySet<string>;
  postalCode?: string;
}

const CANADIAN_POSTAL_CODE =
  /^([ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z])[\s-]?(\d[ABCEGHJ-NPRSTV-Z]\d)$/iu;
const FIVE_DIGIT_POSTAL_CODE = /^(\d{5})(?:-\d{4})?$/u;
const TRAILING_POSTAL_CODE = /(?:^|[\s,]+)([a-z]\d[a-z][\s-]?\d[a-z]\d|\d{5}(?:-\d{4})?)$/iu;
const TRAILING_COUNTRY =
  /[\s,]+(?:canada|u\.?s\.?a?\.?|united states(?: of america)?|m[eé]xico|estados unidos mexicanos)$/iu;

/** Everyday abbreviations of Mexican states that are not the ISO 3166-2 code the registry holds. */
const MEXICAN_ABBREVIATIONS: Readonly<Record<string, string>> = {
  ags: 'AGU',
  bc: 'BCN',
  camp: 'CAM',
  cdmx: 'CMX',
  chih: 'CHH',
  chis: 'CHP',
  coah: 'COA',
  df: 'CMX',
  dgo: 'DUR',
  edomex: 'MEX',
  gto: 'GUA',
  hgo: 'HID',
  mich: 'MIC',
  nl: 'NLE',
  qro: 'QUE',
  'q roo': 'ROO',
  qroo: 'ROO',
  tamps: 'TAM',
  tlax: 'TLA',
};

function folded(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase('en-CA')
    .replace(/\./gu, '')
    .replace(/[^\p{Letter}\p{Number}]+/gu, ' ')
    .trim();
}

/**
 * A query that is only a postal code, normalised, with the declared countries that use its format.
 * A ZIP code and a Mexican código postal are both five digits, so both countries can answer; a
 * ZIP+4 is American and is looked up by its first five digits. A server without either country
 * gets `undefined` for five digits and searches them as text (a house or highway number).
 */
export function postalCodeQuery(
  query: string,
  countries: ReadonlySet<string>,
): { countries: CountryCode[]; postalCode: string } | undefined {
  const value = query.trim();
  const canadian = CANADIAN_POSTAL_CODE.exec(value);
  if (canadian !== null) {
    return countries.has('CA')
      ? {
          countries: ['CA'],
          postalCode: `${String(canadian[1])} ${String(canadian[2])}`.toUpperCase(),
        }
      : undefined;
  }
  const digits = FIVE_DIGIT_POSTAL_CODE.exec(value)?.[1];
  if (digits === undefined) return undefined;
  const users = (value === digits ? (['US', 'MX'] as const) : (['US'] as const)).filter((country) =>
    countries.has(country),
  );
  return users.length === 0 ? undefined : { countries: users, postalCode: digits };
}

function areaNames(area: ServiceArea): string[] {
  const names = [folded(area.displayName), area.provinceCode.toLowerCase()];
  if (area.countryCode === 'MX') {
    for (const [abbreviation, code] of Object.entries(MEXICAN_ABBREVIATIONS)) {
      if (code === area.provinceCode) names.push(abbreviation);
    }
  }
  return names;
}

/**
 * Splits a trailing state, province, postal code and country off a query. Several abbreviations
 * are also street words ("NE", "CT", "AL"), so callers may only use the result to raise a match
 * that really lies in one of the areas, never to lower or drop any other result.
 */
export function searchQualifiers(
  query: string,
  areas: readonly ServiceArea[],
): SearchQualifiers | undefined {
  let base = query.trim();
  let postalCode: string | undefined;
  const country = TRAILING_COUNTRY.exec(base);
  const strip = () => {
    const postal = TRAILING_POSTAL_CODE.exec(base);
    if (postal === null) return;
    postalCode = folded(String(postal[1]).replace(/-\d{4}$/u, '')).replaceAll(' ', '');
    base = base.slice(0, postal.index).trim();
  };
  const matchArea = (value: string) => {
    let suffix = '';
    const areaIds = new Set<string>();
    const words = folded(value);
    for (const area of areas) {
      for (const name of areaNames(area)) {
        if (!words.endsWith(` ${name}`) || name.length < suffix.length) continue;
        if (name.length > suffix.length) areaIds.clear();
        suffix = name;
        areaIds.add(area.id);
      }
    }
    return { areaIds, wordCount: suffix === '' ? 0 : suffix.split(' ').length };
  };
  strip();
  let match = matchArea(base);
  // "Santa Fe, New Mexico" ends with a state; "Toronto, ON, Canada" ends with a country.
  if (match.wordCount === 0 && country !== null) {
    base = base.replace(TRAILING_COUNTRY, '').trim();
    strip();
    match = matchArea(base);
  }
  if (match.wordCount === 0 && postalCode === undefined) return undefined;
  if (match.wordCount > 0) {
    // Drop the same number of words from the text as typed, keeping its accents and spelling.
    const words = base.split(/[\s,]+/u).filter(Boolean);
    base = words.slice(0, words.length - match.wordCount).join(' ');
  }
  // A query that is only a postal code asks for that code, however it was typed: "m5v3l9".
  if (base === '' && postalCode !== undefined)
    base =
      postalCode.length === 6 ? `${postalCode.slice(0, 3)} ${postalCode.slice(3)}` : postalCode;
  return base === ''
    ? undefined
    : { areaIds: match.areaIds, base, ...(postalCode === undefined ? {} : { postalCode }) };
}
