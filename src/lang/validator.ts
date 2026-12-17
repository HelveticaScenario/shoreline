import {
    isBlockExpression,
    isIdentifier,
    isInlineBindingExpression,
    isInvalidPatternQuote,
    isNode,
    isTrackStatement,
    isValueBindingStatement,
    type InlineBindingExpression,
    type InvalidPatternQuote,
    type LabeledStatement,
    type Program,
    type ShorelineDiagnostic,
    type ShorelineNode,
    type SourceSpan,
    type TrackStatement,
    type ValueBindingStatement,
} from './ast';
import { bindingUseErrors } from './bindingUses';
import { diagnostic, type DiagnosticCode } from './diagnostics';
import {
    dotMember,
    type DotMember,
    isFunction,
    unwrapAssertions,
    VALUE_WRAPPERS,
    writtenType,
} from './nodeQueries';
import {
    BINDING_MESSAGES,
    hoistsIn,
    type AnalyzedBinding,
    type HoistResolution,
} from './hoistAnalysis';
import type { ParseResult } from './parser';
import {
    exportError,
    functionOnlyError,
    generatedNameError,
    importError,
    namedValueError,
} from './patchSyntax';
import { templateBody } from './prettierQuotes';
import { buildScopes, type Binding, type ScopeIndex } from './scope';
import {
    labelTargetMessage,
    parseTrackLabel,
    valueBindingNameError,
} from './trackLabels';
import { walkAst, type AncestorStep } from './walk';

/** The `` $`...` `` that a `$'...'` or `$"..."` stands for. */
export function backtickedPattern({ rawString }: InvalidPatternQuote): string {
    return `$\`${templateBody(rawString.slice(1, -1))}\``;
}

export function patternQuoteMessage(node: InvalidPatternQuote): string {
    return `Patterns use backticks: write ${backtickedPattern(node)}, or call $(${node.rawString}).`;
}

export interface ValidationResult {
    diagnostics: ShorelineDiagnostic[];
    validTracks: TrackStatement[];
    validTrackByName: Map<string, TrackStatement>;
    validValueBindings: ValueBindingStatement[];
    validValueBindingByName: Map<string, ValueBindingStatement>;
    bindings: AnalyzedBinding[];
}

type Report = (code: DiagnosticCode, at: SourceSpan, message: string) => void;

/** Whether `node` declares types alone, whose names a value can have too. */
function declaresTypesOnly(node: unknown): boolean {
    if (!isNode(node)) {
        return false;
    }
    switch (node.type) {
        case 'ExportNamedDeclaration':
            return declaresTypesOnly(node.declaration);
        case 'TSImportEqualsDeclaration':
            return !node.isExport;
        case 'TSInterfaceDeclaration':
        case 'TSTypeAliasDeclaration':
            return true;
        case 'TSModuleBlock':
            return node.body.every(declaresTypesOnly);
        case 'TSModuleDeclaration':
            return declaresTypesOnly(node.body);
        default:
            return false;
    }
}

/** Whether a track can have the name of `binding` too. */
function leavesNameFree(binding: Binding, scopes: ScopeIndex): boolean {
    return (
        binding.kind === 'namespace' &&
        scopes
            .declarationsOf(binding)
            .every((name) => declaresTypesOnly(scopes.parentOf(name)))
    );
}

/** Names the patch declares where its tracks are, beside the tracks' and `~` bindings' own. */
function declaredNames(
    program: Program,
    bindings: readonly AnalyzedBinding[],
): Set<string> {
    const names = new Set<string>();
    const scopes = buildScopes(program);
    for (const binding of scopes.root.bindings.values()) {
        const { kind, name, node } = binding;
        if (
            kind !== 'track' &&
            kind !== 'inline' &&
            !isValueBindingStatement(scopes.parentOf(node)) &&
            !leavesNameFree(binding, scopes)
        ) {
            names.add(name);
        }
    }
    const statements = new Set<ShorelineNode>(program.body);
    for (const { hoist, name } of bindings) {
        if (hoist.kind === 'statement' && statements.has(hoist.node)) {
            names.add(name);
        }
    }
    return names;
}

function misplacedLabelMessage({ body, label }: LabeledStatement): string {
    const { name } = label;
    const parsed = parseTrackLabel(name);
    if ('error' in parsed) {
        return parsed.error;
    }
    if (body.type !== 'ExpressionStatement') {
        return labelTargetMessage(name);
    }
    return body.expression.type === 'SequenceExpression'
        ? `\`${name}\`: a track takes one expression`
        : `\`${name}\`: invalid track statement`;
}

const SL2_TOP_LEVEL_MESSAGE =
    'Only label bindings (`name: …` or `~name: …`) are allowed at the top level of a .sl2 patch.';

/** The patch's top-level tracks and `~` value bindings by name, in source order. */
function readTopLevelLabels(
    program: Program,
    source: string,
    declared: ReadonlySet<string>,
    report: Report,
): {
    tracks: Map<string, TrackStatement>;
    valueBindings: Map<string, ValueBindingStatement>;
} {
    const sl2 = program.dialect === 'sl2';
    const tracks = new Map<string, TrackStatement>();
    const valueBindings = new Map<string, ValueBindingStatement>();
    for (const statement of program.body) {
        if (isTrackStatement(statement)) {
            const { label, name } = statement;
            if (tracks.has(name.value)) {
                report(
                    'TRACK_LABEL',
                    label,
                    `\`${label.raw}\`: there is already a track named ${name.value}`,
                );
            } else if (declared.has(name.value)) {
                report(
                    'TRACK_LABEL',
                    label,
                    `\`${label.raw}\`: ${name.value} is already declared, and a track label declares its name too`,
                );
            } else {
                tracks.set(name.value, statement);
            }
        } else if (isValueBindingStatement(statement)) {
            const { body, label, name } = statement;
            const nameErr = valueBindingNameError(name.value);
            if (nameErr !== null) {
                report('TRACK_LABEL', label, nameErr);
                continue;
            }
            const genErr = generatedNameError(
                {
                    end: name.end,
                    name: name.value,
                    start: name.start,
                    type: 'Identifier',
                },
                source,
            );
            if (genErr) {
                report('GENERATED_NAME', genErr, genErr.message);
                continue;
            }
            if (
                body.type === 'SequenceExpression' &&
                body.extra?.parenStart === undefined
            ) {
                report(
                    'TRACK_LABEL',
                    label,
                    `\`${label.raw}\`: a value binding takes one expression`,
                );
                continue;
            }
            if (valueBindings.has(name.value)) {
                report(
                    'TRACK_LABEL',
                    label,
                    `\`${label.raw}\`: ${label.raw} is already declared`,
                );
            } else {
                valueBindings.set(name.value, statement);
            }
        } else if (statement.type === 'LabeledStatement') {
            report(
                'TRACK_LABEL',
                statement.label,
                misplacedLabelMessage(statement),
            );
        } else if (
            sl2 &&
            statement.type !== 'ImportDeclaration' &&
            statement.type !== 'ExportNamedDeclaration' &&
            statement.type !== 'ExportDefaultDeclaration' &&
            statement.type !== 'ExportAllDeclaration' &&
            statement.type !== 'TSExportAssignment' &&
            statement.type !== 'TSNamespaceExportDeclaration' &&
            statement.type !== 'TSImportEqualsDeclaration' &&
            statement.type !== 'ReturnStatement' &&
            !(
                statement.type === 'ExpressionStatement' &&
                statement.expression.type === 'AwaitExpression'
            )
        ) {
            report('PATCH_SYNTAX', statement, SL2_TOP_LEVEL_MESSAGE);
        }
    }
    return { tracks, valueBindings };
}

/** Reports groups that no track declares, and groups inside themselves. */
function checkGroups(
    tracks: ReadonlyMap<string, TrackStatement>,
    report: Report,
): void {
    for (const { label, name, suffix } of tracks.values()) {
        const { group } = label.parsed;
        if (!suffix || group === null) {
            continue;
        }
        if (!tracks.has(group)) {
            report(
                'TRACK_LABEL',
                suffix,
                `\`${label.raw}\`: there is no track named ${group}`,
            );
            continue;
        }
        const visited = new Set<string>([name.value]);
        let cursor: string | null = group;
        while (cursor !== null) {
            if (visited.has(cursor)) {
                report(
                    'TRACK_LABEL',
                    suffix,
                    `\`${label.raw}\`: ${name.value} plays back into ${cursor} (group cycle)`,
                );
                break;
            }
            visited.add(cursor);
            cursor = tracks.get(cursor)?.label.parsed.group ?? null;
        }
    }
}

function analyzeBinding(
    node: InlineBindingExpression,
    resolved: HoistResolution,
    report: Report,
): AnalyzedBinding | null {
    if (!isIdentifier(node.id)) {
        report(
            'INLINE_BINDING',
            { end: node.operatorEnd, start: node.operatorStart },
            BINDING_MESSAGES.NOT_A_NAME,
        );
        return null;
    }
    if ('error' in resolved) {
        report('INLINE_BINDING', node, resolved.error);
        return null;
    }
    const type = writtenType(node.typeAnnotation);
    return {
        hoist: resolved.target,
        name: node.id.name,
        nameEnd: node.id.end,
        nameStart: node.id.start,
        node,
        typeSpan: type ? { end: type.end, start: type.start } : null,
    };
}

/** `text` for a message, or `…` when it is too long to quote. */
function quoted(text: string): string {
    return text.length > 40 || text.includes('\n') ? '…' : text;
}

/** Whether `node` is a statement that is a `:=` and nothing more. */
function isWholeBinding(node: ShorelineNode): boolean {
    return (
        node.type === 'ExpressionStatement' &&
        isInlineBindingExpression(node.expression) &&
        isIdentifier(node.expression.id)
    );
}

/**
 * The error for a `:=` that is a whole statement or a track's whole value. A
 * label before it reads as the name the patch means to declare.
 */
function wholeBindingError(
    node: InlineBindingExpression,
    path: readonly AncestorStep[],
    source: string,
): (SourceSpan & { message: string }) | null {
    // A type around it is erased, so it is as whole as what holds the type.
    let at = path.findLastIndex(
        ({ node: around }) => !VALUE_WRAPPERS.has(around.type),
    );
    // Each item of a comma list is as whole as the list.
    const listed = path[at]?.node.type === 'SequenceExpression';
    if (listed) {
        at -= 1;
    }
    const holder = path[at]?.node;
    const outer = path[at - 1]?.node;
    const declared = source.slice(node.start, node.operatorStart).trimEnd();
    const value = quoted(source.slice(node.right.start, node.right.end));
    const end = node.operatorEnd;
    const intro = '`:=` names a value inside a larger expression, not a whole';
    if (isTrackStatement(holder)) {
        const { label, name } = holder;
        const sl2 =
            path[0]?.node.type === 'Program' && path[0].node.dialect === 'sl2';
        const named =
            !sl2 && label.raw === name.value && !node.typeAnnotation
                ? `\`const ${label.raw}: ${declared} = ${value}\` to name the value, or `
                : '';
        return {
            end,
            message: `${intro} track. Write ${named}\`${label.raw}: ${value}\` for a track.`,
            start: label.start,
        };
    }
    if (isValueBindingStatement(holder)) {
        return {
            end,
            message: `${intro} binding. Write \`${holder.label.raw}: ${value}\`.`,
            start: holder.label.start,
        };
    }
    if (holder?.type !== 'ExpressionStatement') {
        return null;
    }
    const labeled =
        outer?.type === 'LabeledStatement' && !node.typeAnnotation
            ? outer
            : null;
    const name = labeled ? `${labeled.label.name}: ${declared}` : declared;
    return {
        end,
        message: `${intro} statement. Write \`const ${name} = ${value}\`.`,
        start: listed ? node.start : (labeled ?? holder).start,
    };
}

/** The error for the name `node` declares, if it cannot be declared. */
function declaredNameError(
    node: ShorelineNode,
    parent: ShorelineNode | null,
    scopes: ScopeIndex,
    source: string,
): ReturnType<typeof generatedNameError> {
    return isIdentifier(node) &&
        parent?.type !== 'TSEnumMember' &&
        scopes.resolve(node)?.node === node
        ? generatedNameError(node, source)
        : null;
}

const TRACK_CALL_MESSAGE =
    "`.track(…)` sets how a track mixes, so it goes only on a track's whole value, as in `lead: $saw('c3').track({ gain: 2 })`.";

/** The method that `call` calls, if it calls one by its dotted name. */
function calledMethod(call: ShorelineNode): DotMember | null {
    return call.type === 'CallExpression' ? dotMember(call.callee) : null;
}

/**
 * The `.track(…)` call that gives each track its whole value, where one does:
 * the value itself, or what its `.scope(…)` calls are made on.
 */
function trackValueCalls(program: Program): Set<ShorelineNode> {
    return new Set(
        program.body.filter(isTrackStatement).flatMap(({ body }) => {
            let value = unwrapAssertions(body);
            let method = calledMethod(value);
            while (method?.name === 'scope') {
                value = unwrapAssertions(method.object);
                method = calledMethod(value);
            }
            return method?.name === 'track' ? [value] : [];
        }),
    );
}

const LOOP_TYPES = new Set([
    'DoWhileStatement',
    'ForInStatement',
    'ForOfStatement',
    'ForStatement',
    'WhileStatement',
]);

/** Whether `node` (a `break`/`continue`) targets a statement inside its enclosing `BlockExpression`. */
function escapesBlockExpression(
    node: ShorelineNode,
    path: readonly { node: ShorelineNode }[],
): boolean {
    const targetLabel =
        'label' in node && node.label && isIdentifier(node.label)
            ? node.label.name
            : null;
    for (let i = path.length - 1; i >= 0; i--) {
        const step = path[i].node;
        if (isBlockExpression(step)) {
            return true;
        }
        if (isFunction(step)) {
            return false;
        }
        if (targetLabel !== null) {
            if (
                step.type === 'LabeledStatement' &&
                step.label.name === targetLabel
            ) {
                return false;
            }
        } else if (
            LOOP_TYPES.has(step.type) ||
            (node.type === 'BreakStatement' && step.type === 'SwitchStatement')
        ) {
            return false;
        }
    }
    return false;
}

/** Reports what is wrong with single nodes, and returns the `:=` bindings. */
function checkNodes(
    program: Program,
    source: string,
    report: Report,
): AnalyzedBinding[] {
    const bindings: AnalyzedBinding[] = [];
    const hoists = hoistsIn(program);
    const scopes = buildScopes(program);
    const trackValues = trackValueCalls(program);
    walkAst(program, (node, parent, _key, path) => {
        if (
            node.type === 'CallExpression' &&
            node.callee.type === 'MemberExpression' &&
            calledMethod(node)?.name === 'track' &&
            !trackValues.has(node)
        ) {
            report('TRACK_CALL', node.callee.property, TRACK_CALL_MESSAGE);
        }
        const misplaced = functionOnlyError(node, source);
        const enclosingBoundary = () => {
            for (let i = path.length - 1; i >= 0; i--) {
                const step = path[i].node;
                if (isFunction(step) || isBlockExpression(step)) {
                    return step;
                }
            }
            return null;
        };
        const boundaryError = () => {
            if (node.type === 'YieldExpression') {
                const enclosing = enclosingBoundary();
                if (enclosing && isBlockExpression(enclosing)) {
                    return {
                        end: node.end,
                        message:
                            '`yield` is not allowed inside a block expression.',
                        start: node.start,
                    };
                }
            }
            if (
                (node.type === 'BreakStatement' ||
                    node.type === 'ContinueStatement') &&
                escapesBlockExpression(node, path)
            ) {
                const kw =
                    node.type === 'BreakStatement' ? 'break' : 'continue';
                return {
                    end: node.end,
                    message: `\`${kw}\` cannot jump out of a block expression.`,
                    start: node.start,
                };
            }
            if (!misplaced) {
                return null;
            }
            const enclosing = enclosingBoundary();
            if (enclosing === null) {
                return misplaced;
            }
            if (isBlockExpression(enclosing)) {
                return {
                    ...misplaced,
                    message:
                        node.type === 'ReturnStatement'
                            ? '`return` is not allowed inside a block expression; the last expression is returned automatically.'
                            : '`await` is not allowed inside a block expression.',
                };
            }
            return null;
        };
        const error =
            importError(node, parent) ||
            (parent === program && exportError(node, source)) ||
            boundaryError() ||
            namedValueError(node, source);
        if (error) {
            report('PATCH_SYNTAX', error, error.message);
        }
        const nameError = declaredNameError(node, parent, scopes, source);
        if (nameError) {
            report('GENERATED_NAME', nameError, nameError.message);
        }
        // Value bindings (`~name: expr`) are top-level only.
        if (isValueBindingStatement(node) && parent !== program) {
            report(
                'TRACK_LABEL',
                node.label,
                `\`${node.label.raw}\`: value bindings only go at the top level of a patch; use \`const\` inside blocks`,
            );
        } else if (
            // The error for a lone `:=` covers the label before it.
            node.type === 'LabeledStatement' &&
            parent !== program &&
            !isWholeBinding(node.body)
        ) {
            const { label } = node;
            report(
                'TRACK_LABEL',
                label,
                `\`${label.name}\`: labels declare tracks, so they only go at the top level of a patch`,
            );
        } else if (isInvalidPatternQuote(node)) {
            report('PATTERN_QUOTE', node, patternQuoteMessage(node));
        } else if (isInlineBindingExpression(node)) {
            const binding = analyzeBinding(node, hoists.get(node)!, report);
            const whole = binding && wholeBindingError(node, path, source);
            if (binding) {
                bindings.push(binding);
            }
            if (whole) {
                report('WHOLE_BINDING', whole, whole.message);
            }
        }
    });
    return bindings;
}

/**
 * Finds what is wrong with a patch that its syntax and types do not show. Text
 * that does not parse has only its syntax error.
 */
export function validateShorelineAst({
    diagnostics: initial,
    program,
    source,
}: Pick<ParseResult, 'diagnostics' | 'program' | 'source'>): ValidationResult {
    const diagnostics = [...initial];
    const loose = program.body.filter((statement) => statement.loose);
    const report: Report = (code, at, message) => {
        if (!loose.some((s) => s.start <= at.start && at.start < s.end)) {
            diagnostics.push(diagnostic(code, at, message));
        }
    };

    const bindings = checkNodes(program, source, report);
    for (const error of bindingUseErrors(program, bindings)) {
        report('INLINE_BINDING', error, error.message);
    }
    const { tracks: validTrackByName, valueBindings: validValueBindingByName } =
        readTopLevelLabels(
            program,
            source,
            declaredNames(program, bindings),
            report,
        );
    checkGroups(validTrackByName, report);
    diagnostics.sort((a, b) => a.start - b.start || a.end - b.end);

    return {
        bindings,
        diagnostics,
        validTrackByName,
        validTracks: [...validTrackByName.values()],
        validValueBindingByName,
        validValueBindings: [...validValueBindingByName.values()],
    };
}
