import { SpanMapFeature, type SpanMapSegment } from 'typescript-7/ast';
import {
    isInlineBindingExpression,
    isInvalidPatternQuote,
    isTrackStatement,
    outerRange,
    type InlineBindingExpression,
    type ShorelineNode,
    type SourceSpan,
    type TrackStatement,
} from './ast';
import { readBrokenText, writeBrokenText } from './brokenText';
import { typeIsReadEarly } from './bindingUses';
import type { AnalyzedBinding, HoistTarget } from './hoistAnalysis';
import type { BrokenStatement, ParseResult } from './parser';
import { buildScopes, type ScopeIndex } from './scope';
import {
    topLevelConstBinding,
    topLevelGlobalCall,
    type TopLevelConstBinding,
    type TopLevelGlobalCall,
} from './topLevelStatements';
import {
    LET_DECL_FEATURES,
    PatchSpanMap,
    SL_BIND_FN,
    SL_EXPECTED_TYPE,
    SL_MIXER_FN,
    SL_TRACK_FN,
    SpanEmitter,
    trackValueName,
} from './spanEmitter';
import {
    lowerSlots,
    type LoweredSlotsResult,
    type SlotLoweringHost,
} from './slotLowering';
import { slotPieces } from './slots/shapes';
import type { PatchDocumentTree } from './slotTree';
import { trackMixerOf, trackTypeOf } from './trackTypes';
import type { TrackLabel } from './trackLabels';
import {
    backtickedPattern,
    validateShorelineAst,
    type ValidationResult,
} from './validator';

export {
    SHORELINE_PRELUDE_DTS,
    SL_BIND_FN,
    SL_IN_FN,
    SL_MIXER_FN,
    SL_SLOT_FN,
    SL_TRACK_FN,
    projectOriginalPosition,
} from './spanEmitter';
import { resultsOf } from './nodeQueries';
import { walkAst } from './walk';

/** For the checker, as a whole module, or to run, one slot at a time. */
type LowerMode = 'check' | 'runtime';

export type { LoweredSlotsResult } from './slotLowering';

export interface TrackCallSpan {
    label: TrackLabel;
    labelStart: number;
    labelEnd: number;
    virtualStart: number;
    virtualEnd: number;
    /** Where the patch has the track's value. */
    valueStart: number;
}

export interface LoweredResult {
    code: string;
    spanMap: PatchSpanMap;
    segments: readonly SpanMapSegment[];
    trackCallSpans: TrackCallSpan[];
    /** The lowered text that declares each valid track's name. */
    trackDeclarations: readonly SourceSpan[];
    /** The type that each name lowered code gives an expected type stands for. */
    expectedTypeNames: ReadonlyMap<string, string>;
    validation: ValidationResult;
}

const BINDING_SITE_FEATURES =
    SpanMapFeature.Hover |
    SpanMapFeature.Completion |
    SpanMapFeature.References |
    SpanMapFeature.Rename |
    SpanMapFeature.SemanticTokens;

const PATTERN_QUOTE_ATOM_FEATURES =
    SpanMapFeature.Hover |
    SpanMapFeature.SignatureHelp |
    SpanMapFeature.Completion;

/** Values whose type the code around them shapes. */
const SHAPED_VALUES: ReadonlySet<string> = new Set([
    'ArrayExpression',
    'ArrowFunctionExpression',
    'FunctionExpression',
    'ObjectExpression',
    'TemplateLiteral',
]);

/**
 * Whether the value of `binding` can take a shape from the type its place
 * expects: a list, object, function or string. Any other value, such as a
 * call, has the same type wherever it is.
 */
export function takesExpectedType(binding: InlineBindingExpression): boolean {
    return resultsOf(binding.right).some(
        (value) =>
            (isInlineBindingExpression(value) && takesExpectedType(value)) ||
            SHAPED_VALUES.has(value.type) ||
            (value.type === 'Literal' &&
                typeof (value as { value?: unknown }).value === 'string'),
    );
}

/** Values that `satisfies` takes whole without parentheses around them. */
const SATISFIES_OPERANDS: ReadonlySet<string> = new Set([
    'ArrayExpression',
    'AwaitExpression',
    'CallExpression',
    'ChainExpression',
    'ClassExpression',
    'FunctionExpression',
    'Identifier',
    'InvalidPatternQuote',
    'Literal',
    'MemberExpression',
    'NewExpression',
    'ObjectExpression',
    'TaggedTemplateExpression',
    'TemplateLiteral',
    'ThisExpression',
    'TSNonNullExpression',
    'UnaryExpression',
    'UpdateExpression',
]);

/** Generated text around a hoist target, outside its declarations. */
const HOIST_WRAPPERS: Record<HoistTarget['kind'], [string, string]> = {
    arrow: ['{ ', '; }'],
    braceless: ['{ ', ' }'],
    branch: ['(() => { ', '; })()'],
    statement: ['', ''],
};

/** Writes one patch as TypeScript. */
class PatchLowerer implements SlotLoweringHost {
    readonly emitter: SpanEmitter;
    readonly trackCallSpans: TrackCallSpan[] = [];
    readonly trackDeclarations: SourceSpan[] = [];
    private readonly source: string;
    private readonly scopes: ScopeIndex;
    private readonly trackIndexes: ReadonlyMap<TrackStatement, number>;
    readonly topLevelConst: ReadonlyMap<ShorelineNode, TopLevelConstBinding>;
    readonly topLevelCalls: ReadonlyMap<ShorelineNode, TopLevelGlobalCall>;
    private readonly bindings: ReadonlyMap<ShorelineNode, AnalyzedBinding>;
    private readonly hoists: ReadonlyMap<ShorelineNode, AnalyzedBinding[]>;
    readonly expectedTypeNames = new Map<string, string>();
    private readonly expectedNames = new Map<InlineBindingExpression, string>();
    private readonly expectedNamesIn = new Map<
        ShorelineNode,
        Map<string, string>
    >();

    constructor(
        private readonly parsed: ParseResult,
        private readonly mode: LowerMode,
        private readonly validation: ValidationResult,
        private readonly expectedTypes: ExpectedTypes,
    ) {
        this.source = parsed.source;
        this.scopes = buildScopes(parsed.program);
        this.emitter = new SpanEmitter(parsed.source);
        this.trackIndexes = new Map(
            validation.validTracks.map((track, index) => [track, index]),
        );
        const topLevelConst = new Map<ShorelineNode, TopLevelConstBinding>();
        const topLevelCalls = new Map<ShorelineNode, TopLevelGlobalCall>();
        for (const stmt of parsed.program.body) {
            const binding = topLevelConstBinding(stmt);
            if (binding) {
                topLevelConst.set(stmt, binding);
                continue;
            }
            const call = topLevelGlobalCall(stmt, this.scopes);
            if (call) {
                topLevelCalls.set(stmt, call);
            }
        }
        this.topLevelConst = topLevelConst;
        this.topLevelCalls = topLevelCalls;
        const { bindings } = validation;
        this.bindings = new Map(bindings.map((b) => [b.node, b]));
        this.hoists = Map.groupBy(bindings, ({ hoist }) => hoist.node);
    }

    /** Writes the whole patch for the checker. */
    emitCheckedPatch(): void {
        let cursor = 0;
        for (const { broken, end, node, start } of slotPieces(this.parsed)) {
            this.emitter.writeVerbatim(cursor, start);
            if (broken) {
                this.emitBroken(broken);
            } else if (node) {
                this.emitRange(node, node);
            }
            cursor = end;
        }
        this.emitter.writeVerbatim(cursor, this.source.length);
        this.emitCheckerText();
    }

    /**
     * Makes the patch a module with its tracks' names. It goes last, so that a
     * comment for the checker can be the first thing in the file.
     */
    private emitCheckerText(): void {
        const { emitter } = this;
        emitter.writeSynthetic('\nexport {};\n');
        this.validation.validTracks.forEach((track) => {
            const start = emitter.code.length;
            const type = trackTypeOf(track.body, this.scopes);
            emitter.writeSynthetic('declare const ');
            emitter.writeVerbatim(track.name.start, track.name.end);
            emitter.writeSynthetic(`: ${type};\n`);
            this.trackDeclarations.push({ end: emitter.code.length, start });
        });
    }

    /** Nodes inside `root`, or `root` itself, that are not written as they are. */
    private rewrittenNodes(
        root: ShorelineNode,
        hoisted: ShorelineNode | null,
    ): ShorelineNode[] {
        const found: ShorelineNode[] = [];
        walkAst(root, (node) => {
            if (
                (node !== hoisted && this.hoists.has(node)) ||
                isTrackStatement(node) ||
                isInlineBindingExpression(node) ||
                isInvalidPatternQuote(node)
            ) {
                found.push(node);
                return false;
            }
        });
        return found.sort((a, b) => a.start - b.start || b.end - a.end);
    }

    /**
     * Writes `range`, whose nodes are all in `root`. The declarations that go
     * before or around `hoisted` are written already.
     */
    emitRange(
        root: ShorelineNode,
        range: SourceSpan,
        hoisted: ShorelineNode | null = null,
    ): void {
        let cursor = range.start;
        for (const node of this.rewrittenNodes(root, hoisted)) {
            const hoist = node === hoisted ? undefined : this.hoists.get(node);
            const replaced = hoist?.[0].hoist ?? node;
            // Shorthand properties hold one node twice.
            if (replaced.start < cursor) {
                continue;
            }
            this.emitter.writeVerbatim(cursor, replaced.start);
            if (hoist) {
                this.emitHoist(hoist);
            } else {
                this.emitNode(node);
            }
            cursor = replaced.end;
        }
        this.emitter.writeVerbatim(cursor, range.end);
    }

    /** The expected type of `node` as lowered code names it, if it has one. */
    private expectedOf(node: InlineBindingExpression): string | undefined {
        const binding = this.bindings.get(node);
        return this.mode === 'check' &&
            binding &&
            !binding.typeSpan &&
            takesExpectedType(node)
            ? this.expectedTypes.get(node)
            : undefined;
    }

    /**
     * Declares each expected type of `bindings` once in the scope their names
     * are declared in, where any name it uses is in scope. Every value that
     * expects one type then expects the same type, which tsc compares with
     * once.
     */
    private emitExpectedTypes(bindings: readonly AnalyzedBinding[]): void {
        const { hoist } = bindings[0];
        const scope =
            hoist.kind === 'statement'
                ? (this.scopes.parentOf(hoist.node) ?? hoist.node)
                : hoist.node;
        let names = this.expectedNamesIn.get(scope);
        if (!names) {
            names = new Map();
            this.expectedNamesIn.set(scope, names);
        }
        for (const { node } of bindings) {
            const type = this.expectedOf(node);
            if (type === undefined) {
                continue;
            }
            let name = names.get(type);
            if (name === undefined) {
                name = `${SL_EXPECTED_TYPE}${this.expectedTypeNames.size}`;
                names.set(type, name);
                this.expectedTypeNames.set(name, type);
                this.emitter.writeSynthetic(`type ${name} = ${type}; `);
            }
            this.expectedNames.set(node, name);
        }
    }

    private emitHoistDecls(bindings: readonly AnalyzedBinding[]): void {
        for (const binding of bindings) {
            const { nameEnd, nameStart, typeSpan } = binding;
            this.emitter.writeSynthetic('let ');
            this.emitter.writeVerbatim(nameStart, nameEnd, LET_DECL_FEATURES);
            if (typeSpan) {
                this.emitter.writeSynthetic(': ');
                this.emitter.writeVerbatim(typeSpan.start, typeSpan.end);
            } else if (
                this.mode === 'check' &&
                typeIsReadEarly(binding, this.scopes)
            ) {
                this.emitter.writeSynthetic(': any');
            }
            this.emitter.writeSynthetic('; ');
        }
    }

    private emitHoist(bindings: readonly AnalyzedBinding[]): void {
        const { hoist: target } = bindings[0];
        const [before, after] = HOIST_WRAPPERS[target.kind];
        this.emitter.writeSynthetic(before);
        this.emitExpectedTypes(bindings);
        this.emitHoistDecls(bindings);
        if (target.kind === 'arrow' || target.kind === 'branch') {
            this.emitter.writeSynthetic('return ');
        }
        this.emitRange(target.node, target, target.node);
        this.emitter.writeSynthetic(after);
    }

    private emitNode(node: ShorelineNode): void {
        if (isTrackStatement(node)) {
            this.emitTrack(node);
        } else if (isInlineBindingExpression(node)) {
            this.emitBinding(node);
        } else if (isInvalidPatternQuote(node)) {
            this.emitter.writeAtom(
                backtickedPattern(node),
                node.start,
                node.end,
                PATTERN_QUOTE_ATOM_FEATURES,
            );
        }
    }

    private emitBinding(node: InlineBindingExpression): void {
        const binding = this.bindings.get(node);
        const value = outerRange(node.right);
        if (!binding) {
            this.emitRange(node.right, value);
            return;
        }
        const bind = this.mode === 'check' && !binding.typeSpan;
        const expected = this.expectedNames.get(node);
        // Without parentheses where it can be: tsc offers no strings inside them.
        const bracket =
            expected !== undefined &&
            value.start === node.right.start &&
            !SATISFIES_OPERANDS.has(node.right.type);
        this.emitter.writeSynthetic('(');
        this.emitter.writeVerbatim(
            binding.nameStart,
            binding.nameEnd,
            BINDING_SITE_FEATURES,
        );
        this.emitter.writeSynthetic(bind ? ` = ${SL_BIND_FN}(` : ' = ');
        this.emitter.writeSynthetic(bracket ? '(' : '');
        this.emitRange(node.right, value);
        this.emitter.writeSynthetic(bracket ? ')' : '');
        this.emitter.writeSynthetic(
            expected === undefined ? '' : ` satisfies ${expected}`,
        );
        this.emitter.writeSynthetic(bind ? '))' : ')');
    }

    private emitTrack(track: TrackStatement): void {
        const { emitter } = this;
        const index = this.trackIndexes.get(track);
        const body = outerRange(track.body);
        const semicolon =
            track.end > body.end && this.source[track.end - 1] === ';';
        const writeValue = () => {
            emitter.writeVerbatim(track.colonEnd, body.start);
            this.emitRange(track.body, body);
            emitter.writeSynthetic(semicolon ? ')' : ');');
            emitter.writeVerbatim(body.end, track.end);
        };
        if (index === undefined) {
            emitter.writeSynthetic('void (');
            writeValue();
        } else {
            this.emitTrackCall(track, index, writeValue);
        }
    }

    /** Writes a track's call. `writeValue` writes its value and the call's end. */
    emitTrackCall(
        track: TrackStatement,
        index: number,
        writeValue: () => void,
    ): void {
        const { emitter } = this;
        const { body, label, suffix } = track;
        const { group } = label.parsed;
        if (
            this.mode === 'check' &&
            group !== null &&
            suffix &&
            this.validation.validTrackByName.has(group)
        ) {
            emitter.writeSynthetic('void ');
            emitter.writeVerbatim(suffix.start, suffix.end);
            emitter.writeSynthetic('; ');
        }
        const virtualStart = emitter.code.length;
        // The checker and the run are told a track's kind by the function it
        // is given to.
        const call = trackMixerOf(body, this.scopes)
            ? SL_MIXER_FN
            : SL_TRACK_FN;
        emitter.writeSynthetic(
            `const ${trackValueName(index)} = ${call}(${index},`,
        );
        writeValue();
        this.trackCallSpans.push({
            label: label.parsed,
            labelEnd: label.end,
            labelStart: label.start,
            valueStart: outerRange(body).start,
            virtualEnd: emitter.code.length,
            virtualStart,
        });
    }

    /**
     * Writes text that does not parse as it stands, closed off so that the
     * statements after it are read on their own. Its tracks are declared for
     * the rest of the patch.
     */
    private emitBroken(span: BrokenStatement): void {
        if (span.tooDeep) {
            // tsc would take minutes to check it.
            return;
        }
        const tracks = this.validation.validTracks.filter(
            ({ start }) => span.start <= start && start < span.end,
        );
        const firstStart = tracks[0]?.start ?? span.end;
        if (firstStart > span.start) {
            const text = readBrokenText(this.source, {
                end: firstStart,
                start: span.start,
            });
            writeBrokenText(this.emitter, text, ';');
        }
        tracks.forEach((track, i) => {
            const end = tracks[i + 1]?.start ?? span.end;
            const text = readBrokenText(this.source, {
                end,
                start: track.colonEnd,
            });
            this.emitTrackCall(track, this.trackIndexes.get(track)!, () =>
                writeBrokenText(this.emitter, text, ');'),
            );
        });
    }
}

/**
 * The type that the code around each `:=` with no written type expects of its
 * value, as TypeScript, where it expects one and it is not the value's own.
 */
export type ExpectedTypes = ReadonlyMap<InlineBindingExpression, string>;

/**
 * Lowers a parsed patch to TypeScript for the checker, as a module with the
 * tracks' names declared, mapping every position back to the patch. It puts
 * each track and `:=` name as the run does (`lowerSlotsForRuntime`). The
 * value of each `:=` in `expectedTypes` satisfies that type, and its name
 * keeps the value's own type.
 */
export function lowerShoreline(
    parsed: ParseResult,
    validation: ValidationResult = validateShorelineAst(parsed),
    expectedTypes: ExpectedTypes = new Map(),
): LoweredResult {
    const lowerer = new PatchLowerer(
        parsed,
        'check',
        validation,
        expectedTypes,
    );
    lowerer.emitCheckedPatch();
    const { emitter, expectedTypeNames, trackCallSpans, trackDeclarations } =
        lowerer;
    return {
        code: emitter.code,
        expectedTypeNames,
        segments: emitter.segments,
        spanMap: new PatchSpanMap(emitter.segments, parsed.source),
        trackCallSpans,
        trackDeclarations,
        validation,
    };
}

/**
 * Lowers the valid top-level slots of `tree` for isolated runtime execution,
 * skipping broken and errored slots while preserving exact `SpanMap`
 * positions back to `tree.source`.
 */
export function lowerSlotsForRuntime(
    tree: PatchDocumentTree,
): LoweredSlotsResult {
    return lowerSlots(
        tree,
        new PatchLowerer(tree.parsed, 'runtime', tree.validation, new Map()),
    );
}
