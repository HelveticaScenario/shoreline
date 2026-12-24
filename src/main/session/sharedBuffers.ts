import {
    diffSlotFacets,
    makeFacetId,
    type FacetParamResolver,
} from '@shoreline/lang';
import type { TextEdit } from '../../structure/marks';
import { type Broken, ReadableText } from '../../structure/readable';
import {
    type Moment,
    SharedPatch,
    type Update,
} from '../../structure/sharedPatch';
import type { SlotOwners } from './hostClaims';
import { parseTree } from './hostSlotTree';
import { matchesOrUnder, remapPath } from './sessionPathMaps';

/** The buffer at one moment, for an update asked for then. */
export interface BufferMoment extends Moment {
    readonly broken: readonly Broken[];
}

/** What of a buffer plays: its slots, and the source they ran from. */
export interface PlayingBuffer {
    readonly committed: ReadonlyMap<string, string>;
    readonly source: string;
}

/**
 * The playing buffer as an edited tree, which tells whose each edit in it is
 * and what each performer's update plays.
 */
export class SharedBuffer {
    /** Holds what the text reads as, so that it always parses. */
    private readonly patch: SharedPatch;
    private readonly shown: ReadableText;
    private owners: SlotOwners = new Map();

    /** `author` made whatever in `text` does not play. */
    constructor(
        public path: string,
        playing: PlayingBuffer,
        text: string,
        author: string,
        private readonly paramResolver: () => FacetParamResolver | undefined,
    ) {
        this.shown = new ReadableText(text, author);
        this.patch = new SharedPatch(statementsOf(playing), text, author);
    }

    get text(): string {
        return this.shown.text;
    }

    edit(text: string, author: string): void {
        this.shown.edit(text, author);
        this.patch.edit(this.shown.readable, author);
    }

    /** Takes `playing` as what plays. */
    playingIs(playing: PlayingBuffer): void {
        this.patch.playingIs(statementsOf(playing));
    }

    get now(): BufferMoment {
        return { ...this.patch.now, broken: this.shown.broken };
    }

    /**
     * What `author`'s update plays. Text that does not parse stops whoever
     * wrote in it, and those whose update brings in the code it is in.
     */
    compose(author: string, withNeeds: boolean, moment: BufferMoment): Update {
        const update = this.patch.compose(author, withNeeds, moment);
        const played = moment.broken.filter(
            ({ author: whose, span: { end, start } }) =>
                whose === author ||
                (withNeeds &&
                    update.needed.some(
                        ({ span }) => span.start <= end && start <= span.end,
                    )),
        );
        if (played.length === 0 || update.problems.length > 0) {
            return update;
        }
        const problems = played.map(({ author: whose, line }) => ({
            author: whose,
            line,
            name: null,
        }));
        return { ...update, problems, source: null, tree: null };
    }

    commit({ tree }: Update, playing: PlayingBuffer): void {
        if (tree) {
            this.patch.commit(tree, statementsOf(playing));
        }
    }

    /** The edit that completes text which only lacks an ending, if any does. */
    get completion(): { author: string; edit: TextEdit } | null {
        return this.shown.completion;
    }

    /**
     * Who holds each slot and facet that differs from what plays. While a
     * statement does not parse, what it holds stays with whoever held it.
     */
    ownersNow({ committed }: PlayingBuffer): SlotOwners {
        const { slots, byId } = this.patch.text.tree;
        const owners = new Map<string, string>();
        const own = (id: string, owner: string | null) => {
            if (owner !== null) {
                owners.set(id, owner);
            }
        };
        const keep = (slotId: string) => {
            for (const [id, owner] of this.owners) {
                if (id === slotId || id.startsWith(`${slotId}::`)) {
                    owners.set(id, owner);
                }
            }
        };
        for (const slot of slots) {
            const { id, kind, sourceText, span } = slot;
            const statement = committed.get(id);
            if (slot.broken) {
                keep(id);
            } else if (statement === undefined) {
                if (kind !== 'type') {
                    own(id, this.patch.ownerOf({ live: span, played: null }));
                }
            } else if (statement !== sourceText) {
                for (const facet of diffSlotFacets(
                    statement,
                    sourceText,
                    id,
                    span.start,
                    this.paramResolver(),
                )) {
                    const played = facet.committedSpan && {
                        span: facet.committedSpan,
                        statement,
                    };
                    const live = facet.kind === 'removed' ? null : facet.span;
                    own(facet.facetId, this.patch.ownerOf({ live, played }));
                }
            }
        }
        for (const [id, statement] of committed) {
            if (!byId.has(id)) {
                const span = { end: statement.length, start: 0 };
                own(
                    makeFacetId(id, 'delete'),
                    this.patch.ownerOf({
                        live: null,
                        played: { span, statement },
                    }),
                );
            }
        }
        this.owners = owners;
        return owners;
    }

    isUnder(path: string): boolean {
        return matchesOrUnder(this.path, path);
    }

    remap(oldPath: string, newPath: string): void {
        this.path = remapPath(this.path, oldPath, newPath);
    }
}

/** Every statement that plays, types included, in the order they ran. */
function statementsOf({ committed, source }: PlayingBuffer): string[] {
    const { byId, slots } = parseTree(source);
    const added = [...committed].filter(([id]) => !byId.has(id));
    return [
        ...slots.flatMap(({ id, kind, sourceText }) =>
            kind === 'type' ? [sourceText] : (committed.get(id) ?? []),
        ),
        ...added.map(([, sourceText]) => sourceText),
    ];
}
