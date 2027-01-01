import type { GeographicBounds } from './common.js';
import type { ProvinceProfile, ProvinceTimeZone } from './coverage.js';

/*
 * What NavOSS knows about each registered US state and Mexican state besides its boundary (the
 * Canadian profiles are in `coverage-data.ts`, with the rules every profile follows). Registration
 * serves nothing by itself: a server must declare the area over data imported with it.
 */

/**
 * Neighbours a public road, or a scheduled vehicle ferry (Baja California Sur to Sinaloa), joins
 * directly, including the crossings into Canada. Each pair is written once and read both ways.
 * Water borders without one (Michigan and Illinois, New York and Rhode Island) are left out, and
 * Hawaii has no road to any neighbour.
 */
export const ROAD_CONNECTIONS: Readonly<Record<string, readonly string[]>> = {
  // Canada to the United States.
  yukon: ['alaska'],
  'british-columbia': ['alaska', 'washington', 'idaho', 'montana'],
  alberta: ['montana'],
  saskatchewan: ['montana', 'north-dakota'],
  manitoba: ['north-dakota', 'minnesota'],
  ontario: ['minnesota', 'michigan', 'new-york'],
  quebec: ['new-york', 'vermont', 'new-hampshire', 'maine'],
  'new-brunswick': ['maine'],
  // Between US states, and to Mexico.
  alabama: ['florida', 'georgia', 'mississippi', 'tennessee'],
  arizona: ['california', 'nevada', 'new-mexico', 'utah', 'sonora'],
  arkansas: ['louisiana', 'mississippi', 'missouri', 'oklahoma', 'tennessee', 'texas'],
  california: ['nevada', 'oregon', 'baja-california'],
  colorado: ['kansas', 'nebraska', 'new-mexico', 'oklahoma', 'utah', 'wyoming'],
  connecticut: ['massachusetts', 'new-york', 'rhode-island'],
  delaware: ['maryland', 'new-jersey', 'pennsylvania'],
  'district-of-columbia': ['maryland', 'virginia'],
  florida: ['georgia'],
  georgia: ['north-carolina', 'south-carolina', 'tennessee'],
  idaho: ['montana', 'nevada', 'oregon', 'utah', 'washington', 'wyoming'],
  illinois: ['indiana', 'iowa', 'kentucky', 'missouri', 'wisconsin'],
  indiana: ['kentucky', 'michigan', 'ohio'],
  iowa: ['minnesota', 'missouri', 'nebraska', 'south-dakota', 'wisconsin'],
  kansas: ['missouri', 'nebraska', 'oklahoma'],
  kentucky: ['ohio', 'tennessee', 'virginia', 'west-virginia'],
  louisiana: ['mississippi', 'texas'],
  maine: ['new-hampshire'],
  maryland: ['pennsylvania', 'virginia', 'west-virginia'],
  massachusetts: ['new-hampshire', 'new-york', 'rhode-island', 'vermont'],
  michigan: ['ohio', 'wisconsin'],
  minnesota: ['north-dakota', 'south-dakota', 'wisconsin'],
  mississippi: ['tennessee'],
  missouri: ['nebraska', 'oklahoma', 'tennessee'],
  montana: ['north-dakota', 'south-dakota', 'wyoming'],
  nebraska: ['south-dakota', 'wyoming'],
  nevada: ['oregon', 'utah'],
  'new-hampshire': ['vermont'],
  'new-jersey': ['new-york', 'pennsylvania'],
  'new-mexico': ['oklahoma', 'texas', 'chihuahua'],
  'new-york': ['pennsylvania', 'vermont'],
  'north-carolina': ['south-carolina', 'tennessee', 'virginia'],
  'north-dakota': ['south-dakota'],
  ohio: ['pennsylvania', 'west-virginia'],
  oklahoma: ['texas'],
  oregon: ['washington'],
  pennsylvania: ['west-virginia'],
  'south-dakota': ['wyoming'],
  tennessee: ['virginia'],
  texas: ['chihuahua', 'coahuila', 'nuevo-leon', 'tamaulipas'],
  utah: ['wyoming'],
  virginia: ['west-virginia'],
  // Between Mexican states.
  aguascalientes: ['jalisco', 'zacatecas'],
  'baja-california': ['baja-california-sur', 'sonora'],
  'baja-california-sur': ['sinaloa'],
  campeche: ['quintana-roo', 'tabasco', 'yucatan'],
  chiapas: ['oaxaca', 'tabasco', 'veracruz'],
  chihuahua: ['coahuila', 'durango', 'sinaloa', 'sonora'],
  coahuila: ['durango', 'nuevo-leon', 'zacatecas'],
  colima: ['jalisco', 'michoacan'],
  durango: ['sinaloa', 'zacatecas'],
  guanajuato: ['jalisco', 'michoacan', 'queretaro', 'san-luis-potosi'],
  guerrero: ['mexico-state', 'michoacan', 'morelos', 'oaxaca', 'puebla'],
  hidalgo: ['mexico-state', 'puebla', 'queretaro', 'san-luis-potosi', 'tlaxcala', 'veracruz'],
  jalisco: ['michoacan', 'nayarit', 'san-luis-potosi', 'zacatecas'],
  'mexico-city': ['mexico-state', 'morelos'],
  'mexico-state': ['michoacan', 'morelos', 'puebla', 'queretaro', 'tlaxcala'],
  michoacan: ['queretaro'],
  morelos: ['puebla'],
  nayarit: ['sinaloa'],
  'nuevo-leon': ['san-luis-potosi', 'tamaulipas', 'zacatecas'],
  oaxaca: ['puebla', 'veracruz'],
  puebla: ['tlaxcala', 'veracruz'],
  queretaro: ['san-luis-potosi'],
  'quintana-roo': ['yucatan'],
  'san-luis-potosi': ['tamaulipas', 'veracruz', 'zacatecas'],
  sinaloa: ['sonora'],
  tabasco: ['veracruz'],
  tamaulipas: ['veracruz'],
};

type Profile = Omit<ProvinceProfile, 'connectsTo'>;

const box = (west: number, south: number, east: number, north: number): GeographicBounds => ({
  northEast: { latitude: north, longitude: east },
  southWest: { latitude: south, longitude: west },
});
const at = (
  latitude: number,
  longitude: number,
  ...timeZones: readonly (string | ProvinceTimeZone)[]
): Profile => ({
  readinessProbe: { latitude, longitude },
  timeZones: timeZones.map((zone) => (typeof zone === 'string' ? { timeZone: zone } : zone)),
});
const within = (
  timeZone: string,
  ...corners: [west: number, south: number, east: number, north: number]
): ProvinceTimeZone => ({ timeZone, within: box(...corners) });

const EASTERN = 'America/New_York';
const CENTRAL = 'America/Chicago';
const MOUNTAIN = 'America/Denver';
const PACIFIC = 'America/Los_Angeles';

/*
 * Probes are public downtown street points in the largest (or capital) city. States that two time
 * zones share declare only the boxes that lie clearly on one side of the line; places between keep
 * raw opening hours. Arizona's box stays south of the Navajo Nation, which keeps daylight saving.
 */
export const UNITED_STATES_PROFILES: Readonly<Record<string, Profile>> = {
  alabama: at(33.5186, -86.8104, CENTRAL),
  alaska: at(61.2176, -149.8953, within('America/Anchorage', -165, 57, -141, 72)),
  arizona: at(33.4484, -112.074, within('America/Phoenix', -115, 31, -109, 34.9)),
  arkansas: at(34.7465, -92.2896, CENTRAL),
  california: at(34.0537, -118.2428, PACIFIC),
  colorado: at(39.7392, -104.9903, MOUNTAIN),
  connecticut: at(41.7658, -72.6734, EASTERN),
  delaware: at(39.7459, -75.5466, EASTERN),
  'district-of-columbia': at(38.9007, -77.0365, EASTERN),
  florida: at(
    25.7743,
    -80.1937,
    within(EASTERN, -84.6, 24, -79, 31),
    within(CENTRAL, -88, 30, -85.6, 31.1),
  ),
  georgia: at(33.749, -84.388, EASTERN),
  hawaii: at(21.3069, -157.8583, 'Pacific/Honolulu'),
  idaho: at(
    43.615,
    -116.2023,
    within('America/Boise', -118, 41, -111, 44.5),
    within(PACIFIC, -118, 46, -114, 49.1),
  ),
  illinois: at(41.8781, -87.6298, CENTRAL),
  indiana: at(39.7684, -86.1581, within('America/Indiana/Indianapolis', -86.3, 38.4, -84.7, 41.8)),
  iowa: at(41.5868, -93.625, CENTRAL),
  kansas: at(37.6872, -97.3301, within(CENTRAL, -100.9, 36.9, -94.5, 40.1)),
  kentucky: at(
    38.2527,
    -85.7585,
    within(EASTERN, -86, 37.9, -82, 39.2),
    within(CENTRAL, -89.6, 36.4, -86.6, 38),
  ),
  louisiana: at(29.9511, -90.0715, CENTRAL),
  maine: at(43.6591, -70.2568, EASTERN),
  maryland: at(39.2904, -76.6122, EASTERN),
  massachusetts: at(42.3601, -71.0589, EASTERN),
  michigan: at(42.3314, -83.0458, within('America/Detroit', -87, 41.6, -82, 48.5)),
  minnesota: at(44.9778, -93.265, CENTRAL),
  mississippi: at(32.2988, -90.1848, CENTRAL),
  missouri: at(39.0997, -94.5786, CENTRAL),
  montana: at(45.7833, -108.5007, MOUNTAIN),
  nebraska: at(
    41.2565,
    -95.9345,
    within(CENTRAL, -100, 39.9, -95, 43.1),
    within(MOUNTAIN, -104.1, 40.9, -102.1, 43.1),
  ),
  nevada: at(36.1716, -115.1391, within(PACIFIC, -120.1, 34.9, -115, 42.1)),
  'new-hampshire': at(42.9956, -71.4548, EASTERN),
  'new-jersey': at(40.7357, -74.1724, EASTERN),
  'new-mexico': at(35.0844, -106.6504, MOUNTAIN),
  'new-york': at(40.7128, -74.006, EASTERN),
  'north-carolina': at(35.2271, -80.8431, EASTERN),
  'north-dakota': at(46.8772, -96.7898, within(CENTRAL, -100, 45.9, -96, 49.1)),
  ohio: at(39.9612, -82.9988, EASTERN),
  oklahoma: at(35.4676, -97.5164, within(CENTRAL, -102.4, 33.6, -94.4, 37.1)),
  oregon: at(45.5152, -122.6784, within(PACIFIC, -125, 41.9, -119, 46.4)),
  pennsylvania: at(39.9526, -75.1652, EASTERN),
  'rhode-island': at(41.824, -71.4128, EASTERN),
  'south-carolina': at(34.0007, -81.0348, EASTERN),
  'south-dakota': at(
    43.546,
    -96.7313,
    within(CENTRAL, -99.5, 42.4, -96.4, 46),
    within(MOUNTAIN, -104.1, 42.9, -102, 46),
  ),
  tennessee: at(
    36.1627,
    -86.7816,
    within(CENTRAL, -90.4, 34.9, -85.7, 36.7),
    within(EASTERN, -84.5, 34.9, -81.6, 36.7),
  ),
  texas: at(
    30.2672,
    -97.7431,
    within(CENTRAL, -104, 25.8, -93.5, 36.6),
    within(MOUNTAIN, -106.7, 31.3, -106, 32.1),
  ),
  utah: at(40.7608, -111.891, MOUNTAIN),
  vermont: at(44.4759, -73.2121, EASTERN),
  virginia: at(37.5407, -77.436, EASTERN),
  washington: at(47.6062, -122.3321, PACIFIC),
  'west-virginia': at(38.3498, -81.6326, EASTERN),
  wisconsin: at(43.0389, -87.9065, CENTRAL),
  wyoming: at(41.14, -104.8202, MOUNTAIN),
};

const MEXICO_CENTRAL = 'America/Mexico_City';

/*
 * Mexico ended daylight saving in 2022 except in municipalities along the US border, which follow
 * their American neighbours. Chihuahua, Coahuila, Nuevo León and Tamaulipas therefore declare only
 * the part well south of those municipalities; Baja California follows Tijuana throughout.
 */
export const MEXICO_PROFILES: Readonly<Record<string, Profile>> = {
  aguascalientes: at(21.8818, -102.2916, MEXICO_CENTRAL),
  'baja-california': at(32.5332, -117.0193, 'America/Tijuana'),
  'baja-california-sur': at(24.1426, -110.3128, 'America/Mazatlan'),
  campeche: at(19.8454, -90.5237, 'America/Merida'),
  chiapas: at(16.7528, -93.1152, MEXICO_CENTRAL),
  chihuahua: at(28.6353, -106.0889, within('America/Chihuahua', -109.1, 25.5, -103.2, 28.8)),
  coahuila: at(25.4232, -101.0053, within('America/Monterrey', -104, 24.5, -99.8, 26.4)),
  colima: at(19.2433, -103.725, MEXICO_CENTRAL),
  durango: at(24.0277, -104.6532, 'America/Monterrey'),
  guanajuato: at(21.1221, -101.684, MEXICO_CENTRAL),
  guerrero: at(16.8531, -99.8237, MEXICO_CENTRAL),
  hidalgo: at(20.1011, -98.7591, MEXICO_CENTRAL),
  jalisco: at(20.6736, -103.344, MEXICO_CENTRAL),
  'mexico-city': at(19.4326, -99.1332, MEXICO_CENTRAL),
  'mexico-state': at(19.2826, -99.6557, MEXICO_CENTRAL),
  michoacan: at(19.7008, -101.1844, MEXICO_CENTRAL),
  morelos: at(18.9242, -99.2216, MEXICO_CENTRAL),
  nayarit: at(21.5042, -104.8946, within('America/Mazatlan', -106.8, 21.3, -103.7, 23.1)),
  'nuevo-leon': at(25.6866, -100.3161, within('America/Monterrey', -101.3, 23.1, -98.4, 26.4)),
  oaxaca: at(17.0732, -96.7266, MEXICO_CENTRAL),
  puebla: at(19.0414, -98.2063, MEXICO_CENTRAL),
  queretaro: at(20.5888, -100.3899, MEXICO_CENTRAL),
  'quintana-roo': at(21.1619, -86.8515, 'America/Cancun'),
  'san-luis-potosi': at(22.1565, -100.9855, MEXICO_CENTRAL),
  sinaloa: at(24.8091, -107.394, 'America/Mazatlan'),
  sonora: at(29.0729, -110.9559, 'America/Hermosillo'),
  tabasco: at(17.9892, -92.9475, MEXICO_CENTRAL),
  tamaulipas: at(23.7369, -99.1411, within('America/Monterrey', -100.2, 22.2, -97.1, 24.7)),
  tlaxcala: at(19.3182, -98.2375, MEXICO_CENTRAL),
  veracruz: at(19.1738, -96.1342, MEXICO_CENTRAL),
  yucatan: at(20.9674, -89.5926, 'America/Merida'),
  zacatecas: at(22.7709, -102.5832, MEXICO_CENTRAL),
};
