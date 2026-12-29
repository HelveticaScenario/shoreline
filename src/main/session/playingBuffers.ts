import type { FacetParamResolver } from '@shoreline/lang';
import type { TextEdit } from './changes/changes';
import type { Moment } from './changes/moments';
import type { DocTextMutation } from './docTextMutation';
import type { PlayingState } from './playingState';
import { SharedBuffer } from './sharedBuffers';

/** What a change to a buffer did, each edit to the text the last one left. */
function editsOf(delta: DocTextMutation['delta']): TextEdit[] {
    const edits: TextEdit[] = [];
    let at = 0;
    for (const { delete: deleted = 0, insert, retain = 0 } of delta) {
        at += retain;
        const text = typeof insert === 'string' ? insert : '';
        const last = edits.at(-1);
        if (last && last.start + last.text.length === at && retain === 0) {
            edits[edits.length - 1] = {
                end: last.end + deleted,
                start: last.start,
                text: last.text + text,
            };
        } else if (text !== '' || deleted > 0) {
            edits.push({ end: at + deleted, start: at, text });
        }
        at += text.length;
    }
    return edits;
}

/**
 * Whose each edit is over what one `PlayingState` plays, in the buffer that
 * plays and in those that an update waits for.
 */
export class PlayingBuffers {
    private buffers: SharedBuffer[] = [];

    constructor(
        readonly state: PlayingState,
        /** The host's own peer id, whose an edit is that no performer made. */
        private readonly hostId: () => string,
        private readonly paramResolver: () => FacetParamResolver | undefined,
    ) {}

    /** The same buffers over `state`, to go their own way, and each awaited moment in them. */
    fork(state: PlayingState): {
        readonly buffers: PlayingBuffers;
        readonly moments: Map<Moment, Moment>;
    } {
        const buffers = new PlayingBuffers(
            state,
            this.hostId,
            this.paramResolver,
        );
        const forks = this.buffers.map((buffer) => buffer.fork());
        buffers.buffers = forks.map(({ buffer }) => buffer);
        return {
            buffers,
            moments: new Map(forks.flatMap(({ moments }) => [...moments])),
        };
    }

    /** Makes an edit in its buffer, and returns that if it plays or is awaited. */
    edit({
        author,
        beforeText,
        delta,
        filePath,
        kind,
    }: DocTextMutation): SharedBuffer | null {
        const buffer = this.at(filePath, beforeText);
        buffer?.edit(editsOf(delta), author ?? this.hostId(), kind);
        this.layOut(buffer);
        return buffer;
    }

    /**
     * The buffer at `path` brought to `text`, which `author` made of it, if it
     * plays or is awaited.
     */
    at(
        path: string,
        text: string,
        author = this.hostId(),
    ): SharedBuffer | null {
        const playing = this.state.sourceOf(path);
        const known = this.buffers.find((each) => each.path === path);
        if (known) {
            known.playingIs(playing);
            known.become(text, author, 'typing');
            return known;
        }
        if (playing === null) {
            return null;
        }
        // It can differ only in its layout from what played before the session.
        const buffer = this.track(path, playing);
        buffer.become(text, author, 'format');
        this.layOut(buffer);
        return buffer;
    }

    /** Has what plays laid out as `buffer` is. */
    private layOut(buffer: SharedBuffer | null): void {
        if (buffer) {
            this.state.become(buffer.path, buffer.playing);
        }
    }

    private track(path: string, playing: string): SharedBuffer {
        const buffer = new SharedBuffer(path, playing, this.paramResolver);
        this.buffers.push(buffer);
        return buffer;
    }

    /** Remembers the buffer at `path` as it reads `text`, until `forget`. */
    mark(path: string, text: string): Moment {
        return (this.at(path, text) ?? this.track(path, text)).mark();
    }

    forget(moment: Moment): void {
        this.buffers.forEach((buffer) => buffer.forget(moment));
        this.dropIdle();
    }

    /**
     * What `author` asked for at `moment` plays: the edits in it, as they were
     * then, stop being pending.
     */
    land(author: string, withNeeds: boolean, moment: Moment): void {
        for (const buffer of this.buffers) {
            const playing = this.state.sourceOf(buffer.path);
            if (playing === null) {
                buffer.playingIs(null);
            } else {
                buffer.commit(author, withNeeds, moment, playing);
                this.layOut(buffer);
            }
        }
        this.dropIdle();
    }

    /** Forgets the buffers that neither play nor are awaited. */
    private dropIdle(): void {
        this.buffers = this.buffers.filter(
            ({ isAwaited, path }) => isAwaited || this.state.isPlaying(path),
        );
    }

    clear(): void {
        this.buffers = [];
    }

    deletePath(path: string): void {
        this.buffers = this.buffers.filter((buffer) => !buffer.isUnder(path));
    }

    remapPath(oldPath: string, newPath: string): void {
        this.buffers.forEach((buffer) => buffer.remap(oldPath, newPath));
    }
}
