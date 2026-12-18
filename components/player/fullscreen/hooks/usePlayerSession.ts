// THE SESSION HOOK — slice 1: transition and load stage (step 5b).
//
// One owner for the loading stage and the load fence. Before this slice the
// screen kept three flags (`resolving`, `recovering`, `startingPlayback`) as
// `useState` and fenced every load result with two refs (`loadGenRef`,
// `loadBusyRef`). Both now live here:
//
//   - `revision` is the machine's request number (`lib/player/session/machine`).
//     `beginLoad` bumps it through `LOAD_REQUESTED` and marks a load in flight.
//     `getRevision()` reads it at once, so an `await` in `load()` still checks
//     its own generation exactly like the old ref did.
//   - `resolving`, `recovering`, `startingPlayback` are the same three stage
//     flags the screen and `PlayerScene` already read by those names.
//
// SLICE 1 ONLY. Error, sources, playback state and the playhead still live in
// `PlayerScreen`. Later slices move them into the machine.

import { useCallback, useReducer, useRef } from 'react';
import {
  loadRequested,
  type AudioLanguage,
  type SessionAction,
} from '@/lib/player/session/actions';
import { initialState, reduce, type SessionState } from '@/lib/player/session/machine';

export interface PlayerSessionInit {
  animeId: number;
  ep: number;
  audio: AudioLanguage;
}

interface SessionStore {
  machine: SessionState;
  loadBusy: boolean;
  resolving: boolean;
  recovering: boolean;
  startingPlayback: boolean;
}

type StoreAction =
  | { kind: 'machine'; action: SessionAction }
  | { kind: 'resolving'; value: boolean }
  | { kind: 'recovering'; value: boolean }
  | { kind: 'startingPlayback'; value: boolean }
  | { kind: 'beginLoad'; at: number }
  | { kind: 'endLoad'; revision: number | null };

function initialStore(init: PlayerSessionInit): SessionStore {
  return {
    machine: initialState(init),
    loadBusy: false,
    // The screen starts with the resolve stage up, as it always has.
    resolving: true,
    recovering: false,
    startingPlayback: false,
  };
}

function storeReducer(store: SessionStore, action: StoreAction): SessionStore {
  switch (action.kind) {
    case 'machine': {
      const machine = reduce(store.machine, action.action);
      return machine === store.machine ? store : { ...store, machine };
    }
    case 'resolving':
      return store.resolving === action.value ? store : { ...store, resolving: action.value };
    case 'recovering':
      return store.recovering === action.value ? store : { ...store, recovering: action.value };
    case 'startingPlayback':
      return store.startingPlayback === action.value
        ? store
        : { ...store, startingPlayback: action.value };
    case 'beginLoad': {
      const machine = reduce(store.machine, loadRequested({ at: action.at }));
      return { ...store, machine, loadBusy: true };
    }
    case 'endLoad':
      if (action.revision != null && action.revision !== store.machine.revision) return store;
      return store.loadBusy ? { ...store, loadBusy: false } : store;
  }
}

export function usePlayerSession(init: PlayerSessionInit) {
  const [store, dispatch] = useReducer(storeReducer, init, initialStore);
  // The same store, readable at once inside async callbacks. `send` updates
  // this before React renders, so `beginLoad` can return the new number in the
  // same tick, exactly like `++loadGenRef.current`.
  const storeRef = useRef(store);
  storeRef.current = store;

  const send = useCallback((action: StoreAction) => {
    const next = storeReducer(storeRef.current, action);
    if (next === storeRef.current) return;
    storeRef.current = next;
    dispatch(action);
  }, []);

  const beginLoad = useCallback((): number => {
    send({ kind: 'beginLoad', at: Date.now() });
    return storeRef.current.machine.revision;
  }, [send]);

  /** Clear the load-in-flight flag. With a number, only if it is still the current load. */
  const endLoad = useCallback(
    (revision?: number): void => {
      send({ kind: 'endLoad', revision: revision ?? null });
    },
    [send]
  );

  const getRevision = useCallback((): number => storeRef.current.machine.revision, []);
  const isLoadBusy = useCallback((): boolean => storeRef.current.loadBusy, []);

  const setResolving = useCallback(
    (value: boolean) => send({ kind: 'resolving', value }),
    [send]
  );
  const setRecovering = useCallback(
    (value: boolean) => send({ kind: 'recovering', value }),
    [send]
  );
  const setStartingPlayback = useCallback(
    (value: boolean) => send({ kind: 'startingPlayback', value }),
    [send]
  );

  return {
    resolving: store.resolving,
    recovering: store.recovering,
    startingPlayback: store.startingPlayback,
    setResolving,
    setRecovering,
    setStartingPlayback,
    beginLoad,
    endLoad,
    getRevision,
    isLoadBusy,
  };
}
