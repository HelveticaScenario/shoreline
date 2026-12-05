import { SpanMapFeature, type Node as RemoteNode } from 'typescript-7/ast';
import type { SourceSpan } from '@shoreline/lang';
import type { CheckerContext } from './checker';
import { walkRemote } from './remoteWalk';

/** Finds the checker's node for each value of a patch. */
export class RemoteNodes {
    /** Nodes by where they end, each after those around it. */
    private readonly byEnd = new Map<number, RemoteNode[]>();

    constructor(private readonly context: CheckerContext) {
        walkRemote(context.sourceFile, (node) => {
            const nodes = this.byEnd.get(node.end);
            if (nodes) {
                nodes.push(node);
            } else {
                this.byEnd.set(node.end, [node]);
            }
        });
    }

    /** The first place at or after `offset` whose text is the patch's own. */
    private written(offset: number): number {
        const { context } = this;
        const { end } = context.sourceFile;
        let at = offset;
        while (at < end && !context.toOriginal({ end: at + 1, start: at })) {
            at++;
        }
        return at;
    }

    /**
     * The innermost node of `value`. Lowering closes a `:=` that ends a value
     * after the value's own text.
     */
    of({ end, start }: SourceSpan): RemoteNode | undefined {
        const { context } = this;
        const from = context.toVirtual(start, SpanMapFeature.InlayHints);
        const last = context.toVirtual(end - 1, SpanMapFeature.InlayHints);
        if (from === null || last === null) {
            return undefined;
        }
        const first = this.written(from);
        const textEnd = this.written(last) + 1;
        const codeEnd = this.written(textEnd);
        for (let at = textEnd; at <= codeEnd; at++) {
            const node = this.byEnd
                .get(at)
                ?.findLast((n) => n.getStart(context.sourceFile) === first);
            if (node) {
                return node;
            }
        }
        return undefined;
    }
}
