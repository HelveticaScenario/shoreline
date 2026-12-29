/**
 * Source edits behind the controls of a track in either mixer: its mute and
 * solo buttons rewrite its label's prefix, and its fader, knobs and blend menu
 * the options of its `.track(...)`. An option of a sound's is never written on a
 * picture, or one of a picture's on a sound. A value that cannot be told, such as
 * a half-typed one, takes both, so the code keeps what plays.
 *
 * A track is found at its label's anchor, an offset within the label that the
 * playing patch's label had when it ran, moved along with the user's edits
 * since, and must still carry the track's name there. Each function returns
 * one text edit, or null when the source has no editable form for it; the
 * caller then applies only the live graph update.
 */
import type { VideoBlend } from '@modular/core';
import {
    isTrackStatement,
    outerRange,
    type ShorelineNode,
    type TrackStatement,
} from '../ast';
import { negatableNumber, stringLiteral } from '../astLiterals';
import { propertyName } from '../nodeQueries';
import { UNITY_OUT_GAIN } from '../../shared/dsl/vuMeterTypes';
import {
    VIDEO_LEVEL_RANGES,
    type VideoLevel,
} from '../../shared/video/videoMix';
import { numberText, quoteText } from '../quoteText';
import { parseShoreline, type ParseResult } from '../parser';
import { buildScopes } from '../scope';
import { canBePicture, trackKindOf } from '../trackKinds';
import { withTrackState, type TrackState } from '../trackLabels';
import {
    argumentList,
    assignedValue,
    findProperty,
    objectList,
    propertiesOf,
    removalSpan,
    type NodeList,
} from './nodeLists';
import type { SourceEdit } from '../textEdit';
import {
    appendObjectArgument,
    appendObjectProperty,
    type CodeStyle,
    objectText,
} from './listEdits';
import type { FieldLiteral } from './panelEdit';
import { strictTrackValue, type ParsedNode } from './strictParse';
import {
    canChain,
    mayCallTrack,
    receiverOf,
    trackCallOf,
    unscoped,
    type TrackCall,
} from './trackCall';

/** Whether `node` is a literal an option's value may be rewritten from. */
type LiteralCheck = (node: ShorelineNode) => boolean;

export const isNumber: LiteralCheck = (node) => negatableNumber(node) !== null;

const isString: LiteralCheck = (node) => stringLiteral(node) !== null;

/** The track `name` whose label holds `anchor`: text typed at the label's
 *  start, such as a prefix, moves the anchor inside it. */
function trackAt(
    parsed: ParseResult,
    anchor: number,
    name: string,
): TrackStatement | undefined {
    return parsed.program.body.find(
        (statement): statement is TrackStatement =>
            isTrackStatement(statement) &&
            statement.label.start <= anchor &&
            anchor <= statement.label.end &&
            statement.name.value === name,
    );
}

/** The edit that gives track `name` the label prefix of `state`. */
export function computeTrackStateEdit(
    source: string,
    anchor: number,
    name: string,
    state: TrackState,
): SourceEdit | null {
    const track = trackAt(parseShoreline(source), anchor, name);
    if (!track) {
        return null;
    }
    const { end, raw, start } = track.label;
    const text = withTrackState(raw, state);
    return text === raw ? null : { end, start, text };
}

/** A mixer control's value as the source writes it. */
export function formatControlValue(value: number): string {
    return numberText(value, 4);
}

/**
 * Whether `track` of `patch`, whose strict value is `value`, is a picture. The
 * tree of a broken statement lacks the types it is written with, so where that
 * cannot tell, the strict value does.
 */
function isPicture(
    patch: ParseResult,
    track: TrackStatement,
    value: ParsedNode,
): boolean {
    const scopes = buildScopes(patch.program);
    return (
        trackKindOf(track.body, scopes) === 'video' ||
        (canBePicture(track.body, scopes) &&
            trackKindOf(value.node, buildScopes(value.parsed.program)) ===
                'video')
    );
}

/** An edit to the options of a track. */
interface OptionsEdit {
    /** What has the options: a track that is surely the other is not edited. */
    of: 'picture' | 'sound';
    /** Edits the `.track(...)` the label's expression ends with. */
    inCall: (call: TrackCall) => SourceEdit | null;
    /** The option text of a `.track(...)` appended to an expression without
     *  one, or null to edit nothing. */
    appended: string | null;
}

/**
 * The edit to the options of track `name`. `fromTrack` says the label's value
 * was a `.track(...)` that its code did not show, which this edits nothing
 * of.
 */
export function computeTrackOptionsEdit(
    source: string,
    anchor: number,
    name: string,
    { appended, inCall, of }: OptionsEdit,
    fromTrack: boolean,
    style: CodeStyle,
): SourceEdit | null {
    const parsed = parseShoreline(source);
    const track = trackAt(parsed, anchor, name);
    const value = track && strictTrackValue(parsed, track);
    if (!track || !value) {
        return null;
    }
    const takesOptions =
        of === 'picture'
            ? canBePicture(track.body, buildScopes(parsed.program))
            : !isPicture(parsed, track, value);
    if (!takesOptions) {
        return null;
    }
    const trackCall = trackCallOf(value.node);
    if (trackCall) {
        return inCall({ ...trackCall, parsed: value.parsed });
    }
    if (
        appended === null ||
        fromTrack ||
        mayCallTrack(unscoped(value.node).node)
    ) {
        return null;
    }
    // After any scopes, which keep drawing the signal they drew.
    const call = `.track(${objectText([appended], style)})`;
    const { end, start } = outerRange(value.node);
    return canChain(value.node)
        ? { end, start: end, text: call }
        : { end, start, text: `(${source.slice(start, end)})${call}` };
}

/** An option that holds a literal. */
interface LiteralOption {
    of: OptionsEdit['of'];
    prop: string;
    /** Its new value, or null to remove it. */
    text: FieldLiteral | null;
    /** The value of a track without the option. */
    normal: FieldLiteral;
    editable: LiteralCheck;
}

/** The edit to one `option` of track `name`, as `computeTrackOptionsEdit`
 *  places it. */
function computeLiteralEdit(
    source: string,
    anchor: number,
    name: string,
    { editable, normal, of, prop, text }: LiteralOption,
    fromTrack: boolean,
    style: CodeStyle,
): SourceEdit | null {
    return computeTrackOptionsEdit(
        source,
        anchor,
        name,
        {
            appended: text && `${prop}: ${text(style.quote)}`,
            // Without the option, a value that a spread holds would play.
            inCall: (call) =>
                trackOptionEdit(
                    call,
                    prop,
                    text ?? (hasSpread(call) ? normal : null),
                    editable,
                    style,
                ),
            of,
        },
        fromTrack,
        style,
    );
}

/** The value of option `prop` on a track that leaves it out. */
function normalValue(prop: 'gain' | 'pan' | VideoLevel): number {
    if (prop === 'gain') {
        return UNITY_OUT_GAIN;
    }
    return prop === 'pan' ? 0 : VIDEO_LEVEL_RANGES[prop].default;
}

/** The edit that sets (`value` a number) or removes (`value` null) option
 *  `prop` of track `name`. A spread among the options may hold it too, so there
 *  its value on a track without it is written instead of removing it. */
export function computeTrackOptionEdit(
    source: string,
    anchor: number,
    name: string,
    prop: 'gain' | 'pan' | VideoLevel,
    value: number | null,
    fromTrack: boolean,
    style: CodeStyle,
): SourceEdit | null {
    const option: LiteralOption = {
        editable: isNumber,
        normal: () => formatControlValue(normalValue(prop)),
        of: prop === 'gain' || prop === 'pan' ? 'sound' : 'picture',
        prop,
        text: value === null ? null : () => formatControlValue(value),
    };
    return computeLiteralEdit(source, anchor, name, option, fromTrack, style);
}

/** The edit that sets the `blend` of the picture on track `name`, in the quotes
 *  of the one it replaces, or removes it when `blend` is null, as
 *  `computeTrackOptionEdit` does. */
export function computeTrackBlendEdit(
    source: string,
    anchor: number,
    name: string,
    blend: VideoBlend | null,
    fromTrack: boolean,
    style: CodeStyle,
): SourceEdit | null {
    const option: LiteralOption = {
        editable: isString,
        normal: (quote) => quoteText('normal' satisfies VideoBlend, quote),
        of: 'picture',
        prop: 'blend',
        text: blend && ((quote) => quoteText(blend, quote)),
    };
    return computeLiteralEdit(source, anchor, name, option, fromTrack, style);
}

/** The `.track(...)` call's arguments and the options object it passes, or
 *  null when it is not one the mixer edits. */
export function trackOptionsOf({
    node,
    parsed,
}: TrackCall): { list: NodeList; options: ShorelineNode | null } | null {
    const list = argumentList(node, parsed.source);
    if (!list || list.elements.length > 1) {
        return null;
    }
    const options = list.elements.at(0) ?? null;
    return options && options.type !== 'ObjectExpression'
        ? null
        : { list, options };
}

/** Whether a spread gives the `.track(...)` call `call` options. */
export function hasSpread(call: TrackCall): boolean {
    const options = trackOptionsOf(call)?.options;
    return !!options && propertiesOf(options).some(isSpread);
}

const isSpread = ({ type }: ShorelineNode) => type === 'SpreadElement';

function setOption(
    { node: call, parsed }: TrackCall,
    options: ShorelineNode | null,
    prop: string,
    text: FieldLiteral,
    editable: LiteralCheck,
    style: CodeStyle,
): SourceEdit | null {
    const option = `${prop}: ${text(style.quote)}`;
    if (!options) {
        return appendObjectArgument(parsed, call, option, style);
    }
    const existing = findProperty(options, prop);
    if (existing) {
        const value = assignedValue(existing);
        const properties = propertiesOf(options);
        // A later spread may hold the value that plays.
        const isLast =
            properties.indexOf(existing) > properties.findLastIndex(isSpread);
        if (!value || !editable(value) || !isLast) {
            return null;
        }
        const { end, start } = value;
        return { end, start, text: text(parsed.source[start]) };
    }
    return appendObjectProperty(parsed, options, option, style);
}

function removeOption(
    { node: call, parsed: { source }, scoped }: TrackCall,
    { close, open }: NodeList,
    options: ShorelineNode,
    prop: string,
    editable: LiteralCheck,
): SourceEdit | null {
    const list = objectList(options, source);
    const existing = findProperty(options, prop);
    const value = existing && assignedValue(existing);
    if (!list || !existing || !value || !editable(value)) {
        return null;
    }
    // Removing one of a repeated key would leave an earlier one in force.
    if (list.elements.filter((p) => propertyName(p) === prop).length > 1) {
        return null;
    }
    const span = removalSpan(source, list, list.elements.indexOf(existing));
    const leftover =
        source.slice(list.open, span.start) +
        source.slice(span.end, list.close);
    if (list.elements.length > 1 || leftover.trim() !== '') {
        return { ...span, text: '' };
    }
    const receiver = receiverOf(call, 'track');
    if (!receiver || scoped) {
        return { end: close, start: open, text: '' };
    }
    const { end, start } = outerRange(receiver);
    // Parentheses around the method open before the receiver.
    return start === call.start
        ? { end: call.end, start: end, text: '' }
        : { end: call.end, start: call.start, text: source.slice(start, end) };
}

/**
 * The edit to option `prop` of the `.track(...)` call `call`: `text` its new
 * value, or null to remove it. An existing value is rewritten or removed
 * only when `editable` accepts it.
 */
export function trackOptionEdit(
    call: TrackCall,
    prop: string,
    text: FieldLiteral | null,
    editable: LiteralCheck,
    style: CodeStyle,
): SourceEdit | null {
    const found = trackOptionsOf(call);
    if (!found) {
        return null;
    }
    const { list, options } = found;
    if (text) {
        return setOption(call, options, prop, text, editable, style);
    }
    return options && removeOption(call, list, options, prop, editable);
}
