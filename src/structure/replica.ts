import { type Cut, Differ } from './diff';
import { EditLog, type Field, type Fields, type Op } from './ops';
import { parsePatch } from './parser';
import { keyOf, type Syntax } from './syntax';
import { printPatch } from './print';
import { type Claim, claimsOn, madeRoomFor } from './claims';
import { composeRun, type Run } from './run';
import { buildTree, fieldKey, type Node, type Tree } from './tree';
import { withoutUndone } from './undone';

/** How many pieces of code taken out can come back as themselves. */
const CUT_LIMIT = 20;

/**
 * One performer's copy of a patch. Copies that hold the same edits hold the
 * same patch, whatever order the edits came in.
 */
export class Replica {
    private readonly log = new EditLog();
    private tree: Tree | null = null;
    private playing: Tree = buildTree([]);
    private edits = 0;
    private cut: readonly Cut[] = [];

    /** `site` is this copy's own: letters and digits, as no other has. */
    constructor(
        readonly site: string,
        readonly author: string,
    ) {}

    /** The patch as everyone sees it. */
    get live(): Tree {
        this.tree ??= buildTree(this.log.all());
        return this.tree;
    }

    /** What plays. */
    get played(): Tree {
        return this.playing;
    }

    get text(): string {
        return printPatch(this.live.root);
    }

    /** Everything that is not playing yet, and who it is waiting for. */
    get claims(): readonly Claim[] {
        return claimsOn(this.live, this.playing);
    }

    receive(ops: Iterable<Op>): void {
        for (const op of ops) {
            this.log.add(op);
        }
        this.tree = null;
    }

    /** Every edit a new copy needs to become this one. */
    history(): Op[] {
        return [...this.log.all()];
    }

    /** Makes the whole patch read as `source`. */
    write(source: string): Op[] {
        return this.writeItems(0, this.live.root.slots.items.length, source);
    }

    /**
     * Makes the top-level lines from `from` up to `to` read as `source`. Every
     * other line stays as it is, whatever `source` holds.
     */
    writeItems(from: number, to: number, source: string): Op[] {
        const { items } = this.live.root.slots;
        const { patch } = parsePatch(source);
        return this.change((differ) =>
            differ.members(
                this.live.root.id,
                'items',
                items.slice(from, to),
                patch.slots.items,
                { after: items[to], before: items[from - 1] },
            ),
        );
    }

    /** Makes the whole patch be `patch`, as an edit by `author` made here. */
    become(patch: Syntax, author: string): void {
        const { items } = this.live.root.slots;
        this.change(
            (differ) =>
                differ.members(
                    this.live.root.id,
                    'items',
                    items,
                    patch.slots.items,
                ),
            author,
        );
    }

    /** Sets one field of one node, as a knob or a switch does. */
    set<F extends 'value' | 'off'>(
        node: string,
        field: F,
        data: Fields[F],
    ): Op[] {
        return this.change((_, emit) => emit(node, field, data));
    }

    /**
     * What plays if `author` updates. `withNeeds` brings in what others have
     * claimed that it makes no sense without, as it is at this moment.
     */
    compose(author = this.author, withNeeds = false): Run {
        return composeRun(this.live, this.playing, author, withNeeds);
    }

    /**
     * Makes `tree` what plays, as every copy does when an update lands. An
     * update can arrive before the edits in it, so it brings them along.
     */
    commit(tree: Tree): void {
        this.receive(
            [...tree.selection.values()].filter(({ isImplied }) => !isImplied),
        );
        this.playing = tree;
    }

    /**
     * Makes `patch` what plays, as when a knob is turned. Edits that are not
     * playing yet stay as they are.
     */
    playAs(patch: Syntax): void {
        const selection = new Map(this.playing.selection);
        const { root } = this.playing;
        const differ = new Differ(
            this.playing,
            (node, field, data) => {
                this.log.clock += 1;
                selection.set(fieldKey(node, field), {
                    author: this.author,
                    clock: this.log.clock,
                    data,
                    field,
                    node,
                    site: this.site,
                } as Op);
            },
            this.nextUnique(),
            [],
        );
        differ.members(root.id, 'items', root.slots.items, patch.slots.items);
        differ.finish();
        this.playing = buildTree(selection.values());
    }

    /** Forgets the edits to each line that reads the same as it plays. */
    forgetUndone(): void {
        this.playing = withoutUndone(this.live, this.playing);
    }

    private nextUnique(): string {
        this.edits += 1;
        return `${this.site}${this.edits.toString(36)}x`;
    }

    private change(
        edit: (
            differ: Differ,
            emit: <F extends Field>(n: string, f: F, d: Fields[F]) => void,
        ) => void,
        author = this.author,
    ): Op[] {
        const ops: Op[] = [];
        const emit = <F extends Field>(
            node: string,
            field: F,
            data: Fields[F],
        ) => {
            this.log.clock += 1;
            const op = {
                author,
                clock: this.log.clock,
                data,
                field,
                node,
                site: this.site,
            } as Op;
            ops.push(op);
            if (field === 'place') {
                const from = this.live.parents.get(node)?.id;
                const to = (data as Fields['place'])?.parent;
                if (from !== undefined && from !== to) {
                    emit(from, 'touch', true);
                }
                // Whoever takes out code that took the place of what plays
                // has taken that out too.
                if (data === null) {
                    const isPlaced = (id: string) =>
                        ops.some((o) => o.node === id && o.field === 'place');
                    for (const { id } of madeRoomFor(
                        this.live,
                        this.playing,
                        node,
                    ).filter((each) => !isPlaced(each.id))) {
                        emit(id, 'place', null);
                    }
                }
            }
        };
        const plays = (node: Node) => {
            const played = this.playing.nodes.get(node.id);
            return played !== undefined && keyOf(played) === keyOf(node);
        };
        const differ = new Differ(
            this.live,
            emit,
            this.nextUnique(),
            this.cut,
            plays,
        );
        edit(differ, emit);
        const gone = differ.finish();
        this.cut = [...gone, ...this.cut].slice(0, CUT_LIMIT);
        this.receive(ops);
        return ops;
    }
}
