import {
    isCallExpression,
    SpanMapFeature,
    SyntaxKind,
    type Node as RemoteNode,
} from 'typescript-7/ast';
import type { SourceSpan } from '@shoreline/lang';
import type { CheckerContext } from './checker';
import { walkRemote } from './remoteWalk';

/** Finds the checker's node for each value of a patch. */
export class RemoteNodes {
    /** Nodes by where they end, each after those around it. */
    private readonly byEnd = new Map<number, RemoteNode[]>();
    /**
     * For each `Block` lowered from a `.sl2` `BlockExpression` into a synthetic
     * `((() => { ... })())`, maps the block's `{` start to the IIFE's `(` start
     * so expressions starting with a block (`{ ... }.fast(2)`) match cleanly.
     */
    private readonly iifeStartByBlockStart = new Map<number, number>();

    constructor(private readonly context: CheckerContext) {
        walkRemote(context.sourceFile, (node) => {
            const nodes = this.byEnd.get(node.end);
            if (nodes) {
                nodes.push(node);
            } else {
                this.byEnd.set(node.end, [node]);
            }
            if (node.kind === SyntaxKind.Block) {
                const lifted = this.liftBlockIife(node);
                if (lifted !== node) {
                    this.iifeStartByBlockStart.set(
                        node.getStart(context.sourceFile),
                        lifted.getStart(context.sourceFile),
                    );
                }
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
     * If `node` is the `Block` inside a synthetic `((() => { ... })())` lowered
     * from a `.sl2` `BlockExpression`, lift it to the enclosing IIFE expression
     * so type queries see the block's return type and chained calls match.
     */
    private liftBlockIife(node: RemoteNode): RemoteNode {
        if (node.kind !== SyntaxKind.Block) {
            return node;
        }
        const arrow = node.parent;
        const paren = arrow?.parent;
        const call = paren?.parent;
        if (
            arrow?.kind === SyntaxKind.ArrowFunction &&
            paren?.kind === SyntaxKind.ParenthesizedExpression &&
            call &&
            isCallExpression(call) &&
            call.expression === paren
        ) {
            const callStart = call.getStart(this.context.sourceFile);
            if (
                !this.context.toOriginal({
                    end: callStart + 1,
                    start: callStart,
                })
            ) {
                const outer = call.parent;
                if (outer?.kind === SyntaxKind.ParenthesizedExpression) {
                    const outerStart = outer.getStart(this.context.sourceFile);
                    if (
                        !this.context.toOriginal({
                            end: outerStart + 1,
                            start: outerStart,
                        })
                    ) {
                        return outer;
                    }
                }
                return call;
            }
        }
        return node;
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
        const iifeStart = this.iifeStartByBlockStart.get(first);
        const textEnd = this.written(last) + 1;
        const codeEnd = this.written(textEnd);
        for (let at = textEnd; at <= codeEnd; at++) {
            const node = this.byEnd.get(at)?.findLast((n) => {
                const nodeStart = n.getStart(context.sourceFile);
                return (
                    nodeStart === first ||
                    (iifeStart !== undefined && nodeStart === iifeStart)
                );
            });
            if (node) {
                return this.liftBlockIife(node);
            }
        }
        return undefined;
    }
}
