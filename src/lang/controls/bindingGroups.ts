/**
 * Automatic control groups for `.sl2` top-level bindings.
 *
 * Every top-level `.sl2` binding (`kick:`, `~map:`, `kick$drums:`) owns an
 * implicit control group named after the binding. When a track is routed to a
 * group track (`kick$drums:`), its automatic group nests under the parent
 * group's automatic group (`['drums', 'kick']`). Collapsed state persists in a
 * `// @collapsed` comment line directly above the binding.
 */
import {
    isTrackStatement,
    isValueBindingStatement,
    type Comment,
    type Program,
    type SourceSpan,
    type TrackStatement,
    type ValueBindingStatement,
} from '../ast';
import { oncePer } from '../oncePer';
import type { SourceEdit } from '../textEdit';

export type TopLevelBinding = TrackStatement | ValueBindingStatement;

export interface BindingGroupInfo {
    /** Binding name as shown in the control panel (`kick`, `~map`). */
    name: string;
    /** Top-level binding statement node. */
    node: TopLevelBinding;
    /** Full automatic group path, outermost first (e.g. `['drums', 'kick']`). */
    path: string[];
}

const COLLAPSED_DIRECTIVE = '@collapsed';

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
        const result: BindingGroupInfo[] = [];
        for (const stmt of program.body) {
            if (isTrackStatement(stmt)) {
                const { group, name } = stmt.label.parsed;
                const parents: string[] = [];
                const visited = new Set<string>([name]);
                let current = group;
                let cyclic = false;
                while (current !== null) {
                    if (visited.has(current)) {
                        cyclic = true;
                        break;
                    }
                    const parent = tracksByName.get(current);
                    if (!parent) {
                        break;
                    }
                    visited.add(current);
                    parents.push(current);
                    current = parent.label.parsed.group;
                }
                if (cyclic) {
                    parents.length = 0;
                }
                parents.reverse();
                result.push({ name, node: stmt, path: [...parents, name] });
            } else if (isValueBindingStatement(stmt)) {
                const name = stmt.label.raw;
                result.push({ name, node: stmt, path: [name] });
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
 * The full-line span (including its trailing line break) of a leading
 * `// @collapsed` comment attached directly above `binding`, or null.
 */
export function collapsedCommentSpan(
    source: string,
    comments: readonly Comment[],
    binding: TopLevelBinding,
): SourceSpan | null {
    const stmtLineStart = lineStartOf(source, binding.start);
    if (/\S/.test(source.slice(stmtLineStart, binding.start))) {
        return null;
    }
    let anchorLineStart = stmtLineStart;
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
            return { end: cNextLineStart, start: cLineStart };
        }
        anchorLineStart = cLineStart;
    }
    return null;
}

/**
 * Edit that inserts or removes a `// @collapsed` comment line above `binding`,
 * or null when `binding` already has the requested collapsed state.
 */
export function bindingCollapseEdit(
    source: string,
    comments: readonly Comment[],
    binding: TopLevelBinding,
    collapsed: boolean,
): SourceEdit | null {
    const existing = collapsedCommentSpan(source, comments, binding);
    if (!collapsed) {
        return existing ? { ...existing, text: '' } : null;
    }
    if (existing) {
        return null;
    }
    const eol = source.includes('\r\n') ? '\r\n' : '\n';
    const stmtLineStart = lineStartOf(source, binding.start);
    const prefix = source.slice(stmtLineStart, binding.start);
    if (/\S/.test(prefix)) {
        return {
            end: binding.start,
            start: binding.start,
            text: `${eol}// ${COLLAPSED_DIRECTIVE}${eol}`,
        };
    }
    return {
        end: stmtLineStart,
        start: stmtLineStart,
        text: `${prefix}// ${COLLAPSED_DIRECTIVE}${eol}`,
    };
}
