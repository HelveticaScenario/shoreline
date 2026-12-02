import { SpanMap, SpanMapFeature, type SpanMapSegment } from 'typescript-7/ast';
import {
    forEachChildNode,
    isInlineBindingExpression,
    isInvalidPatternQuote,
    isTrackStatement,
    type InlineBindingExpression,
    type ParseResult,
    type ShorelineDiagnostic,
    type ShorelineNode,
    type TrackStatement,
} from './ast';
import { SL_TAP_TYPE, SL_TRACK_FN, SpanEmitter } from './spanEmitter';
import {
    templateBody,
    validateShorelineAst,
    type AnalyzedBinding,
    type HoistTarget,
    type ValidationResult,
} from './validator';

export {
    SHORELINE_PRELUDE_DTS,
    SL_TAP_TYPE,
    SL_TRACK_FN,
    projectOriginalPosition,
} from './spanEmitter';

export type LowerMode = 'check' | 'runtime';

export interface TrackCallSpan {
    index: number;
    name: string;
    labelStart: number;
    labelEnd: number;
    nameStart: number;
    nameEnd: number;
    virtualStart: number;
    virtualEnd: number;
    bodyVirtualStart: number;
    bodyVirtualEnd: number;
}

export interface LoweredResult {
    mode: LowerMode;
    code: string;
    spanMap: SpanMap;
    segments: readonly SpanMapSegment[];
    trackCallSpans: TrackCallSpan[];
    validation: ValidationResult;
    diagnostics: ShorelineDiagnostic[];
}

const LET_DECL_FEATURES =
    SpanMapFeature.Definition |
    SpanMapFeature.References |
    SpanMapFeature.DocumentHighlights |
    SpanMapFeature.Rename |
    SpanMapFeature.DocumentSymbols;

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

/**
 * Lowers a parsed Shoreline patch to virtual TypeScript (`mode: 'check'`) or
 * runtime TypeScript (`mode: 'runtime'`) with a bidirectional `SpanMap`.
 */
export function lowerShoreline(
    parsed: ParseResult,
    mode: LowerMode,
    existingValidation?: ValidationResult,
): LoweredResult {
    const { program, source } = parsed;
    const validation =
        existingValidation ??
        validateShorelineAst(program, source, parsed.diagnostics);

    const emitter = new SpanEmitter(source);
    const trackCallSpans: TrackCallSpan[] = [];

    const trackIndexByNode = new Map<TrackStatement, number>();
    validation.validTracks.forEach((track, index) => {
        trackIndexByNode.set(track, index);
    });

    const bindingByNode = new Map<InlineBindingExpression, AnalyzedBinding>();
    const hoistsByTargetNode = new Map<
        ShorelineNode,
        { hoist: HoistTarget; bindings: AnalyzedBinding[] }
    >();
    for (const binding of validation.bindings) {
        bindingByNode.set(binding.node, binding);
        const existing = hoistsByTargetNode.get(binding.hoist.node);
        if (existing) {
            existing.bindings.push(binding);
        } else {
            hoistsByTargetNode.set(binding.hoist.node, {
                bindings: [binding],
                hoist: binding.hoist,
            });
        }
    }

    if (mode === 'check') {
        emitter.writeSynthetic('export {};\n');
        for (let i = 0; i < validation.validTracks.length; i++) {
            const track = validation.validTracks[i];
            emitter.writeSynthetic('declare const ');
            emitter.writeVerbatim(
                track.name.start,
                track.name.end,
                SpanMapFeature.All,
            );
            emitter.writeSynthetic(`: ${SL_TAP_TYPE}<typeof __sl_t${i}>;\n`);
        }
    }

    const emitLetDecls = (bindings: readonly AnalyzedBinding[]): void => {
        for (const binding of bindings) {
            emitter.writeSynthetic('let ');
            emitter.writeVerbatim(
                binding.nameStart,
                binding.nameEnd,
                LET_DECL_FEATURES,
            );
            if (binding.typeSpan) {
                emitter.writeSynthetic(': ');
                emitter.writeVerbatim(
                    binding.typeSpan.start,
                    binding.typeSpan.end,
                    SpanMapFeature.All,
                );
            }
            emitter.writeSynthetic(';\n');
        }
    };

    const collectDirectRewrites = (
        node: ShorelineNode,
        skipSelfHoist: boolean,
        out: ShorelineNode[],
    ): void => {
        if (!skipSelfHoist && hoistsByTargetNode.has(node)) {
            out.push(node);
            return;
        }
        if (
            isTrackStatement(node) ||
            isInlineBindingExpression(node) ||
            isInvalidPatternQuote(node)
        ) {
            out.push(node);
            return;
        }
        forEachChildNode(node, (child) => {
            collectDirectRewrites(child, false, out);
        });
    };

    const emitRangeWithChildRewrites = (
        container: ShorelineNode,
        rangeStart: number,
        rangeEnd: number,
        skipContainerSelf: boolean,
    ): void => {
        const rewrites: ShorelineNode[] = [];
        if (skipContainerSelf) {
            forEachChildNode(container, (child) => {
                if (child.start >= rangeStart && child.end <= rangeEnd) {
                    collectDirectRewrites(child, false, rewrites);
                }
            });
        } else {
            collectDirectRewrites(container, false, rewrites);
        }
        rewrites.sort((a, b) => a.start - b.start || b.end - a.end);

        let cursor = rangeStart;
        for (const child of rewrites) {
            if (child.start < cursor) {
                continue;
            }
            emitter.writeVerbatim(cursor, child.start);
            emitNode(child, false);
            cursor = child.end;
        }
        emitter.writeVerbatim(cursor, rangeEnd);
    };

    const emitNode = (node: ShorelineNode, hoistHandled: boolean): void => {
        const hoistEntry = !hoistHandled
            ? hoistsByTargetNode.get(node)
            : undefined;
        if (hoistEntry) {
            const { hoist, bindings } = hoistEntry;
            if (hoist.kind === 'statement') {
                emitLetDecls(bindings);
                emitNode(node, true);
                return;
            }
            if (hoist.kind === 'braceless') {
                emitter.writeSynthetic('{ ');
                emitLetDecls(bindings);
                emitNode(node, true);
                emitter.writeSynthetic(' }');
                return;
            }
            if (hoist.kind === 'arrow') {
                emitter.writeSynthetic('{ ');
                emitLetDecls(bindings);
                emitter.writeSynthetic('return ');
                emitNode(node, true);
                emitter.writeSynthetic('; }');
                return;
            }
            emitter.writeSynthetic('(() => { ');
            emitLetDecls(bindings);
            emitter.writeSynthetic('return ');
            emitNode(node, true);
            emitter.writeSynthetic('; })()');
            return;
        }

        if (isTrackStatement(node)) {
            const trackIdx = trackIndexByNode.get(node);
            const hasTrailingSemi = source
                .slice(node.body.end, node.end)
                .includes(';');
            if (trackIdx === undefined) {
                emitter.writeSynthetic('void (');
                emitRangeWithChildRewrites(
                    node.body,
                    node.body.start,
                    node.body.end,
                    false,
                );
                emitter.writeSynthetic(hasTrailingSemi ? ');' : ')');
                return;
            }

            const virtualStart = emitter.code.length;
            emitter.writeSynthetic(
                `const __sl_t${trackIdx} = ${SL_TRACK_FN}(${trackIdx}, ${JSON.stringify(node.name.value)}, { muted: ${node.prefix.muted}, soloed: ${node.prefix.soloed}`,
            );
            if (node.suffix) {
                if (node.suffix.kind === 'stereo') {
                    emitter.writeSynthetic(`, channel: ${node.suffix.channel}`);
                } else if (node.suffix.kind === 'mono') {
                    emitter.writeSynthetic(
                        `, channel: ${node.suffix.channel}, mono: true`,
                    );
                } else if (
                    node.suffix.kind === 'group' &&
                    validation.validTrackByName.has(node.suffix.value)
                ) {
                    if (mode === 'check') {
                        emitter.writeSynthetic(', group: ');
                        emitter.writeVerbatim(
                            node.suffix.start,
                            node.suffix.end,
                            SpanMapFeature.All,
                        );
                    } else {
                        emitter.writeSynthetic(
                            `, group: ${JSON.stringify(node.suffix.value)}`,
                        );
                    }
                }
            }
            emitter.writeSynthetic(' }, ');
            const bodyVirtualStart = emitter.code.length;
            emitRangeWithChildRewrites(
                node.body,
                node.body.start,
                node.body.end,
                false,
            );
            const bodyVirtualEnd = emitter.code.length;
            emitter.writeSynthetic(hasTrailingSemi ? ');' : ')');
            const virtualEnd = emitter.code.length;

            trackCallSpans.push({
                bodyVirtualEnd,
                bodyVirtualStart,
                index: trackIdx,
                labelEnd: node.label.end,
                labelStart: node.label.start,
                name: node.name.value,
                nameEnd: node.name.end,
                nameStart: node.name.start,
                virtualEnd,
                virtualStart,
            });
            return;
        }

        if (isInlineBindingExpression(node)) {
            const binding = bindingByNode.get(node);
            if (!binding) {
                emitRangeWithChildRewrites(
                    node.right,
                    node.right.start,
                    node.right.end,
                    false,
                );
                return;
            }
            emitter.writeSynthetic('(');
            emitter.writeVerbatim(
                binding.nameStart,
                binding.nameEnd,
                BINDING_SITE_FEATURES,
            );
            emitter.writeSynthetic(' = ');
            emitRangeWithChildRewrites(
                node.right,
                node.right.start,
                node.right.end,
                false,
            );
            emitter.writeSynthetic(')');
            return;
        }

        if (isInvalidPatternQuote(node)) {
            const templateText = `$\`${templateBody(node.body)}\``;
            emitter.writeAtom(
                templateText,
                node.start,
                node.end,
                PATTERN_QUOTE_ATOM_FEATURES,
            );
            return;
        }

        emitRangeWithChildRewrites(node, node.start, node.end, true);
    };

    emitRangeWithChildRewrites(program, 0, source.length, true);

    const spanMap = new SpanMap(emitter.segments);
    return {
        code: emitter.code,
        diagnostics: validation.diagnostics,
        mode,
        segments: emitter.segments,
        spanMap,
        trackCallSpans,
        validation,
    };
}
