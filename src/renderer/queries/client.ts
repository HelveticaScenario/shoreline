import { notifyManager, QueryCache, QueryClient } from '@tanstack/react-query';

// Readers render within the event that changed the cache. React puts an input
// back to its last rendered value when its event ends, so a later render would
// rewrite what was just typed and send the caret to the end.
notifyManager.setScheduler((notify) => notify());

/**
 * The renderer's cache of what it reads from main. Reads cross IPC, never the
 * network, so they run while the machine is offline, and a failed one is not
 * retried at once.
 */
export const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            networkMode: 'always',
            refetchOnWindowFocus: false,
            retry: false,
        },
    },
    queryCache: new QueryCache({
        onError: (error, query) =>
            console.error(`Failed to read ${query.queryHash}:`, error),
    }),
});
