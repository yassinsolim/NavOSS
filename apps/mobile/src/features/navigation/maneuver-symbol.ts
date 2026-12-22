import type { ManeuverDirection } from '@/features/navigation/maneuver-direction';
import type { SymbolName } from '@/ui/button';

export function maneuverSymbol(direction: ManeuverDirection): SymbolName {
  switch (direction) {
    case 'arrive':
      return { android: 'flag', ios: 'flag.checkered' };
    case 'left':
      return { android: 'turn_left', ios: 'arrow.turn.up.left' };
    case 'right':
      return { android: 'turn_right', ios: 'arrow.turn.up.right' };
    case 'roundabout':
      // Counter-clockwise, as traffic circulates in Canada. Android's `roundabout_right` runs
      // clockwise, and `roundabout_left` would point to an exit the route may not take.
      return { android: 'replay', ios: 'arrow.counterclockwise' };
    case 'uturn':
      return { android: 'u_turn_left', ios: 'arrow.uturn.backward' };
    case 'slight-left':
      return { android: 'turn_slight_left', ios: 'arrow.up.left' };
    case 'slight-right':
      return { android: 'turn_slight_right', ios: 'arrow.up.right' };
    case 'straight':
      return { android: 'straight', ios: 'arrow.up' };
  }
}
