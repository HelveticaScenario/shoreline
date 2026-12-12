/**
 * A React renderer whose one host element is a grid key: `<Key x y lit />`
 * lights a key, and its `onPress` hears that key go down and up. Grid views
 * are React components over it, so a view's state is React state and a press
 * re-renders what it changed.
 *
 * Everything runs synchronously: `render` commits before it returns, and a
 * press's state updates commit before `key` returns, so the next press, and
 * the next frame, see them.
 */
import type { FC, ReactNode } from 'react';
import { createContext } from 'react';
import Reconciler from 'react-reconciler';
import {
    ConcurrentRoot,
    DefaultEventPriority,
    DiscreteEventPriority,
    NoEventPriority,
} from 'react-reconciler/constants';

import { GRID_COLS, GRID_ROWS } from '../layout';
import { levelOf, type CellKind, type GridCell } from './cells';

/** A key going down or up. */
export interface KeyPress {
    down: boolean;
    /** On the way up: the key was down briefly, and no other key went down
     *  meanwhile. */
    tap: boolean;
}

export interface KeyProps {
    x: number;
    y: number;
    lit: CellKind;
    /** `lit="onset"`: the step's velocity, 0–5. */
    velocity?: number;
    /** Hears the key go down, and go up again if this key is still shown. */
    onPress?: (press: KeyPress) => void;
}

/** A grid key. Of two keys at one place, the later one lights it and hears
 *  its presses. */
export const Key = 'grid-key' as unknown as FC<KeyProps>;

/** The longest press that is a tap, in ms. */
export const TAP_MS = 300;

interface KeyInstance {
    props: KeyProps;
}

interface Container {
    keys: KeyInstance[];
}

let updatePriority: number = NoEventPriority;

const unsupported = (what: string) => () => {
    throw new Error(`A grid view cannot ${what}.`);
};

function remove(list: KeyInstance[], key: KeyInstance): void {
    const at = list.indexOf(key);
    if (at >= 0) list.splice(at, 1);
}

function insertBefore(
    list: KeyInstance[],
    key: KeyInstance,
    before: KeyInstance,
): void {
    remove(list, key);
    list.splice(list.indexOf(before), 0, key);
}

const reconciler = Reconciler({
    afterActiveInstanceBlur() {},
    appendChild: unsupported('put anything inside a key'),
    appendChildToContainer(container: Container, key: KeyInstance) {
        remove(container.keys, key);
        container.keys.push(key);
    },
    appendInitialChild: unsupported('put anything inside a key'),
    beforeActiveInstanceBlur() {},
    cancelTimeout: clearTimeout,
    clearContainer(container: Container) {
        container.keys.length = 0;
    },
    commitTextUpdate() {},
    commitUpdate(
        key: KeyInstance,
        _type: string,
        _old: KeyProps,
        props: KeyProps,
    ) {
        key.props = props;
    },
    createInstance(_type: string, props: KeyProps): KeyInstance {
        return { props };
    },
    createTextInstance: unsupported('show text'),
    detachDeletedInstance() {},
    finalizeInitialChildren: () => false,
    getChildHostContext: (context: null) => context,
    getCurrentUpdatePriority: () => updatePriority,
    getInstanceFromNode: () => null,
    getInstanceFromScope: () => null,
    getPublicInstance: (key: KeyInstance) => key,
    getRootHostContext: () => null,
    HostTransitionContext: createContext(null),
    insertBefore: unsupported('put anything inside a key'),
    insertInContainerBefore(
        container: Container,
        key: KeyInstance,
        before: KeyInstance,
    ) {
        insertBefore(container.keys, key, before);
    },
    isPrimaryRenderer: false,
    maySuspendCommit: () => false,
    noTimeout: -1,
    NotPendingTransition: null,
    preloadInstance: () => true,
    prepareForCommit: () => null,
    preparePortalMount() {},
    prepareScopeUpdate() {},
    removeChild: unsupported('put anything inside a key'),
    removeChildFromContainer(container: Container, key: KeyInstance) {
        remove(container.keys, key);
    },
    requestPostPaintCallback() {},
    resetAfterCommit() {},
    resetFormInstance() {},
    resetTextContent() {},
    resolveEventTimeStamp: () => -1.1,
    resolveEventType: () => null,
    resolveUpdatePriority: () =>
        updatePriority === NoEventPriority
            ? DefaultEventPriority
            : updatePriority,
    scheduleMicrotask: queueMicrotask,
    scheduleTimeout: setTimeout,
    setCurrentUpdatePriority(priority: number) {
        updatePriority = priority;
    },
    shouldAttemptEagerTransition: () => false,
    shouldSetTextContent: () => false,
    startSuspendingCommit() {},
    supportsHydration: false,
    supportsMicrotasks: true,
    supportsMutation: true,
    supportsPersistence: false,
    suspendInstance() {},
    trackSchedulerEvent() {},
    waitForCommitToBeReady: () => null,
} as unknown as Parameters<typeof Reconciler>[0]);

interface Down {
    key: KeyInstance;
    at: number;
    /** Another key went down while this one was down. */
    used: boolean;
}

export interface GridRoot {
    render(element: ReactNode): void;
    /** A key at (x, y) going down or up. */
    key(x: number, y: number, down: boolean): void;
    /** Let go of every key down, as when the grid goes away. */
    releaseAll(): void;
    /** What each key shows, `y * GRID_COLS + x`. */
    cells(): GridCell[];
    /** The level each key is lit at, 0–15. */
    levels(): Uint8Array;
    unmount(): void;
}

export function createGridRoot(now: () => number = Date.now): GridRoot {
    const container: Container = { keys: [] };
    const fail = (error: unknown) => {
        throw error;
    };
    const root = reconciler.createContainer(
        container,
        ConcurrentRoot,
        null,
        false,
        null,
        'grid',
        fail,
        fail,
        fail,
        () => {},
        null,
    );
    const downs = new Map<number, Down>();

    const keyAt = (x: number, y: number) =>
        container.keys.findLast(({ props }) => props.x === x && props.y === y);

    /** Calls `key`'s handler with its updates at a press's priority, and
     *  commits them. */
    const dispatch = (key: KeyInstance, press: KeyPress) => {
        const previous = updatePriority;
        updatePriority = DiscreteEventPriority;
        try {
            reconciler.flushSyncFromReconciler(() =>
                key.props.onPress?.(press),
            );
        } finally {
            updatePriority = previous;
        }
        reconciler.flushSyncWork();
    };

    const up = (index: number) => {
        const down = downs.get(index);
        downs.delete(index);
        if (down && container.keys.includes(down.key)) {
            dispatch(down.key, {
                down: false,
                tap: !down.used && now() - down.at <= TAP_MS,
            });
        }
    };

    return {
        cells() {
            const cells: GridCell[] = Array.from(
                { length: GRID_COLS * GRID_ROWS },
                () => ({ kind: 'off' }),
            );
            for (const { props } of container.keys) {
                cells[props.y * GRID_COLS + props.x] = {
                    kind: props.lit,
                    velocity: props.velocity,
                };
            }
            return cells;
        },
        key(x, y, isDown) {
            const index = y * GRID_COLS + x;
            if (!isDown) {
                up(index);
                return;
            }
            for (const down of downs.values()) {
                down.used = true;
            }
            const key = keyAt(x, y);
            if (!key) {
                downs.delete(index);
                return;
            }
            downs.set(index, { at: now(), key, used: false });
            dispatch(key, { down: true, tap: false });
        },
        levels() {
            return Uint8Array.from(this.cells(), levelOf);
        },
        releaseAll() {
            for (const down of downs.values()) down.used = true;
            for (const index of [...downs.keys()]) up(index);
        },
        render(element) {
            reconciler.updateContainerSync(element, root, null, null);
            reconciler.flushSyncWork();
        },
        unmount() {
            reconciler.updateContainerSync(null, root, null, null);
            reconciler.flushSyncWork();
        },
    };
}
