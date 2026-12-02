import {
    forEachChildNode,
    isIdentifier,
    isInlineBindingExpression,
    isInvalidPatternQuote,
    isNode,
    isTrackStatement,
    walkAst,
    type Identifier,
    type InlineBindingExpression,
    type InvalidPatternQuote,
    type Program,
    type ShorelineDiagnostic,
    type ShorelineNode,
    type TrackStatement,
} from './ast';
import {
    BINDING_MESSAGES,
    FUNCTION_TYPES,
    resolveHoistTarget,
    type AnalyzedBinding,
    type AncestorStep,
} from './hoistAnalysis';
import { parseTrackLabel } from './trackLabels';

export {
    BINDING_MESSAGES,
    type AnalyzedBinding,
    type HoistTarget,
} from './hoistAnalysis';

export const DIAGNOSTIC_CODES = {
    SYNTAX: 'SL1000',
    PATTERN_QUOTE: 'SL1001',
    TRACK_LABEL: 'SL1002',
    INLINE_BINDING: 'SL1003',
} as const;

/** Escapes a quoted pattern string's body for a template literal. */
export function templateBody(body: string): string {
    return body.replace(/\\[\s\S]|`|\$\{/g, (match) => {
        if (match === "\\'" || match === '\\"') {
            return match[1];
        }
        return match === '`' || match === '${' ? `\\${match}` : match;
    });
}

/** Converts `$'...'` or `$"..."` text into `` $`...` ``, or null if not one. */
export function backtickedPattern(written: string): string | null {
    const quoted = /^\$(['"])([\s\S]*)\1$/.exec(written);
    return quoted ? `$\`${templateBody(quoted[2])}\`` : null;
}

export function patternQuoteMessage(node: InvalidPatternQuote): string {
    return `Patterns use backticks: write $\`${templateBody(node.body)}\`, or call $(${node.rawString}).`;
}

export interface ValidationResult {
    diagnostics: ShorelineDiagnostic[];
    validTracks: TrackStatement[];
    validTrackByName: Map<string, TrackStatement>;
    bindings: AnalyzedBinding[];
    invalidBindings: Set<InlineBindingExpression>;
    patternQuotes: InvalidPatternQuote[];
    topLevelDeclaredNames: Set<string>;
}

const CLASS_TYPES = new Set(['ClassDeclaration', 'ClassExpression']);

function collectPatternNames(pattern: ShorelineNode, into: Set<string>): void {
    if (pattern.type === 'Identifier') {
        into.add((pattern as unknown as Identifier).name);
        return;
    }
    if (pattern.type === 'AssignmentPattern' && isNode(pattern.left)) {
        collectPatternNames(pattern.left, into);
        return;
    }
    if (pattern.type === 'RestElement' && isNode(pattern.argument)) {
        collectPatternNames(pattern.argument, into);
        return;
    }
    if (pattern.type === 'ArrayPattern' && Array.isArray(pattern.elements)) {
        for (const el of pattern.elements) {
            if (isNode(el)) {
                collectPatternNames(el, into);
            }
        }
        return;
    }
    if (pattern.type === 'ObjectPattern' && Array.isArray(pattern.properties)) {
        for (const prop of pattern.properties) {
            if (!isNode(prop)) {
                continue;
            }
            if (prop.type === 'RestElement' && isNode(prop.argument)) {
                collectPatternNames(prop.argument, into);
            } else if (prop.type === 'Property' && isNode(prop.value)) {
                collectPatternNames(prop.value, into);
            }
        }
    }
}

function collectTopLevelDeclaredNames(program: Program): Set<string> {
    const names = new Set<string>();
    for (const stmt of program.body) {
        if (
            (stmt.type === 'FunctionDeclaration' ||
                stmt.type === 'ClassDeclaration') &&
            isIdentifier(stmt.id)
        ) {
            names.add(stmt.id.name);
        }
        if (
            stmt.type === 'VariableDeclaration' &&
            Array.isArray(stmt.declarations)
        ) {
            for (const decl of stmt.declarations) {
                if (isNode(decl) && isNode(decl.id)) {
                    collectPatternNames(decl.id, names);
                }
            }
        }
    }
    walkAst(program, (node, parent) => {
        if (
            node !== program &&
            (FUNCTION_TYPES.has(node.type) || CLASS_TYPES.has(node.type))
        ) {
            return false;
        }
        if (
            node.type === 'VariableDeclaration' &&
            node.kind === 'var' &&
            parent !== program &&
            Array.isArray(node.declarations)
        ) {
            for (const decl of node.declarations) {
                if (isNode(decl) && isNode(decl.id)) {
                    collectPatternNames(decl.id, names);
                }
            }
        }
    });
    return names;
}

/** Runs all Stage 1 structural and syntactic Shoreline validations on `program`. */
export function validateShorelineAst(
    program: Program,
    _source: string,
    initialDiagnostics: readonly ShorelineDiagnostic[] = [],
): ValidationResult {
    const diagnostics: ShorelineDiagnostic[] = [...initialDiagnostics];
    const topLevelDeclaredNames = collectTopLevelDeclaredNames(program);
    const validTracks: TrackStatement[] = [];
    const validTrackByName = new Map<string, TrackStatement>();
    const bindings: AnalyzedBinding[] = [];
    const invalidBindings = new Set<InlineBindingExpression>();
    const patternQuotes: InvalidPatternQuote[] = [];

    const seenTrackNames = new Set<string>();
    for (const stmt of program.body) {
        if (isTrackStatement(stmt)) {
            if (seenTrackNames.has(stmt.name.value)) {
                diagnostics.push({
                    code: DIAGNOSTIC_CODES.TRACK_LABEL,
                    end: stmt.label.end,
                    kind: 'track',
                    message: `\`${stmt.label.raw}\`: there is already a track named ${stmt.name.value}`,
                    severity: 'error',
                    start: stmt.label.start,
                });
            } else if (topLevelDeclaredNames.has(stmt.name.value)) {
                diagnostics.push({
                    code: DIAGNOSTIC_CODES.TRACK_LABEL,
                    end: stmt.label.end,
                    kind: 'track',
                    message: `\`${stmt.label.raw}\`: ${stmt.name.value} is already declared, and a track label declares its name too`,
                    severity: 'error',
                    start: stmt.label.start,
                });
            } else {
                seenTrackNames.add(stmt.name.value);
                validTracks.push(stmt);
                validTrackByName.set(stmt.name.value, stmt);
            }
        } else if (stmt.type === 'LabeledStatement') {
            const label = stmt.label as Identifier;
            const parsed = parseTrackLabel(label.name);
            let message: string;
            if ('error' in parsed) {
                message = parsed.error;
            } else {
                const body = stmt.body as ShorelineNode | undefined;
                if (!body || body.type !== 'ExpressionStatement') {
                    message = `\`${label.name}\`: a track label goes before a signal or a $bus`;
                } else if (
                    isNode(body.expression) &&
                    body.expression.type === 'SequenceExpression'
                ) {
                    message = `\`${label.name}\`: a track takes one expression`;
                } else {
                    message = `\`${label.name}\`: invalid track statement`;
                }
            }
            diagnostics.push({
                code: DIAGNOSTIC_CODES.TRACK_LABEL,
                end: label.end,
                kind: 'track',
                message,
                severity: 'error',
                start: label.start,
            });
        }
    }

    for (const track of validTracks) {
        if (!track.suffix || track.suffix.kind !== 'group') {
            continue;
        }
        const targetName = track.suffix.value;
        if (!validTrackByName.has(targetName)) {
            diagnostics.push({
                code: DIAGNOSTIC_CODES.TRACK_LABEL,
                end: track.suffix.end,
                kind: 'track',
                message: `\`${track.label.raw}\`: there is no track named ${targetName}`,
                severity: 'error',
                start: track.suffix.start,
            });
            continue;
        }
        const visited = new Set<string>([track.name.value]);
        let cursor: string | null = targetName;
        while (cursor !== null) {
            if (visited.has(cursor)) {
                diagnostics.push({
                    code: DIAGNOSTIC_CODES.TRACK_LABEL,
                    end: track.suffix.end,
                    kind: 'track',
                    message: `\`${track.label.raw}\`: ${track.name.value} plays back into ${cursor} (group cycle)`,
                    severity: 'error',
                    start: track.suffix.start,
                });
                break;
            }
            visited.add(cursor);
            const nextTrack = validTrackByName.get(cursor);
            cursor =
                nextTrack?.suffix?.kind === 'group'
                    ? nextTrack.suffix.value
                    : null;
        }
    }

    const ancestors: AncestorStep[] = [];
    const visit = (node: ShorelineNode, parent: ShorelineNode | null): void => {
        if (node.type === 'LabeledStatement' && parent !== program) {
            const label = node.label as Identifier;
            diagnostics.push({
                code: DIAGNOSTIC_CODES.TRACK_LABEL,
                end: label.end,
                kind: 'track',
                message: `\`${label.name}\`: labels declare tracks, so they only go at the top level of a patch`,
                severity: 'error',
                start: label.start,
            });
        } else if (isInvalidPatternQuote(node)) {
            patternQuotes.push(node);
            diagnostics.push({
                code: DIAGNOSTIC_CODES.PATTERN_QUOTE,
                end: node.end,
                kind: 'pattern-quote',
                message: patternQuoteMessage(node),
                severity: 'error',
                start: node.start,
            });
        } else if (isInlineBindingExpression(node)) {
            if (!isIdentifier(node.id)) {
                invalidBindings.add(node);
                diagnostics.push({
                    code: DIAGNOSTIC_CODES.INLINE_BINDING,
                    end: node.operatorEnd,
                    kind: 'binding',
                    message: BINDING_MESSAGES.NOT_A_NAME,
                    severity: 'error',
                    start: node.operatorStart,
                });
            } else {
                const resolved = resolveHoistTarget(node, ancestors);
                if ('error' in resolved) {
                    invalidBindings.add(node);
                    diagnostics.push({
                        code: DIAGNOSTIC_CODES.INLINE_BINDING,
                        end: node.end,
                        kind: 'binding',
                        message: resolved.error,
                        severity: 'error',
                        start: node.start,
                    });
                } else {
                    const ta = node.typeAnnotation;
                    const typeSpan =
                        ta && isNode(ta.typeAnnotation)
                            ? {
                                  end: ta.typeAnnotation.end,
                                  start: ta.typeAnnotation.start,
                              }
                            : null;
                    bindings.push({
                        hoist: resolved.target,
                        name: node.id.name,
                        nameEnd: node.id.end,
                        nameStart: node.id.start,
                        node,
                        typeSpan,
                    });
                }
            }
        }

        forEachChildNode(node, (child, key) => {
            ancestors.push({ childKey: key, node });
            visit(child, node);
            ancestors.pop();
        });
    };

    visit(program, null);
    diagnostics.sort((a, b) => a.start - b.start || a.end - b.end);

    return {
        bindings,
        diagnostics,
        invalidBindings,
        patternQuotes,
        topLevelDeclaredNames,
        validTrackByName,
        validTracks,
    };
}
