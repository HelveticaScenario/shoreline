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
    computeSetMainOpacityEdit,
    computeSetTempoEdit,
    computeTrackBlendEdit,
    computeTrackOptionEdit,
    computeTrackSendEdit,
    computeTrackStateEdit,
    controlKey,
    extractControls,
    groupCollapseEdit,
    isTrackStatement,
    parseShoreline,
    splitTrackPrefix,
    trackKindOf,
    type CodeStyle,
    type SourceEdit,
    type TrackStatement,
} from '@shoreline/lang';
import { sliderLiteral } from './dsl/sliderLiteral';
import {
    MAX_TEMPO,
    MIN_TEMPO,
    type SemanticControlIntent,
} from './sessionTypes';
import { VIDEO_BLENDS, VIDEO_MAIN_KEY } from './video/videoMix';
import { commitEq, commitKeyframes, commitScope } from './controlCommitInline';
import {
    DEFAULT_STYLE,
    failCommit,
    finalizeEdits,
    isIdentifierText,
    type ComputedControlCommit,
} from './controlCommitValidation';
import { onScale } from './controlLiterals';

/** Collect every bus track/variable using `@shoreline/lang`'s `trackKindOf`. */
function collectBusNames(source: string, knownBus?: string): Set<string> {
    const parsed = parseShoreline(source);
    const scopes = buildScopes(parsed.program);
    const buses = new Set<string>();
    if (knownBus) {
        buses.add(knownBus);
    }
    for (const stmt of parsed.program.body) {
        if (
            isTrackStatement(stmt) &&
            trackKindOf(stmt.body, scopes) === 'bus'
        ) {
            buses.add(stmt.name.value);
        }
    }
    return buses;
}

function findTrackByName(
    source: string,
    trackName: string,
): TrackStatement | undefined {
    const parsed = parseShoreline(source);
    return parsed.program.body.find(
        (stmt): stmt is TrackStatement =>
            isTrackStatement(stmt) && stmt.name.value === trackName,
    );
}

function commitSlider(
    source: string,
    intent: Extract<SemanticControlIntent, { kind: 'slider' }>,
): ComputedControlCommit {
    if (!Number.isFinite(intent.value)) {
        return failCommit('invalid');
    }
    const targetKey = controlKey({ group: intent.group, label: intent.label });
    const extracted = extractControls(source);
    const slider = extracted.sliders.find((s) => controlKey(s) === targetKey);
    if (!slider || 'incomplete' in slider) {
        return failCommit('missing');
    }
    const clamped = onScale(intent.value, slider);
    const currentChar = source[slider.valueRange.start] ?? "'";
    const replacement = sliderLiteral(slider.unit, clamped, currentChar).text;
    const edit: SourceEdit = {
        end: slider.valueRange.end,
        start: slider.valueRange.start,
        text: replacement,
    };
    return {
        ...finalizeEdits(source, applyEdit(source, edit), [edit]),
        scale: slider,
    };
}

function commitButton(
    source: string,
    intent: Extract<SemanticControlIntent, { kind: 'button' }>,
): ComputedControlCommit {
    const targetKey = controlKey({ group: intent.group, label: intent.label });
    const extracted = extractControls(source);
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
    return finalizeEdits(source, applyEdit(source, edit), [edit]);
}

function commitGroupCollapse(
    source: string,
    intent: Extract<SemanticControlIntent, { kind: 'groupCollapse' }>,
    style: CodeStyle,
): ComputedControlCommit {
    const targetKey = controlKey({ group: intent.group, label: intent.label });
    const extracted = extractControls(source);
    const group = extracted.groups.find((g) => controlKey(g) === targetKey);
    if (!group) {
        return failCommit('missing');
    }
    const edit = groupCollapseEdit(
        source,
        group.callStart,
        intent.collapsed,
        style,
    );
    if (!edit) {
        return failCommit('no-change');
    }
    return finalizeEdits(source, applyEdit(source, edit), [edit]);
}

/** Sets one of the Main faders: that of the sound, or that of the picture. */
function commitMain(
    source: string,
    { action, trackKey }: Extract<SemanticControlIntent, { kind: 'mixer' }>,
): ComputedControlCommit {
    const isPicture = action.type === 'video' && action.level === 'opacity';
    if (
        (!isPicture && action.type !== 'gain') ||
        isPicture !== (trackKey === VIDEO_MAIN_KEY)
    ) {
        return failCommit('invalid');
    }
    const { value } = action;
    if (value === null || !Number.isFinite(value)) {
        return failCommit('invalid');
    }
    const edit = isPicture
        ? computeSetMainOpacityEdit(source, value)
        : computeSetMainGainEdit(source, value);
    return edit
        ? finalizeEdits(source, applyEdit(source, edit), [edit])
        : failCommit('no-change');
}

/** Sets the tempo. Refused as `missing` where the code sets it with anything
 *  but a number of its own. */
function commitTempo(source: string, bpm: number): ComputedControlCommit {
    if (!(bpm >= MIN_TEMPO && bpm <= MAX_TEMPO)) {
        return failCommit('invalid');
    }
    const edit = computeSetTempoEdit(source, bpm);
    return edit
        ? finalizeEdits(source, applyEdit(source, edit), [edit])
        : failCommit('missing');
}

function commitMixer(
    source: string,
    intent: Extract<SemanticControlIntent, { kind: 'mixer' }>,
    style: CodeStyle,
): ComputedControlCommit {
    if (intent.main) {
        return commitMain(source, intent);
    }

    const track = findTrackByName(source, intent.trackKey);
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
        );
        if (!edit) {
            return failCommit('no-change');
        }
        return finalizeEdits(source, applyEdit(source, edit), [edit]);
    }

    const fromTrack = intent.action.fromTrack === true;

    if (
        intent.action.type === 'gain' ||
        intent.action.type === 'pan' ||
        intent.action.type === 'video'
    ) {
        const val = intent.action.value;
        if (val !== null && !Number.isFinite(val)) {
            return failCommit('invalid');
        }
        const edit = computeTrackOptionEdit(
            source,
            anchor,
            intent.trackKey,
            intent.action.type === 'video'
                ? intent.action.level
                : intent.action.type,
            val,
            fromTrack,
            style,
        );
        if (!edit) {
            return failCommit('no-change');
        }
        return finalizeEdits(source, applyEdit(source, edit), [edit]);
    }

    if (intent.action.type === 'blend') {
        const blend = intent.action.value;
        if (blend !== null && !VIDEO_BLENDS.includes(blend)) {
            return failCommit('invalid');
        }
        const edit = computeTrackBlendEdit(
            source,
            anchor,
            intent.trackKey,
            blend,
            fromTrack,
            style,
        );
        if (!edit) {
            return failCommit('no-change');
        }
        return finalizeEdits(source, applyEdit(source, edit), [edit]);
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
    );
    if (!edit) {
        return failCommit('no-change');
    }
    return finalizeEdits(source, applyEdit(source, edit), [edit]);
}

export interface ControlCommitOptions {
    style?: CodeStyle;
    /** Resolved character anchor from Yjs RelativePosition (overrides `anchorOffset`). */
    resolvedAnchor?: number;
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

    switch (intent.kind) {
        case 'slider':
            return commitSlider(source, intent);
        case 'button':
            return commitButton(source, intent);
        case 'groupCollapse':
            return commitGroupCollapse(source, intent, style);
        case 'mixer':
            return commitMixer(source, intent, style);
        case 'tempo':
            return commitTempo(source, intent.value);
        case 'eq':
            return commitEq(
                source,
                intent,
                opts.resolvedAnchor ?? intent.anchorOffset,
                style,
            );
        case 'keyframes':
            return commitKeyframes(
                source,
                intent,
                opts.resolvedAnchor ?? intent.anchorOffset,
                style,
            );
        case 'scope':
            return commitScope(
                source,
                intent,
                opts.resolvedAnchor ?? intent.anchorOffset,
                style,
            );
    }
}
