/**
 * How a client groups and finds offline regions. The published manifest decides which regions
 * exist, their names and their sizes; this list only says what the region builder's ids stand for
 * (`infra/offline/regions/definitions.json` and `packs.json`). A region missing here still shows.
 */

/** Two-letter codes of the registered areas an offline region can cover. */
const AREA_CODES = {
  alberta: 'AB',
  'british-columbia': 'BC',
  manitoba: 'MB',
  'new-brunswick': 'NB',
  'newfoundland-and-labrador': 'NL',
  'northwest-territories': 'NT',
  'nova-scotia': 'NS',
  nunavut: 'NU',
  ontario: 'ON',
  'prince-edward-island': 'PE',
  quebec: 'QC',
  saskatchewan: 'SK',
  yukon: 'YT',
  alabama: 'AL',
  alaska: 'AK',
  arizona: 'AZ',
  arkansas: 'AR',
  california: 'CA',
  colorado: 'CO',
  connecticut: 'CT',
  delaware: 'DE',
  'district-of-columbia': 'DC',
  florida: 'FL',
  georgia: 'GA',
  hawaii: 'HI',
  idaho: 'ID',
  illinois: 'IL',
  indiana: 'IN',
  iowa: 'IA',
  kansas: 'KS',
  kentucky: 'KY',
  louisiana: 'LA',
  maine: 'ME',
  maryland: 'MD',
  massachusetts: 'MA',
  michigan: 'MI',
  minnesota: 'MN',
  mississippi: 'MS',
  missouri: 'MO',
  montana: 'MT',
  nebraska: 'NE',
  nevada: 'NV',
  'new-hampshire': 'NH',
  'new-jersey': 'NJ',
  'new-mexico': 'NM',
  'new-york': 'NY',
  'north-carolina': 'NC',
  'north-dakota': 'ND',
  ohio: 'OH',
  oklahoma: 'OK',
  oregon: 'OR',
  pennsylvania: 'PA',
  'rhode-island': 'RI',
  'south-carolina': 'SC',
  'south-dakota': 'SD',
  tennessee: 'TN',
  texas: 'TX',
  utah: 'UT',
  vermont: 'VT',
  virginia: 'VA',
  washington: 'WA',
  'west-virginia': 'WV',
  wisconsin: 'WI',
  wyoming: 'WY',
} as const;

export type OfflineCatalogArea = keyof typeof AREA_CODES;
export type OfflineCountry = 'CA' | 'US';

const CANADIAN_AREAS: ReadonlySet<OfflineCatalogArea> = new Set<OfflineCatalogArea>([
  'alberta',
  'british-columbia',
  'manitoba',
  'new-brunswick',
  'newfoundland-and-labrador',
  'northwest-territories',
  'nova-scotia',
  'nunavut',
  'ontario',
  'prince-edward-island',
  'quebec',
  'saskatchewan',
  'yukon',
]);

export interface OfflineCatalogEntry {
  /** Registered areas the region covers, whole or in part. */
  areas: readonly OfflineCatalogArea[];
  id: string;
  /** `metro` for a city-sized region, `region` for a province, a state or several. */
  kind: 'metro' | 'region';
  /** Places inside the region that its name does not say. */
  places: readonly string[];
}

const entry = (
  kind: OfflineCatalogEntry['kind'],
  id: string,
  areas: readonly OfflineCatalogArea[],
  ...places: string[]
): OfflineCatalogEntry => ({ areas, id, kind, places });

export const OFFLINE_CATALOG: readonly OfflineCatalogEntry[] = [
  // Canada
  entry('region', 'alberta', ['alberta'], 'Calgary', 'Edmonton', 'Lethbridge', 'Banff'),
  entry('metro', 'calgary', ['alberta']),
  entry('metro', 'edmonton', ['alberta'], 'St. Albert', 'Sherwood Park', 'Leduc'),
  entry('region', 'southern-alberta', ['alberta'], 'Lethbridge', 'Medicine Hat', 'Calgary'),
  entry('region', 'central-alberta', ['alberta'], 'Lacombe', 'Lloydminster'),
  entry('region', 'rockies', ['alberta', 'british-columbia'], 'Canmore', 'Lake Louise'),
  entry('region', 'northern-alberta', ['alberta'], 'Fort McMurray', 'Grande Prairie'),
  entry('region', 'british-columbia', ['british-columbia'], 'Vancouver', 'Victoria', 'Kelowna'),
  entry('metro', 'metro-vancouver', ['british-columbia'], 'Surrey', 'Burnaby', 'Abbotsford'),
  entry('region', 'vancouver-island', ['british-columbia'], 'Victoria', 'Nanaimo', 'Tofino'),
  entry('region', 'bc-interior', ['british-columbia'], 'Kelowna', 'Kamloops', 'Okanagan'),
  entry('region', 'bc-coast', ['british-columbia'], 'Whistler', 'Squamish'),
  entry('region', 'northern-bc', ['british-columbia'], 'Prince George', 'Fort St. John'),
  entry('region', 'ontario', ['ontario'], 'Toronto', 'Ottawa', 'London', 'Thunder Bay'),
  entry(
    'metro',
    'greater-toronto',
    ['ontario'],
    'GTA',
    'Mississauga',
    'Brampton',
    'Markham',
    'Oshawa',
    'St. Catharines',
  ),
  entry('metro', 'ottawa-gatineau', ['ontario', 'quebec'], 'Kanata', 'Hull'),
  entry('region', 'quebec', ['quebec'], 'Montréal', 'Québec City', 'Sherbrooke', 'Saguenay'),
  entry('metro', 'montreal', ['quebec'], 'Laval', 'Longueuil', 'Brossard'),
  entry('metro', 'quebec-city', ['quebec'], 'Sainte-Foy'),
  entry('region', 'manitoba', ['manitoba'], 'Winnipeg', 'Brandon', 'Thompson'),
  entry('metro', 'winnipeg', ['manitoba'], 'Selkirk'),
  entry('region', 'saskatchewan', ['saskatchewan'], 'Saskatoon', 'Regina', 'Moose Jaw'),
  entry(
    'region',
    'atlantic-canada',
    ['new-brunswick', 'nova-scotia', 'prince-edward-island', 'newfoundland-and-labrador'],
    'Halifax',
    'Moncton',
    'Fredericton',
    'Charlottetown',
    'St. John’s',
    'Maritimes',
  ),
  entry('metro', 'halifax', ['nova-scotia'], 'Bedford'),
  entry(
    'region',
    'northern-canada',
    ['yukon', 'northwest-territories', 'nunavut'],
    'Whitehorse',
    'Yellowknife',
    'Iqaluit',
  ),
  // United States
  entry(
    'region',
    'california',
    ['california'],
    'Los Angeles',
    'San Francisco',
    'San Diego',
    'Sacramento',
  ),
  entry('metro', 'los-angeles', ['california'], 'Long Beach', 'Anaheim', 'Riverside'),
  entry('metro', 'san-francisco-bay-area', ['california'], 'Oakland', 'San Jose', 'Berkeley'),
  entry('metro', 'san-diego', ['california'], 'Oceanside', 'Escondido'),
  entry('region', 'texas', ['texas'], 'Houston', 'Dallas', 'Austin', 'San Antonio', 'El Paso'),
  entry('metro', 'houston', ['texas'], 'The Woodlands', 'Sugar Land'),
  entry('metro', 'dallas-fort-worth', ['texas'], 'DFW', 'Arlington', 'Plano'),
  entry('metro', 'austin-san-antonio', ['texas'], 'Round Rock', 'San Marcos'),
  entry(
    'region',
    'pacific-northwest',
    ['washington', 'oregon'],
    'PNW',
    'Seattle',
    'Portland',
    'Spokane',
    'Eugene',
  ),
  entry('metro', 'seattle-tacoma', ['washington'], 'Bellevue', 'Redmond'),
  entry('metro', 'portland', ['oregon', 'washington'], 'Beaverton', 'Gresham'),
  entry(
    'region',
    'northeast-corridor',
    [
      'massachusetts',
      'rhode-island',
      'connecticut',
      'new-york',
      'new-jersey',
      'pennsylvania',
      'delaware',
      'maryland',
      'district-of-columbia',
    ],
    'New York City',
    'Philadelphia',
    'Pittsburgh',
    'Buffalo',
    'Baltimore',
    'Providence',
  ),
  entry(
    'metro',
    'new-york-city',
    ['new-york', 'new-jersey', 'connecticut'],
    'NYC',
    'Manhattan',
    'Brooklyn',
    'Queens',
    'Newark',
    'Jersey City',
  ),
  entry('metro', 'philadelphia', ['pennsylvania', 'new-jersey', 'delaware'], 'Philly'),
  entry('metro', 'boston', ['massachusetts', 'new-hampshire'], 'Cambridge', 'Lowell'),
  entry(
    'metro',
    'washington-baltimore',
    ['district-of-columbia', 'maryland', 'virginia'],
    'Arlington',
    'Alexandria',
    'Annapolis',
  ),
  entry(
    'region',
    'northern-new-england',
    ['maine', 'new-hampshire', 'vermont'],
    'Portland',
    'Manchester',
    'Burlington',
  ),
  entry(
    'region',
    'midwest',
    [
      'ohio',
      'michigan',
      'indiana',
      'illinois',
      'wisconsin',
      'minnesota',
      'iowa',
      'missouri',
      'north-dakota',
      'south-dakota',
      'nebraska',
      'kansas',
    ],
    'Chicago',
    'Detroit',
    'Minneapolis',
    'Cleveland',
    'Columbus',
    'Cincinnati',
    'Indianapolis',
    'Milwaukee',
    'St. Louis',
    'Kansas City',
    'Omaha',
  ),
  entry('metro', 'chicago', ['illinois', 'indiana', 'wisconsin'], 'Naperville', 'Gary'),
  entry('metro', 'detroit', ['michigan', 'ontario'], 'Dearborn'),
  entry('metro', 'minneapolis-saint-paul', ['minnesota', 'wisconsin'], 'St. Paul', 'Twin Cities'),
  entry(
    'region',
    'southeast',
    [
      'virginia',
      'west-virginia',
      'north-carolina',
      'south-carolina',
      'georgia',
      'florida',
      'alabama',
      'mississippi',
      'tennessee',
      'kentucky',
      'louisiana',
      'arkansas',
    ],
    'Miami',
    'Atlanta',
    'Charlotte',
    'Raleigh',
    'Nashville',
    'Memphis',
    'New Orleans',
    'Orlando',
    'Louisville',
    'Richmond',
  ),
  entry('metro', 'south-florida', ['florida'], 'Boca Raton', 'Hialeah'),
  entry('metro', 'tampa-orlando', ['florida'], 'St. Petersburg', 'Lakeland', 'Kissimmee'),
  entry('metro', 'atlanta', ['georgia'], 'Marietta'),
  entry(
    'region',
    'mountain-west',
    ['idaho', 'montana', 'wyoming', 'nevada', 'utah', 'colorado', 'arizona', 'new-mexico'],
    'Denver',
    'Salt Lake City',
    'Phoenix',
    'Las Vegas',
    'Boise',
    'Albuquerque',
    'Billings',
  ),
  entry('metro', 'denver', ['colorado'], 'Aurora', 'Lakewood'),
  entry('metro', 'salt-lake-city', ['utah'], 'Park City'),
  entry('metro', 'phoenix', ['arizona'], 'Tempe', 'Glendale'),
  entry('metro', 'las-vegas', ['nevada']),
  entry('region', 'oklahoma', ['oklahoma'], 'Oklahoma City', 'Tulsa'),
  entry('region', 'alaska', ['alaska'], 'Anchorage', 'Fairbanks', 'Juneau'),
  entry('region', 'hawaii', ['hawaii'], 'Honolulu', 'Oahu', 'Maui'),
];

const BY_ID: ReadonlyMap<string, OfflineCatalogEntry> = new Map(
  OFFLINE_CATALOG.map((item) => [item.id, item]),
);

export function offlineCatalogEntry(id: string): OfflineCatalogEntry | undefined {
  return BY_ID.get(id);
}

/** The countries a region covers any part of. */
export function offlineCatalogCountries({ areas }: OfflineCatalogEntry): OfflineCountry[] {
  return [...new Set(areas.map((area) => (CANADIAN_AREAS.has(area) ? 'CA' : 'US')))];
}

/** Lower case words without accents or punctuation, so "quebec" finds "Québec". */
function words(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[.'’]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== '');
}

/**
 * Whether every word of the query starts a word of the region's name, its provinces or states, or
 * a place in it, or is the code of one of them ("NY").
 */
export function matchesOfflineRegion(region: { id: string; name: string }, query: string): boolean {
  const wanted = words(query);
  if (wanted.length === 0) return true;
  const known = BY_ID.get(region.id);
  const text = [region.name, ...(known?.areas ?? []), ...(known?.places ?? [])].flatMap(words);
  const codes = (known?.areas ?? []).map((area) => AREA_CODES[area].toLowerCase());
  return wanted.every(
    (word) => codes.includes(word) || text.some((candidate) => candidate.startsWith(word)),
  );
}
