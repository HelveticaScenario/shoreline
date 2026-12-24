import {
    diffSlotFacets,
    makeFacetId,
    type FacetParamResolver,
} from '@shoreline/lang';
import { changeBetween, settleEdit } from '../../structure/settle';
import {
    type Moment,
    SharedPatch,
    type Update,
} from '../../structure/sharedPatch';
import { parses } from '../../structure/typing';
import type { SlotOwners } from './hostClaims';
import { parseTree } from './hostSlotTree';
import { matchesOrUnder, remapPath } from './sessionPathMaps';

/** The buffer at one moment, for an update asked for then. */
export interface BufferMoment extends Moment {
    /** Who left the text unable to parse, and on which 1-based line. */
    readonly broken: { readonly author: string; readonly line: number } | null;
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
    /** Holds the text completed as an editor would, where it does not parse. */
    private readonly patch: SharedPatch;
    private lastAuthor: string;
    /** Who left the text unable to parse, until it parses again. */
    private breaker: string | null = null;
    private owners: SlotOwners = new Map();

    /** `author` made whatever in `text` does not play. */
    constructor(
        public path: string,
        playing: PlayingBuffer,
        private written: string,
        author: string,
        private readonly paramResolver: () => FacetParamResolver | undefined,
    ) {
        this.patch = new SharedPatch(statementsOf(playing), written, author);
        this.lastAuthor = author;
    }

    get text(): string {
        return this.written;
    }

    edit(text: string, author: string): void {
        const isWhole = parses(text);
        this.breaker = isWhole ? null : (this.breaker ?? author);
        const completed = isWhole ? text : this.complete(text, author);
        this.patch.edit(completed ?? text, author);
        this.written = text;
        this.lastAuthor = author;
    }

    /**
     * `text` as an editor leaves it so that it parses: with what is missing, or
     * without an edit no patch could take. Null if neither parses.
     */
    private complete(text: string, author: string): string | null {
        const before = this.patch.source;
        const change = changeBetween(this.written, text);
        const added = changeBetween(this.written, before);
        const growth = before.length - this.written.length;
        // An edit goes before or after what completes the text. Where it could
        // be either, whoever left the text broken writes on before it.
        const shifts = [
            ...(change.to <= added.from ? [0] : []),
            ...(change.from >= added.to ? [growth] : []),
        ];
        if (author !== this.lastAuthor) {
            shifts.reverse();
        }
        for (const shift of shifts) {
            const from = change.from + shift;
            const to = change.to + shift;
            const { isRefused, text: completed } = settleEdit({
                after: before.slice(0, from) + change.text + before.slice(to),
                before,
                carets: [],
                changes: [{ from, text: change.text, to }],
            });
            if (!isRefused && parses(completed)) {
                return completed;
            }
        }
        return shifts.length > 0 && parses(before) ? before : null;
    }

    /** Takes `playing` as what plays. */
    playingIs(playing: PlayingBuffer): void {
        this.patch.playingIs(statementsOf(playing));
    }

    get now(): BufferMoment {
        const { breaker, patch, written } = this;
        const at = changeBetween(written, patch.source).from;
        const line = written.slice(0, at).split('\n').length;
        const broken = breaker === null ? null : { author: breaker, line };
        return { ...patch.now, broken };
    }

    /**
     * What `author`'s update plays. Text that does not parse stops whoever
     * left it so, and those whose update brings in their edits.
     */
    compose(author: string, withNeeds: boolean, moment: BufferMoment): Update {
        const update = this.patch.compose(author, withNeeds, moment);
        const { broken } = moment;
        const isPlayed =
            broken?.author === author ||
            (withNeeds &&
                update.needs.some((need) => need.author === broken?.author));
        if (!broken || !isPlayed || update.problems.length > 0) {
            return update;
        }
        const problems = [{ ...broken, name: null }];
        return { ...update, problems, source: null, tree: null };
    }

    commit({ tree }: Update, playing: PlayingBuffer): void {
        if (tree) {
            this.patch.commit(tree, statementsOf(playing));
        }
    }

    /**
     * The edit that completes the text after edits that met in it, and whose
     * it is, or null if it is complete or nothing completes it.
     */
    mend(): {
        author: string;
        end: number;
        start: number;
        text: string;
    } | null {
        const { patch, written } = this;
        const author = this.breaker ?? this.lastAuthor;
        if (patch.source === written) {
            return null;
        }
        const { from, text, to } = changeBetween(written, patch.source);
        return { author, end: to, start: from, text };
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
