/**
 * What the panel's section controls do. A plain change updates the running
 * module and writes the same quantized values into the code; a code-only
 * change writes the code and leaves a ghost. Adding or removing a section
 * changes the engine only once the code holds the change too, so code and
 * panel indices stay aligned.
 */
import {
    computeEqSourceEdit,
    type EqField,
    type EqSourceOp,
} from '@shoreline/lang';
import type {
    SerializedEqOp,
    SerializedFieldValue,
} from '../../shared/sessionTypes';
import { editable, indexAfterRemoval } from '../inlinePanel/codeWriter';
import { MAX_EQ_SECTIONS, quantizeGain, quantizeHz, quantizeQ } from './eqMath';
import {
    type EqSectionChange,
    type EqSectionView,
    type RawEqSection,
    decodeSection,
    encodeChange,
    sectionLists,
} from './eqPanelModel';
import {
    type CodeGhost,
    type EqPanelContext,
    FIELD_OF,
    type PanelRuntime,
    moveGhosts,
    quantizedLive,
    sectionKey,
} from './eqPanelRuntime';
import { eqWriter, listTarget } from './eqCodeWriter';
import type { ChangePhase } from '../inlinePanel/gestures';

/** The list being edited — the params' own array. */
function editedList(panel: PanelRuntime): RawEqSection[] {
    return sectionLists(panel.params)[panel.lane] ?? [];
}

function serializeEqField(
    literal: (quote: "'" | '"') => string,
): SerializedFieldValue {
    const raw = literal("'");
    if (
        raw.length >= 2 &&
        ((raw.startsWith("'") && raw.endsWith("'")) ||
            (raw.startsWith('"') && raw.endsWith('"')))
    ) {
        return { quoted: true, text: raw.slice(1, -1) };
    }
    return { text: raw };
}

function serializeEqOp(op: EqSourceOp): SerializedEqOp {
    if (op.kind === 'remove') {
        return { index: op.index, kind: 'remove' };
    }
    if (op.kind === 'set') {
        return {
            field: op.field,
            index: op.index,
            kind: 'set',
            value: serializeEqField(op.text),
        };
    }
    const fields: Partial<Record<EqField, SerializedFieldValue>> = {};
    for (const [k, v] of Object.entries(op.fields)) {
        if (v) {
            fields[k as EqField] = serializeEqField(v);
        }
    }
    return { fields, kind: 'add' };
}

/** Apply `op` to the edited list in the code, then `apply` to its params. */
function structural(
    ctx: EqPanelContext,
    panel: PanelRuntime,
    op: EqSourceOp,
    apply: () => void,
): void {
    const { length } = editedList(panel);
    const target = listTarget(panel, panel.lane, length);
    eqWriter.structural(
        ctx,
        panel,
        (source, anchor, layout) =>
            computeEqSourceEdit(source, anchor, target, op, layout),
        apply,
        (bufferPath, callIndex) => ({
            bufferPath,
            callIndex,
            kind: 'eq',
            ops: [serializeEqOp(op)],
            target,
        }),
    );
}

function hasKeys(o: object): boolean {
    return Object.keys(o).length > 0;
}

/** Quantize to what the code will hold, dropping signal-driven fields. */
function quantizeChange(
    view: EqSectionView,
    change: EqSectionChange,
): EqSectionChange {
    const q: EqSectionChange = {};
    if (change.type !== undefined) {
        q.type = change.type;
    }
    if (change.freqHz !== undefined && !view.driven.freq) {
        q.freqHz = quantizeHz(change.freqHz);
    }
    if (change.gainDb !== undefined && !view.driven.gain) {
        q.gainDb = quantizeGain(change.gainDb);
    }
    if (change.q !== undefined && !view.driven.q) {
        q.q = quantizeQ(change.q);
    }
    return q;
}

/**
 * Apply a quantized change to section `index` of the panel's lane: into the
 * engine params for a plain change, into the ghost for a code-only one.
 */
function applyChange(
    panel: PanelRuntime,
    index: number,
    q: EqSectionChange,
    codeOnly: boolean,
): void {
    const list = panel.lane;
    const raw = sectionLists(panel.params)[list]?.[index];
    if (!raw) {
        return;
    }
    const key = sectionKey(list, index);
    const view = decodeSection(raw);
    if (codeOnly) {
        const ghost: CodeGhost = { ...panel.ghosts.get(key), ...q };
        for (const k of Object.keys(ghost) as (keyof CodeGhost)[]) {
            if (ghost[k] === quantizedLive(view, k)) {
                delete ghost[k];
            }
        }
        if (hasKeys(ghost)) {
            panel.ghosts.set(key, ghost);
        } else {
            panel.ghosts.delete(key);
        }
        return;
    }
    const encoded = encodeChange(q, view.freqStyle);
    const ghost = panel.ghosts.get(key);
    for (const k of Object.keys(q) as (keyof EqSectionChange)[]) {
        const field = FIELD_OF[k];
        (raw as unknown as Record<string, unknown>)[field] =
            encoded[field]!.engine;
        if (ghost) {
            delete ghost[k];
        }
    }
    if (ghost && !hasKeys(ghost)) {
        panel.ghosts.delete(key);
    }
}

/** Queue `encoded` source literals for section `key`. */
function queueCode(
    panel: PanelRuntime,
    key: string,
    encoded: ReturnType<typeof encodeChange>,
): void {
    const pending = panel.pendingCode.get(key) ?? {};
    for (const field of Object.keys(encoded) as EqField[]) {
        pending[field] = encoded[field]!.code;
    }
    if (hasKeys(pending)) {
        panel.pendingCode.set(key, pending);
    }
}

export function changeSection(
    ctx: EqPanelContext,
    panel: PanelRuntime,
    index: number,
    change: EqSectionChange,
    phase: ChangePhase,
    codeOnly: boolean,
): void {
    const raw = editedList(panel)[index];
    if (!raw || (codeOnly && !editable(ctx, panel))) {
        return;
    }
    const view = decodeSection(raw);
    const q = quantizeChange(view, change);
    if (hasKeys(q)) {
        applyChange(panel, index, q, codeOnly);
    }
    if (editable(ctx, panel)) {
        queueCode(
            panel,
            sectionKey(panel.lane, index),
            encodeChange(q, view.freqStyle),
        );
    }
    eqWriter.gestureEdited(ctx, panel, phase, hasKeys(q) && !codeOnly);
}

/**
 * Write the audio's values back over a section's code-only edits (all of
 * them, or just `fields`), clearing their ghosts.
 */
export function revertSection(
    ctx: EqPanelContext,
    panel: PanelRuntime,
    index: number,
    fields: (keyof EqSectionChange)[] | null,
): void {
    const key = sectionKey(panel.lane, index);
    const ghost = panel.ghosts.get(key);
    const raw = editedList(panel)[index];
    if (!ghost || !raw || !editable(ctx, panel)) {
        return;
    }
    const view = decodeSection(raw);
    const revert: EqSectionChange = {};
    for (const k of Object.keys(ghost) as (keyof EqSectionChange)[]) {
        if (fields && !fields.includes(k)) {
            continue;
        }
        delete ghost[k];
        if (k === 'type') {
            revert.type = view.type;
            continue;
        }
        const live = quantizedLive(view, k) as number | null;
        if (live !== null) {
            revert[k] = live;
        }
    }
    if (!hasKeys(ghost)) {
        panel.ghosts.delete(key);
    }
    queueCode(panel, key, encodeChange(revert, view.freqStyle));
    eqWriter.flush(ctx, panel, true);
    ctx.render(panel);
}

export function addSection(
    ctx: EqPanelContext,
    panel: PanelRuntime,
    freqHz: number,
    gainDb: number,
): void {
    const sections = editedList(panel);
    if (sections.length >= MAX_EQ_SECTIONS) {
        return;
    }
    const { freq, gain, type } = encodeChange(
        {
            freqHz: quantizeHz(freqHz),
            gainDb: quantizeGain(gainDb),
            type: 'peak',
        },
        'hz',
    );
    structural(
        ctx,
        panel,
        {
            fields: { freq: freq!.code, gain: gain!.code, type: type!.code },
            kind: 'add',
        },
        () => {
            sections.push({
                freq: freq!.engine,
                gain: gain!.engine,
                type: type!.engine as string,
            });
            panel.selected = sections.length - 1;
        },
    );
}

export function removeSection(
    ctx: EqPanelContext,
    panel: PanelRuntime,
    index: number,
): void {
    const sections = editedList(panel);
    if (index < 0 || index >= sections.length) {
        return;
    }
    structural(ctx, panel, { index, kind: 'remove' }, () => {
        sections.splice(index, 1);
        moveGhosts(panel, (list, at) => {
            const kept =
                list === panel.lane ? indexAfterRemoval(at, index) : at;
            return kept === null ? null : [list, kept];
        });
        panel.selected = indexAfterRemoval(panel.selected, index);
    });
}
