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
import { BrokenNames, writeBrokenText } from './brokenText';
import { typeIsReadEarly } from './bindingUses';
import type { AnalyzedBinding, HoistTarget } from './hoistAnalysis';
import type { BrokenStatement, ParseResult } from './parser';
import { buildScopes, type ScopeIndex } from './scope';
import {
    LET_DECL_FEATURES,
    PatchSpanMap,
    SL_BIND_FN,
    SL_TRACK_FN,
    SpanEmitter,
    trackValueName,
} from './spanEmitter';
import {
    callsReadToGoOn,
    cyclicTrackTypes,
    tapTypeOf,
    typeOfName,
} from './trackCycles';
import type { TrackLabel } from './trackLabels';
import {
    backtickedPattern,
    validateShorelineAst,
    type ValidationResult,
} from './validator';

export {
    SHORELINE_PRELUDE_DTS,
    SL_BIND_FN,
    SL_TAP_TYPE,
    SL_TRACK_FN,
    projectOriginalPosition,
} from './spanEmitter';
import { walkAst } from './walk';

export type LowerMode = 'check' | 'runtime';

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

/** Generated text around a hoist target, outside its declarations. */
const HOIST_WRAPPERS: Record<HoistTarget['kind'], [string, string]> = {
    arrow: ['{ ', '; }'],
    braceless: ['{ ', ' }'],
    branch: ['(() => { ', '; })()'],
    statement: ['', ''],
};

/** Writes one patch as TypeScript. */
class PatchLowerer {
    readonly emitter: SpanEmitter;
    readonly trackCallSpans: TrackCallSpan[] = [];
    readonly trackDeclarations: SourceSpan[] = [];
    private readonly source: string;
    private readonly scopes: ScopeIndex;
    private readonly trackIndexes: ReadonlyMap<TrackStatement, number>;
    private readonly bindings: ReadonlyMap<ShorelineNode, AnalyzedBinding>;
    private readonly hoists: ReadonlyMap<ShorelineNode, AnalyzedBinding[]>;
    private readonly brokenNames: BrokenNames;

    constructor(
        private readonly parsed: ParseResult,
        private readonly mode: LowerMode,
        private readonly validation: ValidationResult,
    ) {
        this.source = parsed.source;
        this.scopes = buildScopes(parsed.program);
        this.emitter = new SpanEmitter(parsed.source);
        this.brokenNames = new BrokenNames(this.emitter, this.scopes);
        this.trackIndexes = new Map(
            validation.validTracks.map((track, index) => [track, index]),
        );
        const { bindings } = validation;
        this.bindings = new Map(bindings.map((b) => [b.node, b]));
        this.hoists = Map.groupBy(bindings, ({ hoist }) => hoist.node);
    }

    emitPatch(): void {
        const { broken, program } = this.parsed;
        const pieces: (SourceSpan & { emit: () => void })[] = [
            ...broken.map((span) => ({
                emit: () => this.emitBroken(span),
                end: span.end,
                start: span.start,
            })),
            ...program.body
                .filter(
                    ({ start }) =>
                        !broken.some((b) => b.start <= start && start < b.end),
                )
                .map((node) => ({
                    emit: () => this.emitRange(node, node),
                    end: node.end,
                    start: node.start,
                })),
        ];
        pieces.sort((a, b) => a.start - b.start);
        let cursor = 0;
        for (const { emit, end, start } of pieces) {
            this.emitter.writeVerbatim(cursor, start);
            emit();
            cursor = end;
        }
        this.emitter.writeVerbatim(cursor, this.source.length);
        if (this.mode === 'check') {
            this.emitCheckerText();
        }
    }

    /**
     * Makes the patch a module with its tracks' names. It goes last, so that a
     * comment for the checker can be the first thing in the file.
     */
    private emitCheckerText(): void {
        const { emitter } = this;
        emitter.writeSynthetic('\nexport {};\n');
        const fixedTypes = cyclicTrackTypes(
            this.parsed.program,
            this.validation.validTracks,
        );
        this.validation.validTracks.forEach((track, index) => {
            const start = emitter.code.length;
            const type =
                fixedTypes.get(track) ??
                tapTypeOf(typeOfName(trackValueName(index)));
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
                isInvalidPatternQuote(node) ||
                (this.mode === 'check' &&
                    callsReadToGoOn(node, this.scopes).length > 0)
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
    private emitRange(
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

    private emitHoist(bindings: readonly AnalyzedBinding[]): void {
        const { hoist: target } = bindings[0];
        const [before, after] = HOIST_WRAPPERS[target.kind];
        this.emitter.writeSynthetic(before);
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
        } else {
            this.emitCalls(node);
        }
    }

    /** Writes `node` so that the checker does not read what its calls call. */
    private emitCalls(node: ShorelineNode): void {
        const calls = callsReadToGoOn(node, this.scopes);
        const list =
            node.type === 'SequenceExpression' ? node.expressions : null;
        const parts =
            list ??
            (node.type === 'ExpressionStatement' ? [node.expression] : []);
        let cursor = node.start;
        for (const part of parts) {
            const { end, start } = outerRange(part);
            this.emitter.writeVerbatim(cursor, start);
            // The last value of a list is the list's own.
            const [before, after] = !calls.includes(part)
                ? ['', '']
                : part === list?.at(-1)
                  ? ['(', ')']
                  : ['void ', ''];
            this.emitter.writeSynthetic(before);
            this.emitRange(part, { end, start });
            this.emitter.writeSynthetic(after);
            cursor = end;
        }
        this.emitter.writeVerbatim(cursor, node.end);
    }

    private emitBinding(node: InlineBindingExpression): void {
        const binding = this.bindings.get(node);
        const value = outerRange(node.right);
        if (!binding) {
            this.emitRange(node.right, value);
            return;
        }
        const bind = this.mode === 'check' && !binding.typeSpan;
        this.emitter.writeSynthetic('(');
        this.emitter.writeVerbatim(
            binding.nameStart,
            binding.nameEnd,
            BINDING_SITE_FEATURES,
        );
        this.emitter.writeSynthetic(bind ? ` = ${SL_BIND_FN}(` : ' = ');
        this.emitRange(node.right, value);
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
    private emitTrackCall(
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
        emitter.writeSynthetic(
            `const ${trackValueName(index)} = ${SL_TRACK_FN}(${index},`,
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
     * statements after it are read on their own. Its tracks and `:=` names are
     * declared for the rest of the patch.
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
            const text = this.brokenNames.declare(span, span.start, firstStart);
            writeBrokenText(this.emitter, text, ';');
        }
        tracks.forEach((track, i) => {
            const end = tracks[i + 1]?.start ?? span.end;
            const text = this.brokenNames.declare(span, track.colonEnd, end);
            this.emitTrackCall(track, this.trackIndexes.get(track)!, () =>
                writeBrokenText(this.emitter, text, ');'),
            );
        });
    }
}

/**
 * Lowers a parsed patch to TypeScript: for the checker, as a module with the
 * tracks' names declared, or to run. Both put each track and `:=` name the same
 * way, and map every position back to the patch.
 */
export function lowerShoreline(
    parsed: ParseResult,
    mode: LowerMode,
    validation: ValidationResult = validateShorelineAst(parsed),
): LoweredResult {
    const lowerer = new PatchLowerer(parsed, mode, validation);
    lowerer.emitPatch();
    const { emitter, trackCallSpans, trackDeclarations } = lowerer;
    return {
        code: emitter.code,
        segments: emitter.segments,
        spanMap: new PatchSpanMap(emitter.segments, parsed.source),
        trackCallSpans,
        trackDeclarations,
        validation,
    };
}
