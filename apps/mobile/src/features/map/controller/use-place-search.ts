import type { Coordinate, SearchResult, SearchSource } from '@navoss/contracts';
import { startTransition, useDeferredValue, useEffect, useRef, useState } from 'react';

import type { ExploreCategory } from '@/features/map/explore-categories';
import {
  planPlaceSearch,
  rankCategoryResults,
  rankTypedSearchResults,
  searchProximityKey,
  searchProximityOptions,
  searchResultBounds,
  type SettledPlaceSearch,
} from '@/features/map/search-proximity';
import { createSearchRequests, type SearchRequest } from '@/features/map/search-requests';
import { getRecentDestinationIds } from '@/features/navigation/native-navigation';
import {
  OFFLINE_SEARCH_SOURCE_ID,
  searchPlacesWithOfflineFallback,
} from '@/features/offline/offline-maps';

export type SearchState = 'error' | 'idle' | 'loading' | 'success';
export type SearchResultBounds = [west: number, south: number, east: number, north: number];

export interface RunPlaceSearchOptions {
  /** Announce a loading state. A refresh of the query already on screen passes false. */
  announceLoading?: boolean;
  category?: ExploreCategory;
  /** Fit the map to the results once they arrive. */
  fitResults?: boolean;
  /** Category browsing ranks by distance alone; typed search also weighs recents. */
  nearestFirst?: boolean;
  proximityOrigin?: Coordinate | undefined;
}

export interface PlaceSearch {
  /** Back to an empty search: no query, results or category, and nothing in flight. */
  clear: () => void;
  /** Leaves category browsing; its request, if still in flight, can never land. */
  endCategorySearch: () => void;
  /** Whether a category search is still waiting for its response. */
  isCategorySearchPending: () => boolean;
  query: string;
  /** Empties the result list and returns to the idle state. */
  resetResults: () => void;
  /** The service answered, but one of its search sources did not. */
  resultsDegraded: boolean;
  results: SearchResult[];
  run: (normalizedQuery: string, options?: RunPlaceSearchOptions) => SearchRequest;
  searchSource: SearchSource | undefined;
  searchState: SearchState;
  selectedCategoryId: string | undefined;
  /** While a category search is on screen, typed-query debouncing is suspended. */
  beginCategorySearch: () => void;
  setQuery: (query: string) => void;
  setSelectedCategoryId: (id: string | undefined) => void;
}

/**
 * Place search: the typed query and its debounce, category browsing, request cancellation and
 * the result list. It knows nothing about the map or the selected place; the controller wires
 * those together.
 */
export function usePlaceSearch({
  onConnectionChange,
  onFitResults,
  searchOrigin,
  selectedResultName,
}: {
  onConnectionChange: (connection: 'offline' | 'online') => void;
  onFitResults: (bounds: SearchResultBounds) => void;
  searchOrigin: Coordinate | undefined;
  selectedResultName: string | undefined;
}): PlaceSearch {
  const [requests] = useState(createSearchRequests);
  const displayedSearchRef = useRef<SettledPlaceSearch | undefined>(undefined);
  const categorySearchActiveRef = useRef(false);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searchSource, setSearchSource] = useState<SearchSource>();
  const [resultsDegraded, setResultsDegraded] = useState(false);
  const [searchState, setSearchState] = useState<SearchState>('idle');
  // The typed search the visible results answer; loading is announced only for a different query.
  const [settledSearch, setSettledSearch] = useState<SettledPlaceSearch>();
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>();
  const searchOriginKey = searchProximityKey(searchOrigin);
  const displayedSearch = searchState === 'success' ? settledSearch : undefined;

  const resetResults = () => {
    setResults([]);
    setSearchState('idle');
  };

  const run = (
    normalizedQuery: string,
    {
      announceLoading = true,
      category,
      fitResults = false,
      nearestFirst = false,
      proximityOrigin = searchOrigin,
    }: RunPlaceSearchOptions = {},
  ): SearchRequest => {
    const request = requests.begin();
    if (announceLoading) setSearchState('loading');

    // The service first; installed offline regions answer, labelled, when it cannot be reached.
    void searchPlacesWithOfflineFallback(normalizedQuery, {
      ...searchProximityOptions(proximityOrigin),
      includeDetails: true,
      ...(category?.searchCategory === undefined ? {} : { category: category.searchCategory }),
      signal: request.signal,
    })
      .then((response) => {
        if (!request.isCurrent()) return;
        const rankedResults = nearestFirst
          ? rankCategoryResults(response.results, proximityOrigin)
          : rankTypedSearchResults(
              response.results,
              normalizedQuery,
              getRecentDestinationIds(),
              proximityOrigin,
            );
        startTransition(() => {
          onConnectionChange(
            response.source.id === OFFLINE_SEARCH_SOURCE_ID ? 'offline' : 'online',
          );
          setResults(rankedResults);
          setSearchSource(response.source);
          setResultsDegraded(response.degraded);
          setSettledSearch(
            category === undefined
              ? { proximityKey: searchProximityKey(proximityOrigin), query: normalizedQuery }
              : undefined,
          );
          setSearchState('success');
        });
        if (fitResults) {
          const bounds = searchResultBounds(rankedResults);
          if (bounds !== undefined) {
            requestAnimationFrame(() => {
              // The search may have been cleared or replaced since the response arrived.
              if (request.isCurrent()) onFitResults(bounds);
            });
          }
        }
      })
      .catch(() => {
        if (request.isCurrent()) {
          startTransition(() => {
            onConnectionChange('offline');
            setResults([]);
            setSearchState('error');
          });
        }
      })
      .finally(request.settle);
    return request;
  };

  useEffect(() => {
    displayedSearchRef.current = displayedSearch;
  }, [displayedSearch]);

  useEffect(() => {
    const normalizedQuery = deferredQuery.trim();
    if (
      categorySearchActiveRef.current ||
      normalizedQuery.length < 2 ||
      normalizedQuery.toLocaleLowerCase('en-CA') === selectedResultName?.toLocaleLowerCase('en-CA')
    ) {
      return;
    }

    // Location fixes keep arriving while results are open. Only a new proximity cell may requery,
    // and a requery of the query already on screen must not re-announce loading over its results.
    // The loading flag is read through a ref so announcing loading cannot re-run and abort this
    // search. The committed settled identity is a dependency instead: a refresh that lands after
    // the location moved back must be replanned against the current cell, not stranded.
    const plan = planPlaceSearch(normalizedQuery, searchOriginKey, displayedSearchRef.current);
    if (plan === 'skip') return;

    let request: SearchRequest | undefined;
    const timeout = setTimeout(() => {
      request = run(normalizedQuery, { announceLoading: plan === 'search' });
    }, 250);

    return () => {
      clearTimeout(timeout);
      request?.cancel();
    };
    // `run` closes over the latest search origin; the origin's proximity key is the dependency.
  }, [
    deferredQuery,
    searchOriginKey,
    selectedResultName,
    settledSearch?.proximityKey,
    settledSearch?.query,
  ]);

  useEffect(() => requests.cancel, [requests]);

  return {
    beginCategorySearch: () => {
      categorySearchActiveRef.current = true;
    },
    clear: () => {
      categorySearchActiveRef.current = false;
      requests.cancel();
      setQuery('');
      resetResults();
      setSelectedCategoryId(undefined);
    },
    endCategorySearch: () => {
      if (categorySearchActiveRef.current) requests.cancel();
      categorySearchActiveRef.current = false;
      setSelectedCategoryId(undefined);
    },
    isCategorySearchPending: () => categorySearchActiveRef.current && requests.isPending(),
    query,
    resetResults,
    results,
    resultsDegraded,
    run,
    searchSource,
    searchState,
    selectedCategoryId,
    setQuery,
    setSelectedCategoryId,
  };
}
