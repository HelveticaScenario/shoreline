/**
 * Automatic control groups for `.sl2` top-level bindings.
 *
 * Every top-level `.sl2` binding (`kick:`, `const map = ...`, `kick$drums:`)
 * owns an implicit control group named after the binding. When a track is
 * routed to a group track (`kick$drums:`), its automatic group nests under the
 * parent group's automatic group (`['drums', 'kick']`). Collapsed state
 * persists in a `// @collapsed` comment line directly above the binding.
 */
import {
    isTrackStatement,
    type Comment,
    type Program,
    type SourceSpan,
    type TrackStatement,
    type VariableDeclaration,
} from '../ast';
import { oncePer } from '../oncePer';
import { sl2ConstBinding } from '../sl2TopLevel';
import type { SourceEdit } from '../textEdit';

export type TopLevelBinding = TrackStatement | VariableDeclaration;

export interface BindingGroupInfo {
    /** Binding name as shown in the control panel (`kick`, `map`). */
    name: string;
    /** Top-level binding statement node. */
    node: TopLevelBinding;
    /** Full automatic group path, outermost first (e.g. `['drums', 'kick']`). */
    path: string[];
}

const COLLAPSED_DIRECTIVE = '@collapsed';

/**
 * Resolves the automatic control group path for a track binding `name` by
 * walking its parent `$group` chain. `parentOf(t)` returns the parent group
 * name, `null` for a root track, or `undefined` when `t` is not a declared
 * track. Cycles fall back to `[name]`.
 */
export function resolveTrackGroupPath(
    name: string,
    parentOf: (trackName: string) => string | null | undefined,
    directParent?: string | null,
): string[] {
    const firstParent =
        directParent !== undefined ? directParent : parentOf(name);
    if (firstParent === undefined) {
        return [name];
    }
    const parents: string[] = [];
    const visited = new Set<string>([name]);
    let current: string | null | undefined = firstParent;
    let cyclic = false;
    while (current !== null && current !== undefined) {
        if (visited.has(current)) {
            cyclic = true;
            break;
        }
        const nextParent = parentOf(current);
        if (nextParent === undefined) {
            break;
        }
        visited.add(current);
        parents.push(current);
        current = nextParent;
    }
    if (cyclic) {
        parents.length = 0;
    }
    parents.reverse();
    return [...parents, name];
}

/** All top-level `.sl2` bindings with their resolved automatic group paths. */
export const bindingGroups = oncePer(
    (program: Program): readonly BindingGroupInfo[] => {
        if (program.dialect !== 'sl2') {
            return [];
        }
        const tracksByName = new Map<string, TrackStatement>();
        for (const stmt of program.body) {
            if (isTrackStatement(stmt)) {
                const { name } = stmt.label.parsed;
                if (!tracksByName.has(name)) {
                    tracksByName.set(name, stmt);
                }
            }
        }
        const parentOf = (trackName: string): string | null | undefined => {
            const stmt = tracksByName.get(trackName);
            return stmt ? stmt.label.parsed.group : undefined;
        };
        const result: BindingGroupInfo[] = [];
        for (const stmt of program.body) {
            if (isTrackStatement(stmt)) {
                const { group, name } = stmt.label.parsed;
                result.push({
                    name,
                    node: stmt,
                    path: resolveTrackGroupPath(name, parentOf, group),
                });
            } else {
                const constBinding = sl2ConstBinding(stmt);
                if (constBinding) {
                    result.push({
                        name: constBinding.name,
                        node: constBinding.declaration,
                        path: [constBinding.name],
                    });
                }
            }
        }
        return result;
    },
);

/** The top-level `.sl2` binding enclosing `offset`, or undefined. */
export function bindingAtOffset(
    program: Program,
    offset: number,
): BindingGroupInfo | undefined {
    return bindingGroups(program).find(
        ({ node }) => node.start <= offset && offset <= node.end,
    );
}

function lineStartOf(source: string, offset: number): number {
    if (offset <= 0) {
        return 0;
    }
    const nl = source.lastIndexOf('\n', offset - 1);
    return nl === -1 ? 0 : nl + 1;
}

function lineEndOf(source: string, offset: number): number {
    const nl = source.indexOf('\n', offset);
    if (nl === -1) {
        return source.length;
    }
    return nl > offset && source[nl - 1] === '\r' ? nl - 1 : nl;
}

function nextLineStartOf(source: string, lineEnd: number): number {
    if (lineEnd >= source.length) {
        return source.length;
    }
    if (source[lineEnd] === '\r' && source[lineEnd + 1] === '\n') {
        return lineEnd + 2;
    }
    return source[lineEnd] === '\n' ? lineEnd + 1 : lineEnd;
}

/**
 * Full-line spans (in source order) of every `// @collapsed` line inside the
 * contiguous leading comment block directly above `binding`.
 */
function collapsedCommentLines(
    source: string,
    comments: readonly Comment[],
    binding: TopLevelBinding,
): SourceSpan[] {
    const stmtLineStart = lineStartOf(source, binding.start);
    if (/\S/.test(source.slice(stmtLineStart, binding.start))) {
        return [];
    }
    let anchorLineStart = stmtLineStart;
    const found: SourceSpan[] = [];
    for (let i = comments.length - 1; i >= 0; i--) {
        const comment = comments[i];
        if (comment.end > anchorLineStart) {
            continue;
        }
        const cLineStart = lineStartOf(source, comment.start);
        const cLineEnd = lineEndOf(source, comment.end);
        const cNextLineStart = nextLineStartOf(source, cLineEnd);
        if (cNextLineStart !== anchorLineStart) {
            break;
        }
        if (
            /\S/.test(source.slice(cLineStart, comment.start)) ||
            /\S/.test(source.slice(comment.end, cLineEnd))
        ) {
            break;
        }
        if (
            comment.type === 'Line' &&
            comment.value.trim() === COLLAPSED_DIRECTIVE
        ) {
            found.push({ end: cNextLineStart, start: cLineStart });
        }
        anchorLineStart = cLineStart;
    }
    found.reverse();
    return found;
}

/**
 * The span covering any leading `// @collapsed` directives attached directly
 * above `binding`, or null when none exist.
 */
export function collapsedCommentSpan(
    source: string,
    comments: readonly Comment[],
    binding: TopLevelBinding,
): SourceSpan | null {
    const spans = collapsedCommentLines(source, comments, binding);
    return spans.length > 0
        ? { end: spans.at(-1)!.end, start: spans[0].start }
        : null;
}

/**
 * Edit that inserts or removes `// @collapsed` comment lines above `binding`,
 * or null when `binding` already has the requested collapsed state.
 */
export function bindingCollapseEdit(
    source: string,
    comments: readonly Comment[],
    binding: TopLevelBinding,
    collapsed: boolean,
): SourceEdit | null {
    const spans = collapsedCommentLines(source, comments, binding);
    if (!collapsed) {
        if (spans.length === 0) {
            return null;
        }
        const start = spans[0].start;
        const end = spans.at(-1)!.end;
        let kept = '';
        let cursor = start;
        for (const span of spans) {
            kept += source.slice(cursor, span.start);
            cursor = span.end;
        }
        kept += source.slice(cursor, end);
        return { end, start, text: kept };
    }
    if (spans.length > 0) {
        return null;
    }
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    const stmtLineStart = lineStartOf(source, binding.start);
    const prefix = source.slice(stmtLineStart, binding.start);
    if (/\S/.test(prefix)) {
        const indent = /^[ \t]*/.exec(prefix)![0];
        let trimStart = binding.start;
        while (
            trimStart > stmtLineStart &&
            (source[trimStart - 1] === ' ' || source[trimStart - 1] === '\t')
        ) {
            trimStart--;
        }
        return {
            end: binding.start,
            start: trimStart,
            text: `${eol}${indent}// ${COLLAPSED_DIRECTIVE}${eol}${indent}`,
        };
    }
    return {
        end: stmtLineStart,
        start: stmtLineStart,
        text: `${prefix}// ${COLLAPSED_DIRECTIVE}${eol}`,
    };
}
