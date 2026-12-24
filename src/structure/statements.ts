import {
    buildPatchDocumentTree,
    parseShoreline,
    type PatchDocumentTree,
    type PatchSlotNode,
} from '@shoreline/lang';
import { holds } from './kinds';
import { type Parsed, parsePatch, type Span } from './parser';
import { isLive } from './print';
import { node, type Syntax } from './syntax';
import { tokenize } from './tokens';
import { isUnfinished, liveNodes } from './unfinished';

/** A patch read statement by statement. */
export interface Written {
    readonly source: string;
    readonly tree: PatchDocumentTree;
    readonly patch: Syntax;
    readonly spans: ReadonlyMap<Syntax, Span>;
    /** The statement each line was read from, for each that runs and parses. */
    readonly slots: ReadonlyMap<Syntax, PatchSlotNode>;
}

/** TypeScript that reads as other code without its types. */
const TYPE_WORDS = new Set(['as', 'satisfies']);

/**
 * Reads a patch as its performers wrote it. A statement the tree has no place
 * for is a line kept as it is written, and one that does not parse has a hole,
 * so that nothing in the text is ever left out unnoticed.
 */
export function readStatements(source: string): Written {
    const tree = buildPatchDocumentTree(
        parseShoreline(source, { cache: false, recover: true }),
    );
    const items: Syntax[] = [];
    const spans = new Map<Syntax, Span>();
    const slots = new Map<Syntax, PatchSlotNode>();
    const add = (item: Syntax, span: Span | undefined) => {
        const line = { ...item, gap: false };
        items.push(line);
        if (span) {
            spans.set(line, span);
        }
        return line;
    };
    const read = (from: number, to: number, slot: PatchSlotNode | null) => {
        const parsed = parsePatch(source.slice(from, to));
        for (const [piece, { end, start }] of parsed.spans) {
            spans.set(piece, { end: end + from, start: start + from });
        }
        if (slot && !slot.broken && !isAllOf(source.slice(from, to), parsed)) {
            slots.set(add(asWritten(slot), slot.span), slot);
            return;
        }
        for (const line of parsed.patch.slots.items) {
            const added = add(line, spans.get(line));
            if (slot && !slot.broken && isLive(line)) {
                slots.set(added, slot);
            }
        }
        if (slot?.broken && !liveNodes(parsed.patch).some(isUnfinished)) {
            add(node('run'), slot.span);
        }
    };
    const starts = tree.slots.map(({ span }) => span.start);
    read(0, starts[0] ?? source.length, null);
    tree.slots.forEach((slot, i) =>
        read(slot.span.start, starts[i + 1] ?? source.length, slot),
    );
    return { patch: node('patch', '', { items }), slots, source, spans, tree };
}

/** Whether the tree holds all that one statement says. */
function isAllOf(source: string, { dropped, gaps, patch }: Parsed): boolean {
    return (
        dropped.length === 0 &&
        gaps === 0 &&
        patch.slots.items.filter(isLive).length === 1 &&
        !tokenize(source).some(
            ({ kind, text }) => kind === 'name' && TYPE_WORDS.has(text),
        )
    );
}

/** A statement as one line of text, with every name it could be using. */
function asWritten({ id, kind, sourceText }: PatchSlotNode): Syntax {
    const declares = ['const', 'type'].includes(kind)
        ? id
              .slice(id.indexOf(':') + 1)
              .split(',')
              .filter((name) => holds('param', name))
        : [];
    const names = tokenize(sourceText)
        .filter(({ kind: token }) => token === 'name')
        .map(({ text }) => text)
        .filter((name) => holds('name', name) && !declares.includes(name));
    return node('code', sourceText, {
        declares: declares.map((name) => node('param', name)),
        uses: [...new Set(names)].map((name) => node('name', name)),
    });
}
