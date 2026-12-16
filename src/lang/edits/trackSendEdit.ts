/**
 * Source edits behind the mixer's send dials: each sets, adds or removes one
 * bus's entry in a track's `sends` option, in the forms the option takes: a
 * bus's name (full level), a `[name, level]` pair, or an array of them.
 */
import { isIdentifier, outerRange, type ShorelineNode } from '../ast';
import type { PatchDialect } from '../dialect';
import { SEND_LEVEL_RANGE } from '../../shared/dsl/controlRanges';
import { sendEntries } from '../sends';
import { appendArrayElement, type CodeStyle } from './listEdits';
import {
    arrayList,
    assignedValue,
    elementsOf,
    findProperty,
    outerText,
    propertiesOf,
    removalSpan,
} from './nodeLists';
import {
    computeTrackOptionsEdit,
    formatControlValue,
    isNumber,
    trackOptionEdit,
    trackOptionsOf,
    type TrackCall,
    type TrackSourceEdit,
} from './trackSourceEdit';

/** One send as written: its node, its bus, and its level when a pair. */
interface SendEntry {
    node: ShorelineNode;
    bus: string;
    level: ShorelineNode | null;
}

/** What may hold another send, as the second element of a pair. */
const UNSETTLED = new Set([
    'ArrayExpression',
    'Identifier',
    'SpreadElement',
    'ValueBindingReference',
]);

/** The bus of `buses` that `node` names. */
function busName(
    node: ShorelineNode | null | undefined,
    buses: ReadonlySet<string>,
): string | null {
    return isIdentifier(node) && buses.has(node.name) ? node.name : null;
}

/**
 * The entries of a `sends` value, and the array listing them when it is a
 * list; null when any part of it is not written in a form the dials edit. What
 * a pair's second element holds when it runs tells whether it is a level, so
 * one that is a name or a spread is in no such form.
 */
function parseSends(
    value: ShorelineNode,
    buses: ReadonlySet<string>,
): { entries: SendEntry[]; list: ShorelineNode | null } | null {
    if (value.type === 'ArrayExpression' && elementsOf(value).includes(null)) {
        return null;
    }
    const entries: SendEntry[] = [];
    const isBus = (node: ShorelineNode) => busName(node, buses) !== null;
    for (const { node, pair } of sendEntries(value, isBus)) {
        const [first, level, ...rest] = pair ? elementsOf(node) : [node, null];
        const bus = busName(first, buses);
        if (
            bus === null ||
            rest.length > 0 ||
            (pair && (!level || UNSETTLED.has(level.type)))
        ) {
            return null;
        }
        entries.push({ bus, level, node });
    }
    const isWhole = entries[0]?.node === value;
    return { entries, list: isWhole ? null : value };
}

/** The edit to the sends of the `.track(...)` call `call`. */
function sendsEdit(
    call: TrackCall,
    bus: string,
    levelText: string | null,
    buses: ReadonlySet<string>,
    style: CodeStyle,
): TrackSourceEdit | null {
    const { parsed } = call;
    const { source } = parsed;
    const found = trackOptionsOf(call);
    if (!found) {
        return null;
    }
    const { options } = found;
    // A spread may hold sends that an edit would override.
    if (
        options &&
        propertiesOf(options).some((p) => p.type === 'SpreadElement')
    ) {
        return null;
    }
    const property = options && findProperty(options, 'sends');
    if (!property) {
        const added = `[${bus}, ${levelText}]`;
        return levelText === null
            ? null
            : trackOptionEdit(call, 'sends', added, () => false, style);
    }
    const value = assignedValue(property);
    const sends = value && parseSends(value, buses);
    if (!sends) {
        return null;
    }
    const matches = sends.entries.filter((e) => e.bus === bus);
    // Two sends to one bus have no one level to set.
    if (matches.length > 1) {
        return null;
    }
    const entry = matches.at(0);

    if (levelText === null) {
        if (!entry) {
            return null;
        }
        // The last send takes the option with it.
        if (!sends.list || sends.entries.length === 1) {
            return trackOptionEdit(call, 'sends', null, () => true, style);
        }
        const list = arrayList(sends.list, source);
        return (
            list && {
                ...removalSpan(source, list, sends.entries.indexOf(entry)),
                text: '',
            }
        );
    }

    const added = `[${bus}, ${levelText}]`;
    if (entry?.level) {
        const { level } = entry;
        return isNumber(level)
            ? { end: level.end, start: level.start, text: levelText }
            : null;
    }
    if (entry) {
        // A bus's name alone already plays at full level.
        const isFull = Number(levelText) === SEND_LEVEL_RANGE.max;
        const text = isFull ? outerText(source, entry.node) : added;
        return { ...outerRange(entry.node), text };
    }
    if (!sends.list) {
        return {
            ...outerRange(value),
            text: `[${outerText(source, value)}, ${added}]`,
        };
    }
    return appendArrayElement(parsed, sends.list, added);
}

/**
 * The edit that sets (`level` a number) or removes (`level` null) the send of
 * track `name` to `bus`, one of the patch's `buses`, as
 * `computeTrackOptionsEdit` places it.
 */
export function computeTrackSendEdit(
    source: string,
    anchor: number,
    name: string,
    bus: string,
    level: number | null,
    fromTrack: boolean,
    buses: ReadonlySet<string>,
    style: CodeStyle,
    dialect?: PatchDialect,
): TrackSourceEdit | null {
    const levelText = level === null ? null : formatControlValue(level);
    return computeTrackOptionsEdit(
        source,
        anchor,
        name,
        fromTrack,
        (call) => sendsEdit(call, bus, levelText, buses, style),
        levelText === null ? null : `sends: [${bus}, ${levelText}]`,
        style,
        dialect,
    );
}
