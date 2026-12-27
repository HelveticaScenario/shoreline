import { useQuery } from '@tanstack/react-query';
import electronAPI from '../electronAPI';

/**
 * The audio callback's load, read every second. The last reading goes with the
 * component that shows it, so the next one to mount never starts on an old one.
 */
export function useEngineHealth() {
    return useQuery({
        gcTime: 0,
        queryFn: () => electronAPI.synthesizer.getHealth(),
        queryKey: ['engine', 'health'],
        refetchInterval: 1000,
    });
}

/** Each module's timings, read every second while `enabled` and dropped like
 *  {@link useEngineHealth}'s. */
export function useModuleTimings(enabled: boolean) {
    return useQuery({
        enabled,
        gcTime: 0,
        queryFn: () => electronAPI.synthesizer.getModuleProfile(),
        queryKey: ['engine', 'moduleProfile'],
        refetchInterval: 1000,
    });
}

/** The device, sample rate and buffer size the engine runs with, read each
 *  time `enabled` turns on. */
export function useAudioState(enabled: boolean) {
    return useQuery({
        enabled,
        queryFn: () => electronAPI.audio.getCurrentState(),
        queryKey: ['audio', 'state'],
    });
}

/** Whether the audio thread has crashed. A failed read keeps the last answer. */
export function useAudioPanicked() {
    return useQuery({
        queryFn: () => electronAPI.synthesizer.isAudioThreadPanicked(),
        queryKey: ['engine', 'panicked'],
        refetchInterval: 500,
    });
}

/** The folder the engine writes panic logs to, which never changes. */
export function usePanicLogDir() {
    return useQuery({
        queryFn: () => electronAPI.synthesizer.panicLogDir(),
        queryKey: ['engine', 'panicLogDir'],
        staleTime: Infinity,
    });
}
