import { diffEdit, type FacetParamResolver } from '@shoreline/lang';
import type { EditKind } from '../../shared/sessionTypes';
import type { TextEdit } from './changes/changes';
import { textOf } from './changes/changes';
import { type Moment, Timeline } from './changes/moments';
import { type HeldPart, heldParts, movedParts } from './changes/owners';
import type { SlotOwners } from './hostClaims';
import { matchesOrUnder, remapPath } from './sessionPathMaps';

/**
 * A buffer that plays or that an update waits for: whose each edit in it is,
 * and what each update plays.
 */
export class SharedBuffer {
    private readonly timeline: Timeline;
    /** Every performer who edited it, the latest last. */
    private lately: readonly string[] = [];
    /** Who held what when `owners` was last read, where it is since. */
    private held: readonly HeldPart[] = [];

    constructor(
        public path: string,
        playing: string,
        private readonly paramResolver: () => FacetParamResolver | undefined,
    ) {
        this.timeline = new Timeline(
            { changes: [], playing, taken: [] },
            paramResolver,
        );
    }

    get text(): string {
        return textOf(this.timeline.state);
    }

    /** What plays, laid out as the text is. */
    get playing(): string {
        return this.timeline.state.playing;
    }

    /**
     * Makes `edits`, each to the text that those before it left. Those that a
     * control wrote and those that formatting made take no one's code.
     */
    edit(
        edits: readonly TextEdit[],
        author: string,
        kind: EditKind = 'typing',
    ): void {
        const others = this.lately.filter((each) => each !== author);
        if (kind !== 'control' && kind !== 'format') {
            this.lately = [...others, author];
        } else if (others.length === this.lately.length) {
            this.lately = [author, ...others];
        }
        const isLayout = kind === 'format';
        const written = (isLayout ? this.asOne(edits) : edits).map((each) => ({
            ...each,
            author,
            kind,
        }));
        const made = this.timeline.writeAll(written);
        for (const each of isLayout ? edits : made) {
            this.held = movedParts(this.held, each);
        }
    }

    /** What `edits` do in turn, as one edit. */
    private asOne(edits: readonly TextEdit[]): TextEdit[] {
        const after = edits.reduce(
            (text, { end, start, text: added }) =>
                text.slice(0, start) + added + text.slice(end),
            this.text,
        );
        const made = diffEdit(this.text, after);
        return made ? [made] : [];
    }

    /** Takes `text` as what `author` made of it, by an edit of `kind`. */
    become(text: string, author: string, kind: EditKind): void {
        const made = diffEdit(this.text, text);
        if (made) {
            this.edit([made], author, kind);
        }
    }

    /** Takes `playing` as what plays, or null if none of the buffer does. */
    playingIs(playing: string | null): void {
        if (playing === null) {
            this.timeline.stop();
        } else {
            this.timeline.playingIs(playing);
        }
    }

    /** Whether an update of it waits. */
    get isAwaited(): boolean {
        return this.timeline.hasOpen;
    }

    /** Remembers the buffer as it is for an update, until `forget`. */
    mark(): Moment {
        return this.timeline.mark();
    }

    forget(moment: Moment): void {
        this.timeline.close(moment);
    }

    /** The update that `author` asked for at `moment` plays as `playing`. */
    commit(
        author: string,
        withNeeds: boolean,
        moment: Moment,
        playing: string,
    ): void {
        this.timeline.land(moment, author, withNeeds, playing);
    }

    /** Whether it is remembered as it was before an update that waits. */
    get isKept(): boolean {
        return this.timeline.isKept;
    }

    /** Remembers the buffer before an update plays, in case it is cancelled. */
    keep(): void {
        this.timeline.keep();
    }

    letGo(): void {
        this.timeline.letGo();
    }

    /**
     * Makes pending again what the cancelled update played. `playing` is what
     * plays instead, or null if none of the buffer does.
     */
    putBack(playing: string | null): void {
        this.timeline.putBack(playing);
    }

    /** Who holds each slot and facet that differs from what plays. */
    get owners(): SlotOwners {
        this.held = heldParts(
            this.timeline.state,
            this.lately,
            this.paramResolver(),
            this.held,
        );
        return new Map(
            this.held.flatMap(({ ids, owner }) =>
                ids.map((id) => [id, owner] as const),
            ),
        );
    }

    isUnder(path: string): boolean {
        return matchesOrUnder(this.path, path);
    }

    remap(oldPath: string, newPath: string): void {
        this.path = remapPath(this.path, oldPath, newPath);
    }
}
