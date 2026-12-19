import type {
    SessionClockState,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import { barAtHostMs, hostMsAtBar } from './clockSync';

/** The most commands after the landed one a joining peer is sent. */
export const MAX_PENDING_PLAYBACK = 64;

/** The host time `command` lands at; minus infinity once it is committed. */
function landingMs(command: SessionPlaybackCommand): number {
    if (command.kind !== 'run' || command.atBar === undefined) {
        return -Infinity;
    }
    return hostMsAtBar(command.clock, command.atBar);
}

/**
 * The playback commands peers apply in order: the latest one that has landed
 * and every command committed after it, the first of which still waits for
 * its bar. Each waiting run lands on its own bar, so a peer joining while
 * some wait applies them all, in order, to converge on what the others play.
 * A stop or a transport restart replaces every earlier command.
 */
export class RunTimeline {
    private commands: SessionPlaybackCommand[] = [];

    latest(): SessionPlaybackCommand | null {
        return this.commands.at(-1) ?? null;
    }

    record(command: SessionPlaybackCommand, now: number): void {
        const previous = this.commands.at(-1);
        if (
            command.kind === 'stop' ||
            previous === undefined ||
            previous.clock.restartEpoch !== command.clock.restartEpoch
        ) {
            this.commands = [command];
            return;
        }
        this.commands.push(command);
        this.prune(now);
    }

    clear(): void {
        this.commands = [];
    }

    /** Replaces each command with `revise(command)`; null drops it. */
    revise(
        revise: (
            command: SessionPlaybackCommand,
        ) => SessionPlaybackCommand | null,
    ): void {
        this.commands = this.commands.flatMap((command) => {
            const revised = revise(command);
            return revised === null ? [] : [revised];
        });
    }

    /** The bar the last run still waiting at `now` lands on, if any waits. */
    latestUnlandedAtBar(now: number): number | undefined {
        let latest: number | undefined;
        for (const command of this.commands) {
            if (
                command.kind === 'run' &&
                command.atBar !== undefined &&
                landingMs(command) > now
            ) {
                latest = Math.max(latest ?? command.atBar, command.atBar);
            }
        }
        return latest;
    }

    /**
     * What a peer joining at `now` with `clock` applies, in order: each run
     * that has landed gets its `atBar` in `clock`'s bars, which a transport
     * reset since the run restarted from 0.
     */
    joinState(
        clock: SessionClockState,
        now: number,
    ): {
        lastPlayback: SessionPlaybackCommand | null;
        pendingPlayback: SessionPlaybackCommand[];
    } {
        this.prune(now);
        const inClock = (
            command: SessionPlaybackCommand,
        ): SessionPlaybackCommand => {
            const landed = landingMs(command);
            if (
                command.kind !== 'run' ||
                landed === -Infinity ||
                landed > now
            ) {
                return command;
            }
            return {
                ...command,
                atBar: barAtHostMs(clock, landed),
                clock: { ...clock },
            };
        };
        // The landed command stays first however many wait: each command
        // carries its buffer's whole source, so leaving out waiting commands
        // only lands their changes with a later one.
        const [first, ...rest] = this.commands.map(inClock);
        return {
            lastPlayback: first ?? null,
            pendingPlayback: rest.slice(-MAX_PENDING_PLAYBACK),
        };
    }

    private prune(now: number): void {
        const firstWaiting = this.commands.findIndex(
            (command) => landingMs(command) > now,
        );
        const keepFrom =
            firstWaiting === -1
                ? this.commands.length - 1
                : Math.max(0, firstWaiting - 1);
        this.commands = this.commands.slice(Math.max(0, keepFrom));
    }
}
