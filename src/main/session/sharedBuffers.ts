import type { FacetParamResolver } from '@shoreline/lang';
import type { TextEdit } from './changes/changes';
import { textOf } from './changes/changes';
import { type Moment, playAs, Timeline } from './changes/moments';
import { compose, type Update } from './changes/needs';
import { ownersOf } from './changes/owners';
import type { SlotOwners } from './hostClaims';
import { matchesOrUnder, remapPath } from './sessionPathMaps';

/** What of a buffer plays: its slots, and the source they ran from. */
export interface PlayingBuffer {
    readonly committed: ReadonlyMap<string, string>;
    readonly source: string;
}

/** The playing buffer: whose each edit in it is, and what each update plays. */
export class SharedBuffer {
    private readonly timeline: Timeline;
    /** Every performer who edited it, the latest last. */
    private lately: readonly string[] = [];

    /** `author` made whatever in `text` does not play. */
    constructor(
        public path: string,
        { committed, source }: PlayingBuffer,
        text: string,
        author: string,
        private readonly paramResolver: () => FacetParamResolver | undefined,
    ) {
        const ran = { changes: [], playing: source, taken: [] };
        const { playing } = playAs(ran, committed);
        this.timeline = new Timeline(
            { changes: [], playing, taken: [] },
            paramResolver,
        );
        this.become(text, author);
    }

    get text(): string {
        return textOf(this.timeline.state);
    }

    /**
     * Makes `edits`, each to the text that those before it left. `isControl` if
     * a control that `author` moved wrote them, which takes no one's code.
     */
    edit(edits: readonly TextEdit[], author: string, isControl = false): void {
        const others = this.lately.filter((each) => each !== author);
        if (!isControl) {
            this.lately = [...others, author];
        } else if (others.length === this.lately.length) {
            this.lately = [author, ...others];
        }
        for (const each of edits) {
            this.timeline.write({ ...each, author, isControl });
        }
    }

    /** Takes `text` as what `author` made of it. */
    become(text: string, author: string): void {
        const was = this.text;
        if (was === text) {
            return;
        }
        const most = Math.min(was.length, text.length);
        let start = 0;
        while (start < most && was[start] === text[start]) {
            start++;
        }
        let tail = 0;
        while (
            tail < most - start &&
            was.at(-1 - tail) === text.at(-1 - tail)
        ) {
            tail++;
        }
        const end = was.length - tail;
        this.edit(
            [{ end, start, text: text.slice(start, text.length - tail) }],
            author,
        );
    }

    /** Takes `playing` as what plays. */
    playingIs({ committed }: PlayingBuffer): void {
        this.timeline.playingIs(committed);
    }

    /** Remembers the buffer as it is for an update, until `forget`. */
    mark(): Moment {
        return this.timeline.mark();
    }

    forget(moment: Moment): void {
        this.timeline.close(moment);
    }

    /** What `author`'s update plays, asked for at `moment`. */
    compose(author: string, withNeeds: boolean, moment: Moment): Update {
        return compose(moment.state, author, withNeeds);
    }

    /** The update plays. */
    commit(
        author: string,
        withNeeds: boolean,
        moment: Moment,
        playing: PlayingBuffer,
    ): void {
        this.timeline.land(moment, author, withNeeds);
        this.playingIs(playing);
    }

    /** Who holds each slot and facet that differs from what plays. */
    get owners(): SlotOwners {
        return ownersOf(this.timeline.state, this.lately, this.paramResolver());
    }

    isUnder(path: string): boolean {
        return matchesOrUnder(this.path, path);
    }

    remap(oldPath: string, newPath: string): void {
        this.path = remapPath(this.path, oldPath, newPath);
    }
}
