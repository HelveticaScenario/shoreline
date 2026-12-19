import type { SpanMapSegment } from 'typescript-7/ast';
import {
    isTrackStatement,
    outerRange,
    type ShorelineNode,
    type SourceSpan,
    type TrackStatement,
} from './ast';
import type { TrackCallSpan } from './lower';
import {
    isTrackSlotKind,
    type PatchDocumentTree,
    type PatchSlotNode,
} from './slotTree';
import {
    PatchSpanMap,
    SL_IN_FN,
    SL_SLOT_FN,
    type SpanEmitter,
} from './spanEmitter';
import type {
    TopLevelConstBinding,
    TopLevelGlobalCall,
} from './topLevelStatements';

export interface LoweredSlotsOptions {
    /**
     * Explicit subset of slot IDs to lower (each must have `validity === 'valid'`).
     * Defaults to all valid slots in `tree`.
     */
    includeSlotIds?: ReadonlySet<string>;
}

export interface LoweredSlotsResult {
    code: string;
    spanMap: PatchSpanMap;
    segments: readonly SpanMapSegment[];
    trackCallSpans: TrackCallSpan[];
    /** Canonical slot IDs emitted into `code`, in execution order. */
    emittedSlotIds: readonly string[];
    tree: PatchDocumentTree;
}

/** The parts of a runtime patch lowerer that slot lowering writes through. */
export interface SlotLoweringHost {
    readonly emitter: SpanEmitter;
    readonly trackCallSpans: TrackCallSpan[];
    readonly topLevelConst: ReadonlyMap<ShorelineNode, TopLevelConstBinding>;
    readonly topLevelCalls: ReadonlyMap<ShorelineNode, TopLevelGlobalCall>;
    emitRange(root: ShorelineNode, range: SourceSpan): void;
    emitTrackCall(
        track: TrackStatement,
        index: number,
        writeValue: () => void,
    ): void;
}

/** Writes each selected slot as its own `__sl_slot(...)` call. */
class SlotLowerer {
    constructor(private readonly host: SlotLoweringHost) {}

    /**
     * Emits only the selected valid slots wrapped in `__sl_slot(...)`,
     * skipping broken/errored slots while preserving exact `SpanMap` segments
     * back to the original patch text.
     */
    emitSelectedSlots(
        tree: PatchDocumentTree,
        include: ReadonlySet<string>,
    ): string[] {
        const emitted: string[] = [];
        let trackCursor = 0;
        for (const slot of tree.slots) {
            if (
                !include.has(slot.id) ||
                slot.validity !== 'valid' ||
                slot.kind === 'type' ||
                !slot.node
            ) {
                continue;
            }
            if (emitted.length > 0) {
                this.host.emitter.writeSynthetic('\n');
            }
            if (this.emitSlotRuntime(slot, trackCursor)) {
                emitted.push(slot.id);
                if (isTrackSlotKind(slot.kind)) {
                    trackCursor += 1;
                }
            }
        }
        return emitted;
    }

    private bindingCaptureCounter = 0;
    private hoistedRuntimeBindings = new Set<string>();

    private emitHoistedBindings(names: readonly string[]): void {
        const fresh = names.filter((n) => !this.hoistedRuntimeBindings.has(n));
        if (fresh.length === 0) {
            return;
        }
        for (const n of fresh) {
            this.hoistedRuntimeBindings.add(n);
        }
        this.host.emitter.writeSynthetic(`let ${fresh.join(', ')};\n`);
    }

    private emitPatternWithoutTypeAnnotation(pattern: ShorelineNode): void {
        const typed = pattern as ShorelineNode & {
            typeAnnotation?: SourceSpan | null;
        };
        if (typed.typeAnnotation) {
            this.host.emitter.writeVerbatim(
                pattern.start,
                typed.typeAnnotation.start,
            );
            return;
        }
        this.host.emitter.writeVerbatim(pattern.start, pattern.end);
    }

    private emitSlotRuntime(slot: PatchSlotNode, trackIndex: number): boolean {
        const { emitter } = this.host;
        const depsJson = JSON.stringify(slot.deps.consts);
        const node = slot.node!;
        const constBinding = this.host.topLevelConst.get(node);
        if (constBinding) {
            const { init, name } = constBinding;
            const initRange = outerRange(init);
            this.emitHoistedBindings([name]);
            emitter.writeSynthetic(
                `${SL_SLOT_FN}(${JSON.stringify(slot.id)}, "const", ${depsJson}, () => { ${name} = ${SL_IN_FN}(${JSON.stringify(name)}, () => (`,
            );
            this.host.emitRange(init, initRange);
            emitter.writeSynthetic(')); });');
            return true;
        }
        if (node.type === 'FunctionDeclaration') {
            // The declaration stays bare so JavaScript hoists it; the empty
            // slot after it fails when its upstream does, so slots that call
            // it are held too.
            this.host.emitRange(node, node);
            emitter.writeSynthetic(
                `\n${SL_SLOT_FN}(${JSON.stringify(slot.id)}, "const", ${depsJson}, () => {});`,
            );
            return true;
        }
        if (
            node.type === 'TSEnumDeclaration' ||
            node.type === 'TSModuleDeclaration'
        ) {
            const { declaredNames } = slot;
            if (declaredNames.length === 1) {
                const name = declaredNames[0];
                const captureVar = `__sl_b_${this.bindingCaptureCounter++}`;
                this.emitHoistedBindings([name]);
                emitter.writeSynthetic(`let ${captureVar};\n`);
                emitter.writeSynthetic(
                    `${SL_SLOT_FN}(${JSON.stringify(slot.id)}, "const", ${depsJson}, () => { ${SL_IN_FN}(${JSON.stringify(name)}, () => {\n`,
                );
                this.host.emitRange(node, node);
                emitter.writeSynthetic(
                    `\n${captureVar} = ${name};\n}); });\nif (${captureVar} !== undefined) { ${name} = ${name} && typeof ${name} === "object" && typeof ${captureVar} === "object" ? Object.assign(${name}, ${captureVar}) : ${captureVar}; }`,
                );
                return true;
            }
            this.host.emitRange(node, node);
            return true;
        }
        if (node.type === 'VariableDeclaration') {
            const { declaredNames } = slot;
            if (declaredNames.length > 0) {
                this.emitHoistedBindings(declaredNames);
                const scopePrefix = slot.name ?? slot.id;
                emitter.writeSynthetic(
                    `${SL_SLOT_FN}(${JSON.stringify(slot.id)}, "const", ${depsJson}, () => { ${SL_IN_FN}(${JSON.stringify(scopePrefix)}, () => {\n`,
                );
                for (const decl of node.declarations) {
                    if (!decl.init) {
                        continue;
                    }
                    const initRange = outerRange(decl.init);
                    emitter.writeSynthetic('(');
                    this.emitPatternWithoutTypeAnnotation(decl.id);
                    emitter.writeSynthetic(' = (');
                    this.host.emitRange(decl.init, initRange);
                    emitter.writeSynthetic('));\n');
                }
                emitter.writeSynthetic('}); });');
                return true;
            }
        }
        const declaredNames = slot.kind === 'const' ? slot.declaredNames : [];
        if (declaredNames.length > 0) {
            const captureVar = `__sl_b_${this.bindingCaptureCounter++}`;
            const namesList = declaredNames.join(', ');
            this.emitHoistedBindings(declaredNames);
            emitter.writeSynthetic(`let ${captureVar};\n`);
            emitter.writeSynthetic(
                `${SL_SLOT_FN}(${JSON.stringify(slot.id)}, "const", ${depsJson}, () => {\n`,
            );
            this.host.emitRange(node, node);
            emitter.writeSynthetic(
                `\n${captureVar} = [${namesList}];\n});\nif (${captureVar}) { [${namesList}] = ${captureVar}; }`,
            );
            return true;
        }
        const globalCall = this.host.topLevelCalls.get(node);
        if (globalCall) {
            const { call, calleeName } = globalCall;
            const callRange = outerRange(call);
            emitter.writeSynthetic(
                `${SL_SLOT_FN}(${JSON.stringify(slot.id)}, ${JSON.stringify(slot.kind)}, ${depsJson}, () => { ${SL_IN_FN}(${JSON.stringify(calleeName)}, () => (`,
            );
            this.host.emitRange(call, callRange);
            emitter.writeSynthetic(')); });');
            return true;
        }
        if (isTrackStatement(node)) {
            const body = outerRange(node.body);
            emitter.writeSynthetic(
                `${SL_SLOT_FN}(${JSON.stringify(slot.id)}, ${JSON.stringify(slot.kind)}, ${depsJson}, () => { `,
            );
            this.host.emitTrackCall(node, trackIndex, () => {
                emitter.writeSynthetic(
                    ` ${SL_IN_FN}(${JSON.stringify(node.label.parsed.name)}, () => (`,
                );
                this.host.emitRange(node.body, body);
                emitter.writeSynthetic(')));');
            });
            emitter.writeSynthetic(' });');
            return true;
        }
        if (slot.kind === 'statement') {
            const nestedVars = slot.declaredNames;
            if (nestedVars.length > 0) {
                const captureVar = `__sl_b_${this.bindingCaptureCounter++}`;
                const namesList = nestedVars.join(', ');
                this.emitHoistedBindings(nestedVars);
                emitter.writeSynthetic(`let ${captureVar};\n`);
                emitter.writeSynthetic(
                    `${SL_SLOT_FN}(${JSON.stringify(slot.id)}, "statement", ${depsJson}, () => { ${SL_IN_FN}(${JSON.stringify(slot.id)}, () => {\n`,
                );
                this.host.emitRange(node, node);
                emitter.writeSynthetic(
                    `\n${captureVar} = [${namesList}];\n}); });\nif (${captureVar}) { [${namesList}] = ${captureVar}; }`,
                );
                return true;
            }
            emitter.writeSynthetic(
                `${SL_SLOT_FN}(${JSON.stringify(slot.id)}, "statement", ${depsJson}, () => { ${SL_IN_FN}(${JSON.stringify(slot.id)}, () => {\n`,
            );
            this.host.emitRange(node, node);
            emitter.writeSynthetic('\n}); });');
            return true;
        }
        return false;
    }
}

/**
 * Lowers the valid slots of `tree` in `options.includeSlotIds` (every valid
 * slot when unset) through `host`, a runtime lowerer of `tree.parsed`.
 */
export function lowerSlots(
    tree: PatchDocumentTree,
    options: LoweredSlotsOptions,
    host: SlotLoweringHost,
): LoweredSlotsResult {
    const include =
        options.includeSlotIds ??
        new Set(
            tree.slots
                .filter((slot) => slot.validity === 'valid')
                .map((slot) => slot.id),
        );
    const emittedSlotIds = new SlotLowerer(host).emitSelectedSlots(
        tree,
        include,
    );
    const { emitter, trackCallSpans } = host;
    return {
        code: emitter.code,
        emittedSlotIds,
        segments: emitter.segments,
        spanMap: new PatchSpanMap(emitter.segments, tree.source),
        trackCallSpans,
        tree,
    };
}
