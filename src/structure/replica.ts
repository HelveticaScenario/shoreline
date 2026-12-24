import { Differ } from './diff';
import { EditLog, type Field, type Fields, type Op } from './ops';
import { parsePatch } from './parser';
import { printPatch } from './print';
import { composeRun, pendingEdits, type PendingEdit, type Run } from './run';
import { buildTree, type Node, type Tree } from './tree';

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
    private cut: readonly Node[] = [];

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

    get pending(): readonly PendingEdit[] {
        return pendingEdits(this.live, this.playing);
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

    /** Sets one field of one node, as a knob or a switch does. */
    set<F extends 'value' | 'off'>(
        node: string,
        field: F,
        data: Fields[F],
    ): Op[] {
        return this.change((_, emit) => emit(node, field, data));
    }

    /** What plays if these performers update, or else this one. */
    compose(...authors: readonly string[]): Run {
        const updating = authors.length > 0 ? authors : [this.author];
        return composeRun(this.log, this.live, this.playing, updating);
    }

    /**
     * Makes `tree` what plays, as every copy does when an update lands. An
     * update can arrive before the edits in it, so it brings them along.
     */
    commit(tree: Tree): void {
        this.receive(tree.selection.values());
        this.playing = tree;
    }

    private change(
        edit: (
            differ: Differ,
            emit: <F extends Field>(n: string, f: F, d: Fields[F]) => void,
        ) => void,
    ): Op[] {
        const ops: Op[] = [];
        const emit = <F extends Field>(
            node: string,
            field: F,
            data: Fields[F],
        ) => {
            this.log.clock += 1;
            const op = {
                author: this.author,
                clock: this.log.clock,
                data,
                field,
                node,
                site: this.site,
            } as Op;
            ops.push(op);
        };
        this.edits += 1;
        const unique = `${this.site}${this.edits.toString(36)}x`;
        const differ = new Differ(this.live, emit, unique, this.cut);
        edit(differ, emit);
        const gone = differ.finish();
        this.cut = [...gone, ...this.cut].slice(0, CUT_LIMIT);
        this.receive(ops);
        return ops;
    }
}
