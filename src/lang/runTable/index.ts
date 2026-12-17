import type { ModuleSchema } from '@modular/core';
import { bindingGroups } from '../controls/bindingGroups';
import {
    allControlCalls,
    findControlCalls,
    type ControlCall,
} from '../controls/controlCalls';
import type { ShorelineDiagnostic, ShorelineNode, SourceSpan } from '../ast';
import { LineIndex } from '../lineIndex';
import type { ParseResult } from '../parser';
import { buildScopes } from '../scope';
import { overlaps } from '../spans';
import { walkAst } from '../walk';
import { ArgumentSpans, type CallKind } from './argumentSpans';
import { callAnchor } from './callAnchor';
import { controlErrors } from './controlErrors';
import type { ResolvedInterpolation } from './interpolations';

export type { ResolvedInterpolation };

export interface RunTableCall extends SourceSpan {
    /** Offset of the position V8 names the call by. */
    anchor: number;
    /** 1-based, of the closing parenthesis. */
    endLine: number;
    kind: CallKind;
    /** The literals given to a module or pattern, by parameter name. */
    args: Record<string, SourceSpan>;
}

/** What running a patch reads from its text, in offsets into the patch. */
export interface RunTable {
    /** Sorted by `anchor`, which is unique. */
    calls: RunTableCall[];
    interpolations: { span: SourceSpan; parts: ResolvedInterpolation[] }[];
    controls: { anchor: number; group: string[] }[];
    controlErrors: ShorelineDiagnostic[];
    /** Top-level `.sl2` binding spans with their automatic cGroup paths. */
    bindings?: { start: number; end: number; path: string[] }[];
}

/** The run table of a parsed patch, less its broken statements. */
export function buildRunTable(
    parsed: ParseResult,
    schemas: readonly ModuleSchema[],
): RunTable {
    const { broken, program, source } = parsed;
    const isBroken = (node: ShorelineNode) =>
        broken.some((text) => overlaps(text, node));
    const lines = new LineIndex(source);
    const lineOf = (offset: number) => lines.positionAt(offset).line + 1;
    const spans = new ArgumentSpans(buildScopes(program), schemas);
    const calls: RunTableCall[] = [];
    for (const statement of program.body.filter((s) => !isBroken(s))) {
        walkAst(statement, (node) => {
            const anchor = callAnchor(node);
            if (anchor !== null) {
                calls.push({
                    ...spans.of(node),
                    anchor,
                    end: node.end,
                    endLine: lineOf(node.end - 1),
                    start: node.start,
                });
            }
        });
    }
    calls.sort((a, b) => a.anchor - b.anchor);

    const runs = ({ call }: ControlCall) => !isBroken(call);
    const bindings = bindingGroups(program)
        .filter(({ node }) => !isBroken(node))
        .map(({ node, path }) => ({
            end: node.end,
            path: [...path],
            start: node.start,
        }));
    return {
        ...(program.dialect === 'sl2' ? { bindings } : {}),
        calls,
        controlErrors: allControlCalls(program)
            .filter(runs)
            .flatMap(controlErrors),
        controls: findControlCalls(program)
            .filter(runs)
            .map(({ group, name }) => ({ anchor: name.start, group })),
        interpolations: spans.interpolations,
    };
}
