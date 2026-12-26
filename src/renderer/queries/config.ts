import { queryOptions, useQuery } from '@tanstack/react-query';
import type { AppConfig } from '../../shared/ipcTypes';
import electronAPI from '../electronAPI';
import { queryClient } from './client';

/** The config file, read once. `watchConfig` keeps it current from then on. */
export const configQuery = queryOptions({
    queryFn: () => electronAPI.config.read(),
    queryKey: ['config'],
    staleTime: Infinity,
});

const UNREAD_CONFIG: AppConfig = {};

/** Follows every change to the config file, hand edits included. */
export function watchConfig(): void {
    electronAPI.config.onChange((config) => {
        // A first read still in flight may hold the file as it was before
        // this change, so its reply must not land on top.
        void queryClient.cancelQueries({ queryKey: configQuery.queryKey });
        queryClient.setQueryData(configQuery.queryKey, config);
    });
}

/** The config file and whether it has been read; it is empty until then. */
export function useConfig(): { config: AppConfig; loaded: boolean } {
    const { data } = useQuery(configQuery);
    return { config: data ?? UNREAD_CONFIG, loaded: data !== undefined };
}

/**
 * Merges `partial` into the config and saves it. Only the changed fields are
 * written, so a copy that has not yet caught up with another edit never writes
 * that edit back over. Before the first read the cache is left alone, since
 * `partial` alone would pass for the whole file.
 */
export function changeConfig(partial: Partial<AppConfig>): void {
    queryClient.setQueryData(
        configQuery.queryKey,
        (config) => config && { ...config, ...partial },
    );
    electronAPI.config.write(partial).catch(console.error);
}
