import { guardEdit } from '../guard';
import { canSwitchOff } from '../kinds';
import type { Op } from '../ops';
import { printPatch } from '../print';
import { Replica } from '../replica';
import type { Tree } from '../tree';
import type { Random } from './random';

const TYPED = [
    ...'()[]{},.:=+-*/\'"`$_ \n1x'.split(''),
    '//',
    ' := ',
    ' => ',
    '.lpf(800)',
    '.gain(3)',
    '\nn = $`c e`\n',
    '\nlead: $saw(n)',
    '$sine(2)',
    "'c4'",
    '...',
    ', 5',
    '? 1 : 2',
    'notes',
    '{ a: 1 }',
];

/** A message on its way to one copy: edits, or an update that landed. */
type Message = readonly Op[] | Tree;

/** Performers on one patch, over a network that delays and repeats. */
export class Jam {
    readonly copies: Replica[];
    private readonly inboxes: Message[][];

    constructor(
        source: string,
        names: readonly string[],
        private readonly random: Random,
    ) {
        const ops = new Replica('start', 'start').write(source);
        this.copies = names.map((name, i) => {
            const copy = new Replica(`s${i}`, name);
            copy.receive(ops);
            copy.commit(copy.live);
            return copy;
        });
        this.inboxes = names.map(() => []);
    }

    /** One performer does one thing. Returns what it was. */
    act(): string {
        const { random } = this;
        const copy = random.pick(this.copies);
        const { items } = copy.live.root.slots;
        const from = random.below(items.length + 1);
        const to = Math.min(items.length, from + (random.chance(0.8) ? 1 : 2));
        const text = printPatch({
            ...copy.live.root,
            slots: { items: items.slice(from, to) },
        });
        const chance = random.next();
        if (chance < 0.1) {
            const switchable = [...copy.live.nodes.values()].filter(
                ({ id, kind }) => id !== 'root' && canSwitchOff(kind),
            );
            const node = switchable.length > 0 && random.pick(switchable);
            if (node) {
                this.send(copy, copy.set(node.id, 'off', !node.off));
                return `${copy.author} toggles ${node.kind} ${node.value}`;
            }
        }
        if (chance < 0.2) {
            // Move whole lines.
            const all = items.map((item) =>
                printPatch({ ...copy.live.root, slots: { items: [item] } }),
            );
            const line = all.splice(random.below(all.length), 1);
            all.splice(random.below(all.length + 1), 0, ...line);
            this.send(copy, copy.write(all.join('')));
            return `${copy.author} moves a line`;
        }
        const at = random.below(text.length + 1);
        const cut = random.chance(0.5)
            ? random.below(random.pick([2, 8, 60]))
            : 0;
        const typed = random.chance(0.75) ? random.pick(TYPED) : '';
        const edit = {
            from: at,
            text: typed,
            to: Math.min(text.length, at + cut),
        };
        const guarded = guardEdit(text, edit);
        if (guarded) {
            this.send(copy, copy.writeItems(from, to, guarded.text));
        }
        return `${copy.author} ${guarded ? 'edits' : 'cannot edit'} ${JSON.stringify(text)} ${JSON.stringify(edit)}`;
    }

    /** The first copy settles what plays, as the host does. */
    update(author: string, withNeeds: boolean): void {
        const [host] = this.copies;
        const { tree } = host.compose(author, withNeeds);
        if (tree) {
            host.commit(tree);
            this.copies.forEach((_, i) => i > 0 && this.inboxes[i].push(tree));
        }
    }

    /** Delivers some messages: edits in any order, updates in theirs. */
    deliver(share: number): void {
        this.copies.forEach((copy, i) => {
            const waiting: Message[] = [];
            const inbox = this.inboxes[i];
            for (const message of share < 1 ? this.shuffled(inbox) : inbox) {
                if (this.random.next() > share) {
                    waiting.push(message);
                } else if (Array.isArray(message)) {
                    copy.receive(message);
                    if (this.random.chance(0.1)) {
                        waiting.push(message);
                    }
                } else {
                    copy.commit(message as Tree);
                }
            }
            this.inboxes[i] = share < 1 ? waiting : [];
        });
    }

    private shuffled(inbox: readonly Message[]): Message[] {
        const updates = inbox.filter((message) => !Array.isArray(message));
        const last = updates.at(-1);
        const edits = inbox.filter((message) => Array.isArray(message));
        return [
            ...edits.toSorted(() => this.random.next() - 0.5),
            ...(last ? [last] : []),
        ];
    }

    private send(from: Replica, ops: readonly Op[]): void {
        this.copies.forEach((copy, i) => {
            if (copy !== from) {
                this.inboxes[i].push(ops);
            }
        });
    }
}
