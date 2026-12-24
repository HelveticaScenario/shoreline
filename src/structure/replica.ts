import { Differ } from './diff';
import { EditLog, type Field, type Fields, type Op } from './ops';
import { parsePatch } from './parser';
import { printPatch } from './print';
import { type Claim, claimsOn } from './claims';
import { composeRun, type Run } from './run';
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
            if (field === 'place') {
                const from = this.live.parents.get(node)?.id;
                const to = (data as Fields['place'])?.parent;
                if (from !== undefined && from !== to) {
                    emit(from, 'touch', true);
                }
            }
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
