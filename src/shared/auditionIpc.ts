import type { AuditionReturnSource } from './auditionTypes';

/** The channels of auditioning history nodes. */
export const AUDITION_CHANNELS = {
    AUDITION_RETURN: 'modular:audition:return',
} as const;

export interface AuditionIPCHandlers {
    /** What Back to buffer plays, or null when no audition holds a return point. */
    [AUDITION_CHANNELS.AUDITION_RETURN]: () => Promise<AuditionReturnSource | null>;
}
