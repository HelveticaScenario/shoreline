import { useSyncExternalStore } from 'react';
import type { ModuleSchema } from '@modular/core';
import electronAPI from '../electronAPI';

const EMPTY_SCHEMAS: readonly ModuleSchema[] = [];

let cachedSchemas: readonly ModuleSchema[] = EMPTY_SCHEMAS;
let loadStarted = false;
const listeners = new Set<() => void>();

function ensureLoaded(): void {
    if (loadStarted) {
        return;
    }
    loadStarted = true;
    void electronAPI
        .getSchemas()
        .then((list) => {
            cachedSchemas = list;
            for (const listener of listeners) {
                listener();
            }
        })
        .catch(() => {
            loadStarted = false;
        });
}

function subscribe(listener: () => void): () => void {
    ensureLoaded();
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function getSnapshot(): readonly ModuleSchema[] {
    return cachedSchemas;
}

/** Shared, lazily-cached Rust module schemas in the renderer. */
export function useModuleSchemas(): readonly ModuleSchema[] {
    return useSyncExternalStore(subscribe, getSnapshot);
}
