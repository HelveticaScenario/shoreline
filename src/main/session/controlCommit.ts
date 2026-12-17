/**
 * Host-serialized semantic control commit applier.
 *
 * Live controls never mutate shared text directly from clients during drags.
 * On mouse-up (or click for toggles), the client sends a `SemanticControlIntent`
 * to the Host. The Host resolves each intent strictly one at a time against the
 * current buffer AST (using Yjs RelativePositions for call-site intents),
 * validates every payload value, and verifies zero new syntax/diagnostic errors
 * before committing each minimal per-op replacement inside one Yjs transaction.
 */
import {
    applyEdit,
    buildScopes,
    computeSetMainGainEdit,
    computeTrackOptionEdit,
    computeTrackSendEdit,
    computeTrackStateEdit,
    controlKey,
    dialectForPath,
    extractControls,
    groupCollapseEdit,
    isTrackStatement,
    parseShoreline,
    splitTrackPrefix,
    trackMixerOf,
    type CodeStyle,
    type PatchDialect,
    type SourceEdit,
    type TrackStatement,
} from '@shoreline/lang';
import { sliderLiteral } from '../../shared/dsl/sliderLiteral';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
import { commitEq, commitKeyframes, commitScope } from './controlCommitInline';
import {
    DEFAULT_STYLE,
    failCommit,
    finalizeEdits,
    isIdentifierText,
    type ComputedControlCommit,
} from './controlCommitValidation';

/** Collect every bus track/variable using `@shoreline/lang`'s `trackMixerOf`. */
function collectBusNames(
    source: string,
    dialect: PatchDialect,
    knownBus?: string,
): Set<string> {
    const parsed = parseShoreline(source, { dialect });
    const scopes = buildScopes(parsed.program);
    const buses = new Set<string>();
    if (knownBus) {
        buses.add(knownBus);
    }
    for (const stmt of parsed.program.body) {
        if (
            isTrackStatement(stmt) &&
            trackMixerOf(stmt.body, scopes) === 'bus'
        ) {
            buses.add(stmt.name.value);
        }
    }
    return buses;
}

function findTrackByName(
    source: string,
    trackName: string,
    dialect: PatchDialect,
): TrackStatement | undefined {
    const parsed = parseShoreline(source, { dialect });
    return parsed.program.body.find(
        (stmt): stmt is TrackStatement =>
            isTrackStatement(stmt) && stmt.name.value === trackName,
    );
}

function commitSlider(
    source: string,
    intent: Extract<SemanticControlIntent, { kind: 'slider' }>,
    dialect: PatchDialect,
): ComputedControlCommit {
    if (!Number.isFinite(intent.value)) {
        return failCommit('invalid');
    }
    const targetKey = controlKey({ group: intent.group, label: intent.label });
    const extracted = extractControls(source, dialect);
    const slider = extracted.sliders.find((s) => controlKey(s) === targetKey);
    if (!slider || 'incomplete' in slider) {
        return failCommit('missing');
    }
    const clamped = Math.min(slider.max, Math.max(slider.min, intent.value));
    const currentChar = source[slider.valueRange.start] ?? "'";
    const replacement = sliderLiteral(slider.unit, clamped, currentChar).text;
    const edit: SourceEdit = {
        end: slider.valueRange.end,
        start: slider.valueRange.start,
        text: replacement,
    };
    return finalizeEdits(source, applyEdit(source, edit), [edit], dialect);
}

function commitButton(
    source: string,
    intent: Extract<SemanticControlIntent, { kind: 'button' }>,
    dialect: PatchDialect,
): ComputedControlCommit {
    const targetKey = controlKey({ group: intent.group, label: intent.label });
    const extracted = extractControls(source, dialect);
    const button = extracted.buttons.find((b) => controlKey(b) === targetKey);
    if (
        !button ||
        'incomplete' in button ||
        button.mode !== 'toggle' ||
        !button.stateRange
    ) {
        return failCommit('missing');
    }
    const edit: SourceEdit = {
        end: button.stateRange.end,
        start: button.stateRange.start,
        text: intent.pressed ? 'true' : 'false',
    };
    return finalizeEdits(source, applyEdit(source, edit), [edit], dialect);
}

function commitGroupCollapse(
    source: string,
    intent: Extract<SemanticControlIntent, { kind: 'groupCollapse' }>,
    style: CodeStyle,
    dialect: PatchDialect,
): ComputedControlCommit {
    const targetKey = controlKey({ group: intent.group, label: intent.label });
    const extracted = extractControls(source, dialect);
    const group = extracted.groups.find((g) => controlKey(g) === targetKey);
    if (!group) {
        return failCommit('missing');
    }
    const edit = groupCollapseEdit(
        source,
        group.callStart,
        intent.collapsed,
        style,
        dialect,
    );
    if (!edit) {
        return failCommit('no-change');
    }
    return finalizeEdits(source, applyEdit(source, edit), [edit], dialect);
}

function commitMixer(
    source: string,
    intent: Extract<SemanticControlIntent, { kind: 'mixer' }>,
    style: CodeStyle,
    dialect: PatchDialect,
    fromTrackOverride?: boolean,
): ComputedControlCommit {
    if (intent.main) {
        if (intent.action.type !== 'gain') {
            return failCommit('invalid');
        }
        const val = intent.action.value;
        if (val === null || !Number.isFinite(val)) {
            return failCommit('invalid');
        }
        const edit = computeSetMainGainEdit(source, val, dialect);
        if (!edit) {
            return failCommit('no-change');
        }
        return finalizeEdits(source, applyEdit(source, edit), [edit], dialect);
    }

    const track = findTrackByName(source, intent.trackKey, dialect);
    if (!track) {
        return failCommit('missing');
    }
    const anchor = track.label.start;

    if (intent.action.type === 'state') {
        const [, currentFlags] = splitTrackPrefix(track.label.raw);
        const nextState = {
            mute:
                intent.action.prop === 'mute'
                    ? intent.action.value
                    : currentFlags.mute,
            solo:
                intent.action.prop === 'solo'
                    ? intent.action.value
                    : currentFlags.solo,
        };
        const edit = computeTrackStateEdit(
            source,
            anchor,
            intent.trackKey,
            nextState,
            dialect,
        );
        if (!edit) {
            return failCommit('no-change');
        }
        return finalizeEdits(source, applyEdit(source, edit), [edit], dialect);
    }

    const fromTrack =
        fromTrackOverride !== undefined
            ? fromTrackOverride
            : Boolean(intent.action.fromTrack);

    if (intent.action.type === 'gain' || intent.action.type === 'pan') {
        const val = intent.action.value;
        if (val !== null && !Number.isFinite(val)) {
            return failCommit('invalid');
        }
        const edit = computeTrackOptionEdit(
            source,
            anchor,
            intent.trackKey,
            intent.action.type,
            val,
            fromTrack,
            style,
            dialect,
        );
        if (!edit) {
            return failCommit('no-change');
        }
        return finalizeEdits(source, applyEdit(source, edit), [edit], dialect, {
            dropsTrack: edit.dropsTrack,
        });
    }

    if (intent.action.type !== 'send' && intent.action.type !== 'removeSend') {
        return failCommit('invalid');
    }
    const { target } = intent.action;
    if (!isIdentifierText(target)) {
        return failCommit('invalid');
    }
    const val = intent.action.type === 'send' ? intent.action.value : null;
    if (val !== null && !Number.isFinite(val)) {
        return failCommit('invalid');
    }
    const buses = collectBusNames(
        source,
        dialect,
        intent.action.type === 'removeSend' ? target : undefined,
    );
    if (intent.action.type === 'send' && !buses.has(target)) {
        return failCommit('invalid');
    }
    const edit = computeTrackSendEdit(
        source,
        anchor,
        intent.trackKey,
        target,
        val,
        fromTrack,
        buses,
        style,
        dialect,
    );
    if (!edit) {
        return failCommit('no-change');
    }
    return finalizeEdits(source, applyEdit(source, edit), [edit], dialect, {
        dropsTrack: edit.dropsTrack,
    });
}

export interface ControlCommitOptions {
    style?: CodeStyle;
    /** Resolved character anchor from Yjs RelativePosition (overrides `anchorOffset`). */
    resolvedAnchor?: number;
    /** Override `fromTrack` when Host has already dropped `.track(...)` on this track. */
    fromTrackOverride?: boolean;
}

/**
 * Resolve and compute a single semantic control intent against `source`.
 * Pure and deterministic — never mutates inputs.
 */
export function computeSemanticControlCommit(
    source: string,
    intent: SemanticControlIntent,
    styleOrOptions: CodeStyle | ControlCommitOptions = DEFAULT_STYLE,
): ComputedControlCommit {
    const opts: ControlCommitOptions =
        'quote' in styleOrOptions ? { style: styleOrOptions } : styleOrOptions;
    const style = opts.style ?? DEFAULT_STYLE;
    const dialect = dialectForPath(intent.bufferPath);

    switch (intent.kind) {
        case 'slider':
            return commitSlider(source, intent, dialect);
        case 'button':
            return commitButton(source, intent, dialect);
        case 'groupCollapse':
            return commitGroupCollapse(source, intent, style, dialect);
        case 'mixer':
            return commitMixer(
                source,
                intent,
                style,
                dialect,
                opts.fromTrackOverride,
            );
        case 'eq':
            return commitEq(
                source,
                intent,
                opts.resolvedAnchor ?? intent.anchorOffset,
                style,
                dialect,
            );
        case 'keyframes':
            return commitKeyframes(
                source,
                intent,
                opts.resolvedAnchor ?? intent.anchorOffset,
                style,
                dialect,
            );
        case 'scope':
            return commitScope(
                source,
                intent,
                opts.resolvedAnchor ?? intent.anchorOffset,
                style,
                dialect,
            );
    }
}
