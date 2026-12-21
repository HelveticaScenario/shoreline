import type { QueuedTrigger } from '@modular/core';
import type {
    SessionClockState,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';

/** The `run` command for a committed merge. */
export function buildRunCommand(fields: {
    atBar: number | undefined;
    bufferPath: string;
    clock: SessionClockState;
    senderId: string;
    seq: number;
    source: string;
    trigger: QueuedTrigger;
}): SessionPlaybackCommand {
    return {
        atBar: fields.atBar,
        bufferPath: fields.bufferPath,
        clock: { ...fields.clock },
        kind: 'run',
        senderId: fields.senderId,
        seq: fields.seq,
        source: fields.source,
        trigger: fields.trigger,
    };
}
