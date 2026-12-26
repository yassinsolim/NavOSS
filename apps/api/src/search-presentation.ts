import {
  ENGLISH_STREET_TYPES,
  normalizeSearchText,
  STREET_DIRECTION_TOKENS,
} from './search-text.js';

export interface SearchLocation {
  city?: string;
  houseNumber?: string;
  /** The state or province as the provider names it. */
  region?: string;
  street?: string;
  streetAddress?: string;
  subtitle: string;
  unit?: string;
}

const POSTAL_CODE = /^[A-Z]\d[A-Z]\s?\d[A-Z]\d$/iu;
const ZIP_PLUS_FOUR = /^\d{5}-\d{4}$/u;
const STREET_WORD =
  /\b(?:street|st|avenue|ave?|drive|dr|trail|tr|road|rd|boulevard|blvd|bv|gate|ga|common|circle|cir|way|highway|hwy|crescent|cres|place|pl|lane|ln|court|ct|terrace|ter|link|li|parkway|pkwy|expressway|turnpike|freeway|rue|chemin|calle|avenida|calzada|carretera|callej[oó]n)\b/iu;
const ADMINISTRATIVE_BREADCRUMB =
  /^(?:regional district of|town of|city of|westbank first nation|improvement district|area [a-z]\b)|\belectoral area$/iu;
const OMITTED_LOCALITY: Record<string, true> = {
  canada: true,
  ca: true,
  alberta: true,
  ab: true,
  'british columbia': true,
  bc: true,
};

function text(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** Mexican addresses put the number after the street: "Paseo de la Reforma 222". */
export function civicAddress(
  houseNumber: string | undefined,
  road: string,
  countryCode: string | undefined,
): string {
  if (houseNumber === undefined) return road;
  return countryCode?.toLowerCase() === 'mx' ? `${road} ${houseNumber}` : `${houseNumber} ${road}`;
}

/** "Avenue SW" or "Street": no name of its own, so the number before it names the street. */
function isBareStreetType(value: string): boolean {
  const [type = '', direction, ...rest] = normalizeSearchText(value).split(' ');
  return (
    rest.length === 0 &&
    STREET_WORD.test(type) &&
    (direction === undefined || STREET_DIRECTION_TOKENS[direction] === true)
  );
}

/** Prefer structured provider addresses; the breadcrumb fallback also supports older providers. */
export function searchLocation(
  name: string,
  label: string,
  address: Readonly<Record<string, string | undefined>> = {},
): SearchLocation {
  const normalizedName = normalizeSearchText(name);
  const parts = label
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (normalizeSearchText(parts[0] ?? '') === normalizedName) parts.shift();
  // The structured address names the state, country and postal code its own breadcrumb repeats.
  const region = text(address.state);
  const omitted = [region, address.country, address.postcode]
    .filter((part) => part !== undefined)
    .map(normalizeSearchText);
  const localParts = parts.filter(
    (part) =>
      OMITTED_LOCALITY[part.toLocaleLowerCase('en-CA')] !== true &&
      !omitted.includes(normalizeSearchText(part)) &&
      !POSTAL_CODE.test(part) &&
      !ZIP_PLUS_FOUR.test(part) &&
      !ADMINISTRATIVE_BREADCRUMB.test(part),
  );
  const first = localParts[0];
  const second = localParts[1];
  const breadcrumbAddress =
    first !== undefined && /^\d+[\p{L}\d/-]*$/u.test(first) && second !== undefined
      ? `${first} ${second}`
      : first !== undefined && STREET_WORD.test(first)
        ? first
        : undefined;
  const road = text(address.road ?? address.pedestrian ?? address.footway ?? address.path);
  let houseNumber = text(address.house_number);
  const normalizedNumber = houseNumber === undefined ? undefined : normalizeSearchText(houseNumber);
  const roadIncludesNumber =
    road !== undefined &&
    normalizedNumber !== undefined &&
    normalizeSearchText(road).startsWith(`${normalizedNumber} `);
  let streetAddress =
    road === undefined
      ? breadcrumbAddress
      : roadIncludesNumber
        ? road
        : civicAddress(houseNumber, road, address.country_code);
  // Address results often repeat the entire civic address as their name.
  const namedAddress =
    /^\s*(?:#[\p{L}\d/-]+\s+)?\d/u.test(name) && STREET_WORD.test(name) ? name : undefined;
  streetAddress ??= namedAddress;
  const civic = streetAddress?.match(/^(?:#([\p{L}\d/-]+)\s+)?(\d+[\p{L}\d/-]*)\s+(.+)$/u);
  const numberedStreet =
    civic?.[2] !== undefined && civic[3] !== undefined && isBareStreetType(civic[3])
      ? `${civic[2]} ${civic[3]}`
      : undefined;
  if (numberedStreet === undefined) houseNumber ??= civic?.[2];
  const street = numberedStreet ?? civic?.[3] ?? road ?? streetAddress;
  const last = localParts.at(-1);
  const city =
    text(
      address.city ?? address.town ?? address.village ?? address.hamlet ?? address.municipality,
    ) ?? (last !== undefined && !STREET_WORD.test(last) && !/^\d/u.test(last) ? last : undefined);
  const neighborhood =
    text(address.neighbourhood ?? address.suburb ?? address.quarter ?? address.city_district) ??
    (streetAddress === undefined ? first : undefined);
  const context = streetAddress ?? neighborhood;
  const subtitle = [context, city]
    .filter(
      (part): part is string => part !== undefined && normalizeSearchText(part) !== normalizedName,
    )
    .filter(
      (part, index, values) =>
        values.findIndex((value) => normalizeSearchText(value) === normalizeSearchText(part)) ===
        index,
    )
    .join(', ');
  return {
    ...(city === undefined ? {} : { city }),
    ...(houseNumber === undefined ? {} : { houseNumber }),
    ...(region === undefined ? {} : { region }),
    ...(street === undefined ? {} : { street }),
    ...(streetAddress === undefined ? {} : { streetAddress }),
    subtitle,
    ...(civic?.[1] === undefined ? {} : { unit: civic[1] }),
  };
}

/** Only unambiguous legal/designator variants, never arbitrary name prefixes or departments. */
export function canonicalSearchName(name: string): string {
  return normalizeSearchText(name.replace(/\s+#\d{2,}\s*$/u, ''))
    .replace(/(?: (?:inc|incorporated|ltd|limited|llc|corp|corporation))+$/u, '')
    .replace(/ wholesale$/u, '');
}

/** Confidence is query-specific name relevance, not a provider's importance or result position. */
export function searchNameConfidence(
  name: string,
  label: string,
  query: string,
  providerConfidence: number,
): number {
  const wanted = normalizeSearchText(query);
  const normalizedName = normalizeSearchText(name);
  const canonicalName = canonicalSearchName(name);
  if (wanted === normalizedName || canonicalSearchName(query) === canonicalName) return 0.98;
  // The query named the street without its direction: "rue Sainte-Catherine" is Montréal's
  // "Rue Sainte-Catherine Ouest" as much as Longueuil's "Rue Sainte-Catherine".
  const direction = normalizedName.startsWith(`${wanted} `)
    ? normalizedName.slice(wanted.length + 1)
    : undefined;
  if (direction !== undefined && STREET_DIRECTION_TOKENS[direction] === true) return 0.98;
  // Elsewhere it leads: "Michigan Ave" is Chicago's "North Michigan Avenue". Only for a street, so
  // "Vancouver" is never North Vancouver.
  const leading = normalizedName.endsWith(` ${wanted}`)
    ? normalizedName.slice(0, -wanted.length - 1)
    : undefined;
  if (
    leading !== undefined &&
    STREET_DIRECTION_TOKENS[leading] === true &&
    ENGLISH_STREET_TYPES[wanted.split(' ').at(-1) ?? ''] === true
  )
    return 0.98;
  const normalizedLabel = normalizeSearchText(label);
  const labelWords = normalizedLabel.split(' ');
  // A name qualified by a locality/address ("Costco Kelowna") is an explicit place request.
  if (
    wanted.startsWith(`${canonicalName} `) &&
    wanted.split(' ').every((word) => labelWords.includes(word))
  )
    return 0.98;
  if (normalizedName.startsWith(wanted) || canonicalName.startsWith(wanted)) return 0.94;
  const words = wanted.split(' ');
  const nameWords = normalizedName.split(' ');
  if (words.every((word) => nameWords.some((candidate) => candidate.startsWith(word)))) return 0.88;
  if (normalizedName.includes(wanted)) return 0.84;
  if (words.every((word) => normalizedLabel.includes(word))) return 0.72;
  return Math.min(providerConfidence, 0.6);
}
