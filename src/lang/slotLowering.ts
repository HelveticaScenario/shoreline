import type { SpanMapSegment } from 'typescript-7/ast';
import {
    isIdentifier,
    isTrackStatement,
    outerRange,
    type ShorelineNode,
    type SourceSpan,
    type Statement,
    type TrackStatement,
    type VariableDeclaration,
} from './ast';
import type { TrackCallSpan } from './lower';
import type { PatchDocumentTree, PatchSlotNode } from './slotTree';
import {
    PatchSpanMap,
    SL_ENTER_FN,
    SL_IN_FN,
    SL_LEAVE_FN,
    type SpanEmitter,
} from './spanEmitter';
import type { TopLevelGlobalCall } from './topLevelStatements';

export interface LoweredSlotsResult {
    code: string;
    spanMap: PatchSpanMap;
    segments: readonly SpanMapSegment[];
    trackCallSpans: TrackCallSpan[];
    tree: PatchDocumentTree;
}

/** The parts of a runtime patch lowerer that slot lowering writes through. */
export interface SlotLoweringHost {
    readonly emitter: SpanEmitter;
    readonly trackCallSpans: TrackCallSpan[];
    globalCallOf(node: Statement): TopLevelGlobalCall | null;
    emitRange(root: ShorelineNode, range: SourceSpan): void;
    emitTrackCall(
        track: TrackStatement,
        index: number,
        writeValue: () => void,
    ): void;
}

/**
 * Writes each statement as the patch has it, naming the binding whose modules
 * it builds: around a value with `__sl_in(name, () => (value))`, and around a
 * statement that is no single value with `__sl_enter(name)` and
 * `__sl_leave()`, which keep its declarations in the patch's own scope.
 */
class SlotLowerer {
    constructor(private readonly host: SlotLoweringHost) {}

    emitSlots(slots: readonly PatchSlotNode[]): void {
        let separator = '';
        for (const slot of slots) {
            if (slot.node && slot.kind !== 'type') {
                this.host.emitter.writeSynthetic(separator);
                this.emitSlot(slot, slot.node);
                separator = '\n';
            }
        }
    }

    private emitSlot(slot: PatchSlotNode, node: Statement): void {
        if (isTrackStatement(node)) {
            this.emitTrack(node);
            return;
        }
        if (node.type === 'VariableDeclaration') {
            this.emitVariables(node, slot.name ?? slot.id);
            return;
        }
        const globalCall = this.host.globalCallOf(node);
        if (globalCall) {
            this.emitValueIn(globalCall.calleeName, globalCall.call);
            this.host.emitter.writeSynthetic(';');
            return;
        }
        const writeStatement = () => {
            this.host.emitRange(node, node);
            this.endStatement(node);
        };
        if (slot.kind === 'statement') {
            this.emitBetween(slot.id, writeStatement);
        } else if (
            slot.name !== null &&
            (node.type === 'TSEnumDeclaration' ||
                node.type === 'TSModuleDeclaration')
        ) {
            this.emitBetween(slot.name, writeStatement);
        } else {
            writeStatement();
        }
    }

    /** Writes `value` with the modules it builds named after `binding`. */
    private emitValueIn(binding: string, value: ShorelineNode): void {
        const { emitter } = this.host;
        emitter.writeSynthetic(
            `${SL_IN_FN}(${JSON.stringify(binding)}, () => (`,
        );
        this.host.emitRange(value, outerRange(value));
        emitter.writeSynthetic('))');
    }

    /** Writes a statement with the modules it builds named after `binding`. */
    private emitBetween(binding: string, writeStatement: () => void): void {
        const { emitter } = this.host;
        emitter.writeSynthetic(`${SL_ENTER_FN}(${JSON.stringify(binding)});\n`);
        writeStatement();
        emitter.writeSynthetic(`\n${SL_LEAVE_FN}();`);
    }

    /**
     * Writes a declaration with each name's modules named after it, so their
     * IDs do not depend on the names declared beside it. The defaults of a
     * destructuring pattern can build modules too, so `patternBinding` holds
     * around the whole declaration.
     */
    private emitVariables(
        node: VariableDeclaration,
        patternBinding: string,
    ): void {
        const { emitter } = this.host;
        const writeDeclaration = () => {
            let cursor = node.start;
            for (const { id, init } of node.declarations) {
                if (!init) {
                    continue;
                }
                const value = outerRange(init);
                emitter.writeVerbatim(cursor, id.start);
                this.host.emitRange(id, { end: value.start, start: id.start });
                if (isIdentifier(id)) {
                    this.emitValueIn(id.name, init);
                } else {
                    this.host.emitRange(init, value);
                }
                cursor = value.end;
            }
            emitter.writeVerbatim(cursor, node.end);
            this.endStatement(node);
        };
        if (node.declarations.every(({ id }) => isIdentifier(id))) {
            writeDeclaration();
        } else {
            this.emitBetween(patternBinding, writeDeclaration);
        }
    }

    private emitTrack(node: TrackStatement): void {
        const { host } = this;
        host.emitTrackCall(node, host.trackCallSpans.length, () => {
            host.emitter.writeSynthetic(' ');
            this.emitValueIn(node.label.parsed.name, node.body);
            host.emitter.writeSynthetic(');');
        });
    }

    /** Ends a statement the patch gives no `;`, so the next never continues it. */
    private endStatement({ end }: Statement): void {
        const { emitter } = this.host;
        if (emitter.source[end - 1] !== ';') {
            emitter.writeSynthetic(';');
        }
    }
}

/** Lowers the slots of `tree` through `host`, a runtime lowerer of `tree.parsed`. */
export function lowerSlots(
    tree: PatchDocumentTree,
    host: SlotLoweringHost,
): LoweredSlotsResult {
    new SlotLowerer(host).emitSlots(tree.slots);
    const { emitter, trackCallSpans } = host;
    return {
        code: emitter.code,
        segments: emitter.segments,
        spanMap: new PatchSpanMap(emitter.segments, tree.source),
        trackCallSpans,
        tree,
    };
}
