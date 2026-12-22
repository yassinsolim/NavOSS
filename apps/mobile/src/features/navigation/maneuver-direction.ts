export type ManeuverDirection =
  | 'arrive'
  | 'left'
  | 'right'
  | 'roundabout'
  | 'slight-left'
  | 'slight-right'
  | 'straight'
  | 'uturn';

/**
 * The arrow for a maneuver. A `/v2/routes` step states its direction (`maneuverModifier`); that
 * wins over reading the instruction, which cannot tell "Take exit 248" from going straight.
 * Without one, the first whole word "left" or "right" decides: "Turn right onto Left Bank Road"
 * is a right turn, and "Continue onto New Brighton Drive" is not a turn.
 */
export function maneuverDirection(
  maneuverType: string,
  instruction: string,
  maneuverModifier?: string,
): ManeuverDirection {
  const normalized = `${maneuverType} ${instruction}`.toLowerCase();

  if (maneuverType.toLowerCase() === 'arrive') {
    return 'arrive';
  }
  if (/roundabout|rotary/.test(maneuverType.toLowerCase())) {
    return 'roundabout';
  }
  switch (maneuverModifier) {
    case 'uturn':
      return 'uturn';
    case 'sharp left':
    case 'left':
      return 'left';
    case 'slight left':
      return 'slight-left';
    case 'sharp right':
    case 'right':
      return 'right';
    case 'slight right':
      return 'slight-right';
    case 'straight':
      return 'straight';
    default:
      break;
  }

  if (/u[ -]?turn/.test(normalized)) {
    return 'uturn';
  }
  if (normalized.includes('roundabout') || normalized.includes('rotary')) {
    return 'roundabout';
  }
  const side = /\b(?:left|right)\b/.exec(normalized)?.[0];
  if (side === 'left' || side === 'right') {
    return side;
  }
  if (normalized.includes('arrive') || normalized.includes('destination')) {
    return 'arrive';
  }

  return 'straight';
}
