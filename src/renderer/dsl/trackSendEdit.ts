/**
 * Source edits behind the mixer's send dials: sets, adds or removes a bus entry
 * in a track's `sends` option (`bus`, `[bus, level]`, or array of them).
 */
import {
    isIdentifier,
    isNode,
    type ParseResult,
    type ShorelineNode,
} from '@shoreline/lang';
import { SEND_LEVEL_RANGE } from '../../shared/dsl/controlRanges';
import { appendArrayElement } from './listEdits';
import {
    computeTrackOptionsEdit,
    findProperty,
    formatControlValue,
    isNumber,
    removalSpan,
    trackOptionEdit,
    type TrackSourceEdit,
} from './trackSourceEdit';

interface SendEntry {
    node: ShorelineNode;
    bus: string;
    level?: ShorelineNode;
}

function busName(
    node: ShorelineNode | null | undefined,
    buses: ReadonlySet<string>,
): string | null {
    return node && isIdentifier(node) && buses.has(node.name)
        ? node.name
        : null;
}

function isPair(node: ShorelineNode, buses: ReadonlySet<string>): boolean {
    if (node.type !== 'ArrayExpression' || !Array.isArray(node.elements)) {
        return false;
    }
    if (node.elements.length !== 2) {
        return false;
    }
    const [bus, level] = node.elements as (ShorelineNode | null)[];
    if (!bus || !level || !isNode(bus) || !isNode(level)) {
        return false;
    }
    return (
        busName(bus, buses) !== null &&
        level.type !== 'Identifier' &&
        level.type !== 'SpreadElement' &&
        level.type !== 'ArrayExpression'
    );
}

function entryOf(
    node: ShorelineNode,
    buses: ReadonlySet<string>,
): SendEntry | null {
    const bus = busName(node, buses);
    if (bus !== null) {
        return { bus, node };
    }
    if (isPair(node, buses)) {
        const els = node.elements as ShorelineNode[];
        return {
            bus: busName(els[0], buses)!,
            level: els[1],
            node,
        };
    }
    return null;
}

function parseSends(
    value: ShorelineNode,
    buses: ReadonlySet<string>,
): { entries: SendEntry[]; list: ShorelineNode | null } | null {
    const single = entryOf(value, buses);
    if (single) {
        return { entries: [single], list: null };
    }
    if (value.type !== 'ArrayExpression' || !Array.isArray(value.elements)) {
        return null;
    }
    const entries: SendEntry[] = [];
    for (const element of value.elements) {
        if (!isNode(element)) {
            return null;
        }
        const entry = entryOf(element, buses);
        if (!entry) {
            return null;
        }
        entries.push(entry);
    }
    return { entries, list: value };
}

function optionsOf(call: ShorelineNode): ShorelineNode | undefined | null {
    const args = Array.isArray(call.arguments)
        ? call.arguments.filter((a): a is ShorelineNode => isNode(a))
        : [];
    if (args.length > 1) {
        return null;
    }
    const options = args[0];
    if (options === undefined) {
        return undefined;
    }
    return options.type === 'ObjectExpression' ? options : null;
}

function sendsEdit(
    parsed: ParseResult,
    call: ShorelineNode,
    chainedAfter: boolean,
    bus: string,
    levelText: string | null,
    buses: ReadonlySet<string>,
): TrackSourceEdit | null {
    const source = parsed.source;
    const options = optionsOf(call);
    const props =
        options && Array.isArray(options.properties)
            ? options.properties.filter((p): p is ShorelineNode => isNode(p))
            : [];
    if (options === null || props.some((p) => p.type === 'SpreadElement')) {
        return null;
    }
    const property = options && findProperty(options, 'sends');
    if (!property) {
        return levelText === null
            ? null
            : trackOptionEdit(
                  parsed,
                  call,
                  'sends',
                  `[${bus}, ${levelText}]`,
                  () => false,
                  chainedAfter,
              );
    }
    if (
        property.type !== 'Property' ||
        property.shorthand ||
        property.kind !== 'init' ||
        !isNode(property.value)
    ) {
        return null;
    }
    const sends = parseSends(property.value, buses);
    if (!sends) {
        return null;
    }
    const matches = sends.entries.filter((e) => e.bus === bus);
    if (matches.length > 1) {
        return null;
    }
    const [entry] = matches;
    const replace = (
        node: ShorelineNode,
        text: string,
    ): TrackSourceEdit | null =>
        source.slice(node.start, node.end) === text
            ? null
            : { end: node.end, start: node.start, text };

    if (levelText === null) {
        if (!entry) {
            return null;
        }
        if (!sends.list || sends.entries.length === 1) {
            return trackOptionEdit(
                parsed,
                call,
                'sends',
                null,
                () => true,
                chainedAfter,
            );
        }
        const els = (sends.list.elements as ShorelineNode[]).filter((e) =>
            isNode(e),
        );
        return {
            ...removalSpan(entry.node, sends.list, els, source),
            text: '',
        };
    }

    if (entry) {
        if (entry.level) {
            return isNumber(entry.level)
                ? replace(entry.level, levelText)
                : null;
        }
        return Number(levelText) === SEND_LEVEL_RANGE.max
            ? null
            : replace(entry.node, `[${bus}, ${levelText}]`);
    }
    const added = `[${bus}, ${levelText}]`;
    if (!sends.list) {
        const value = property.value;
        return replace(
            value,
            `[${source.slice(value.start, value.end)}, ${added}]`,
        );
    }
    const append = appendArrayElement(parsed, sends.list, added);
    return (
        append && {
            end: append.span.end,
            start: append.span.start,
            text: append.newText,
        }
    );
}

export function computeTrackSendEdit(
    source: string,
    anchor: number,
    name: string,
    bus: string,
    level: number | null,
    fromTrack: boolean,
    buses: ReadonlySet<string>,
): TrackSourceEdit | null {
    const levelText = level === null ? null : formatControlValue(level);
    return computeTrackOptionsEdit(
        source,
        anchor,
        name,
        fromTrack,
        (parsed, call, chainedAfter) =>
            sendsEdit(parsed, call, chainedAfter, bus, levelText, buses),
        levelText === null ? null : `sends: [${bus}, ${levelText}]`,
    );
}
