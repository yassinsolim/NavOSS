import type { SymbolName } from '../../ui/button';
import type { RoadEventSourceLine } from './road-events';

/**
 * What an empty road-events list says. "No road events" is a claim about the road, so it needs
 * every listed source to be answering now; otherwise the list says only that it received none.
 */
export function roadEventsEmptyState(
  sources: readonly Pick<RoadEventSourceLine, 'tone'>[],
  refreshDelayed: boolean,
): { message: string; title: string; visual: SymbolName } {
  if (refreshDelayed || sources.some((source) => source.tone === 'warning')) {
    return {
      message: 'Not every source above is up to date, so events may be missing.',
      title: 'No events received',
      visual: { android: 'info', ios: 'info.circle' },
    };
  }
  return {
    message: 'The sources above report nothing in effect here right now.',
    title: 'No road events',
    visual: { android: 'check_circle', ios: 'checkmark.circle' },
  };
}
