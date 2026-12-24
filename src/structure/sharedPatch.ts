import type { Claim } from './claims';
import type { Span } from './parser';
import { isLive, linesOf } from './print';
import { declaringWords } from './naming';
import { Replica } from './replica';
import { readStatements, type Written } from './statements';
import { keyOf, playedKeyOf, type Syntax } from './syntax';
import { composeRun } from './run';
import type { Node, Tree } from './tree';

/** How a statement starts that would carry on the one before it. */
const CARRIES_ON = /^[([`+\-*/.,]/;

/** Someone else's claim that an update makes no sense without. */
export interface Need {
    readonly author: string;
    /** The statement it is on, by its name or as it starts. */
    readonly what: string;
}

export interface Update {
    /** What the update plays, or null if it cannot as asked. */
    readonly source: string | null;
    /** What stops it, in code it plays, in the order of the text. */
    readonly problems: readonly {
        readonly author: string;
        /** The 1-based line it is on, if it is in the text. */
        readonly line: number | null;
        /** The name that nothing declares any more, or null for a hole. */
        readonly name: string | null;
    }[];
    readonly needs: readonly Need[];
    /** Where in the text the needed code is, and whose it is. */
    readonly needed: readonly {
        readonly author: string;
        readonly span: Span;
    }[];
    readonly tree: Tree | null;
}

/** The shared text at one moment, for an update asked for then. */
export interface Moment {
    readonly tree: Tree;
    readonly written: Written;
}

/** Where a piece of a statement is: in the shared text, as it plays, or both. */
export interface Whereabouts {
    readonly live: Span | null;
    readonly played: { readonly statement: string; readonly span: Span } | null;
}

/**
 * A patch that several performers write in one text, and what of it plays.
 * It tells whose each edit is and what an update of theirs plays, as they
 * wrote it. The text can be anything: whatever does not parse in it stops only
 * the updates of whoever wrote it.
 */
export class SharedPatch {
    private readonly replica = new Replica('text', '');
    private live: Written;
    /** The statements that play, as they were written. */
    private played: readonly Written[] = [];
    private known: readonly Claim[] | null = null;
    private places: ReadonlyMap<string, Span> | null = null;

    /** `author` wrote what is in `source` and not in `playing`. */
    constructor(playing: readonly string[], source: string, author: string) {
        this.live = readStatements(source);
        this.played = playing.map(readStatements);
        this.replica.become(joinedPatch(this.played), author);
        this.replica.commit(this.replica.live);
        this.replica.become(this.live.patch, author);
        this.settle();
    }

    get source(): string {
        return this.live.source;
    }

    get text(): Written {
        return this.live;
    }

    /** Takes `source` as the text after an edit by `author`. */
    edit(source: string, author: string): void {
        if (source !== this.live.source) {
            this.live = readStatements(source);
            this.replica.become(this.live.patch, author);
            this.settle();
        }
    }

    /**
     * Takes `statements` as what plays, after a control was moved: that is
     * heard at once, so it waits for no update.
     */
    playingIs(statements: readonly string[]): void {
        const isSame =
            statements.length === this.played.length &&
            statements.every((text, i) => text === this.played[i].source);
        if (!isSame) {
            this.played = statements.map(readStatements);
            this.replica.playAs(joinedPatch(this.played));
            this.settle();
        }
    }

    get now(): Moment {
        return { tree: this.replica.live, written: this.live };
    }

    /** What an update that `author` asked for at `moment` plays. */
    compose(
        author: string,
        withNeeds: boolean,
        moment: Moment = this.now,
    ): Update {
        const { tree: live, written } = moment;
        const { needs, problems, tree } = composeRun(
            live,
            this.replica.played,
            author,
            withNeeds,
        );
        const spans = new Map<string, Span>();
        pair(live.root, written.patch, written.spans, spans);
        return {
            needed: needs.flatMap(({ author: whose, node }) => {
                const span = spans.get(node);
                return span ? [{ author: whose, span }] : [];
            }),
            needs: unique(
                needs.map((claim) => ({
                    author: claim.author,
                    what: this.statementAround(live, claim.node),
                })),
            ),
            problems: unique(
                problems.map((problem) => {
                    const at = spans.get(problem.node)?.start;
                    return {
                        author: problem.author,
                        line:
                            at === undefined
                                ? null
                                : written.source.slice(0, at).split('\n')
                                      .length,
                        name: problem.name,
                    };
                }),
            ).sort((a, b) => (a.line ?? 0) - (b.line ?? 0)),
            source: tree && this.write(tree, written),
            tree,
        };
    }

    /** Makes an update play, after which `statements` play. */
    commit(tree: Tree, statements: readonly string[]): void {
        this.replica.commit(tree);
        this.played = [];
        this.playingIs(statements);
    }

    /** Who holds the edit at `place`, or null if there is none there. */
    ownerOf({ live, played }: Whereabouts): string | null {
        const liveSpans = this.liveSpans();
        const playedSpans =
            played === null
                ? new Map<string, Span>()
                : this.playedSpans(played.statement);
        const inside: Claim[] = [];
        let around: { claim: Claim; size: number }[] = [];
        for (const claim of this.claims()) {
            for (const { field, node } of claim.edits) {
                if (field === 'touch' || field === 'gap') {
                    continue;
                }
                const pairs = [
                    [live, liveSpans.get(node)],
                    [played?.span, playedSpans.get(node)],
                ] as const;
                for (const [place, span] of pairs) {
                    if (!place || !span || !overlaps(place, span)) {
                        continue;
                    }
                    if (place.start <= span.start && span.end <= place.end) {
                        inside.push(claim);
                    } else {
                        const size = span.end - span.start;
                        around.push({ claim, size });
                    }
                }
            }
        }
        if (inside.length > 0) {
            return latest(inside).author;
        }
        const least = Math.min(...around.map(({ size }) => size));
        around = around.filter(({ size }) => size === least);
        return around.length > 0
            ? latest(around.map(({ claim }) => claim)).author
            : null;
    }

    private claims(): readonly Claim[] {
        this.known ??= this.replica.claims;
        return this.known;
    }

    private settle(): void {
        this.replica.forgetUndone();
        this.known = null;
        this.places = null;
    }

    private liveSpans(): ReadonlyMap<string, Span> {
        if (!this.places) {
            const found = new Map<string, Span>();
            const { patch, spans } = this.live;
            pair(this.replica.live.root, patch, spans, found);
            this.places = found;
        }
        return this.places;
    }

    /** Where the nodes of a statement that plays are in its text. */
    private playedSpans(statement: string): ReadonlyMap<string, Span> {
        const found = new Map<string, Span>();
        const at = this.played.findIndex(({ source }) => source === statement);
        if (at === -1) {
            return found;
        }
        const lines = this.replica.played.root.slots.items;
        const { patch, spans } = this.played[at];
        const taken = new Set<Node>();
        for (const line of patch.slots.items) {
            const node = lines.find(
                (each) => !taken.has(each) && keyOf(each) === keyOf(line),
            );
            if (node) {
                taken.add(node);
                pair(node, line, spans, found);
            }
        }
        return found;
    }

    /** `tree` as text, with each statement that reads as one written before. */
    private write(tree: Tree, now: Written): string {
        const lines = tree.root.slots.items.filter(isLive);
        const ofLive = now.patch.slots.items.filter(isLive);
        if (
            lines.length === ofLive.length &&
            lines.every(
                (line, i) => playedKeyOf(line) === playedKeyOf(ofLive[i]),
            )
        ) {
            return now.source;
        }
        const written = new Map<string, string>();
        for (const { slots } of [now, ...this.played]) {
            for (const [line, { sourceText }] of slots) {
                const key = playedKeyOf(line);
                written.set(key, written.get(key) ?? sourceText.trimEnd());
            }
        }
        const declared = new Set<string>();
        const words = declaringWords(lines);
        const texts = lines
            .map((line) => {
                const text =
                    written.get(playedKeyOf(line)) ??
                    linesOf({ ...tree.root, slots: { items: [line] } }, 'run')
                        .join('')
                        .trim();
                line.slots.declares?.forEach(({ value }) =>
                    declared.add(value),
                );
                return line.kind === 'decl' && !declared.has(line.value)
                    ? withWord(text, words.get(line) ?? '')
                    : text;
            })
            .map((text) => text.replace(/\s*;$/, ''));
        return texts
            .map((text, i) =>
                CARRIES_ON.test(texts[i + 1] ?? '') ? `${text};` : text,
            )
            .join('\n');
    }

    /** What to call the statement that `node` is in. */
    private statementAround(live: Tree, node: string): string {
        for (const tree of [live, this.replica.played]) {
            let at = tree.nodes.get(node);
            while (at) {
                const parent = tree.parents.get(at.id);
                if (!parent || parent.id === tree.root.id) {
                    break;
                }
                at = parent;
            }
            if (at && at.id !== tree.root.id) {
                const text = linesOf(
                    { ...tree.root, slots: { items: [at] } },
                    'edit',
                )[0].trim();
                return at.kind === 'track' || at.kind === 'decl'
                    ? at.value || '_'
                    : text.split('\n')[0].slice(0, 40);
            }
        }
        return '';
    }
}

/** `text` starting with `word`, unless how it starts already does. */
function withWord(text: string, word: string): string {
    const found = /^(?:const|let|var)\s+/.exec(text)?.[0] ?? '';
    const rest = text.slice(found.length);
    if (word === '') {
        return rest;
    }
    if (found === '') {
        return `let ${rest}`;
    }
    return word === 'let ' ? `let ${rest}` : text;
}

function joinedPatch(written: readonly Written[]): Syntax {
    const { patch } = readStatements('');
    const items = written.flatMap((each) => each.patch.slots.items);
    return { ...patch, slots: { items } };
}

/** Notes where `node` and all in it are, as `syntax`, which it reads as, is. */
function pair(
    node: Node,
    syntax: Syntax,
    spans: ReadonlyMap<Syntax, Span>,
    found: Map<string, Span>,
): void {
    const span = spans.get(syntax);
    if (span) {
        found.set(node.id, span);
    }
    for (const [slot, children] of Object.entries(node.slots)) {
        const read = syntax.slots[slot];
        children.forEach((child, i) => {
            if (read?.[i]) {
                pair(child, read[i], spans, found);
            }
        });
    }
}

const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end;

/** The claim whose last edit came last. */
function latest(claims: readonly Claim[]): Claim {
    const clockOf = ({ edits }: Claim) =>
        Math.max(...edits.map(({ clock }) => clock));
    return claims.reduce((a, b) => (clockOf(b) > clockOf(a) ? b : a));
}

function unique<T>(items: readonly T[]): T[] {
    return [...new Map(items.map((item) => [JSON.stringify(item), item]))].map(
        ([, item]) => item,
    );
}
