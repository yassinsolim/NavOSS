/**
 * Valhalla writes a road with several names as "1/16 Avenue NW": the bare route number of
 * Highway 1 joined to the street name. Read aloud or at a glance that is "one sixteenth". A bare
 * number on either side of such a slash is a highway reference and is shown as "Highway 1", and
 * the names are spaced apart: "Highway 1 / 16 Avenue NW". A number that belongs to a name is not
 * bare and stays as written, whether it begins the name after the slash ("50 Street/125 Avenue"
 * is "50 Street / 125 Avenue", "7 East/8 East" is "7 East / 8 East") or follows a capitalised
 * word before it ("RR 58/Fischer-Hallman Road" is "RR 58 / Fischer-Hallman Road"). Already spaced
 * text is left alone, so this is safe to apply more than once (the native core applies the same
 * rule).
 */
export function readableRoadNames(text: string): string {
  return text
    .replace(/(?<![\w/])(?<!\p{Lu}[\p{L}.]{0,20} )(\d{1,3}[A-Z]?)\/(?=\S)/gu, 'Highway $1 / ')
    .replace(/(?<=\S)\/(\d{1,3}[A-Z]?)(?![\w/]| \p{Lu})/gu, ' / Highway $1')
    .replace(/(?<=\S)\/(?=\S)/gu, ' / ');
}

/**
 * A road the route knows only by its route number ("17") is a highway: "Highway 17". Named roads
 * are unchanged.
 */
export function readableRoadName(roadName: string): string {
  const road = roadName.trim();
  return /^\d{1,3}[A-Z]?$/u.test(road) ? `Highway ${road}` : road;
}

const ARRIVED = /^(?:you have|you've) arrived\b/i;

/**
 * The text a driver sees for a route step. Valhalla's arrival step says "You have arrived at your
 * destination." although it is shown from the previous maneuver on, often kilometres before the
 * destination; while it is still ahead it reads "Your destination is ahead." The arrived state
 * has its own card and prompt.
 */
export function presentedInstruction(instruction: string, maneuverType: string): string {
  if (maneuverType.toLowerCase() === 'arrive' && ARRIVED.test(instruction.trim())) {
    return 'Your destination is ahead.';
  }
  return readableRoadNames(instruction);
}
