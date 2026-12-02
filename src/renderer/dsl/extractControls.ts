/**
 * Statically extracts the controls and control groups declared in Shoreline
 * source using `@shoreline/lang`, supporting 60fps panel sync and mid-edit
 * recovery via `acorn-loose`.
 */
import {
    booleanLiteral,
    isNode,
    negatableNumber,
    parseShoreline,
    propertyName,
    stringLiteral,
    type ShorelineNode,
} from '@shoreline/lang';
import type { ButtonDefinition } from '../../shared/dsl/buttonTypes';
import {
    findControlCalls,
    GROUP_ARG_INDEX,
} from '../../shared/dsl/controlCalls';
import type { SliderDefinition } from '../../shared/dsl/sliderTypes';
import { parseSliderValue } from '../../shared/dsl/sliderUnits';
import {
    appendObjectArgument,
    appendObjectProperty,
    callParens,
    type CodeStyle,
} from './listEdits';

export interface SourceRange {
    start: number;
    end: number;
}

interface CallSite {
    callStart: number;
    argsStart: number;
}

export type StaticSlider = Omit<
    SliderDefinition,
    'moduleId' | 'sourceLocation'
> &
    CallSite & {
        valueRange: SourceRange;
    };

export type StaticButton = Omit<
    ButtonDefinition,
    'moduleId' | 'sourceLocation'
> &
    CallSite & {
        stateRange: SourceRange | null;
    };

export interface StaticGroup extends CallSite {
    label: string;
    group: string[];
    collapsed: boolean;
    collapsible: boolean;
}

export interface IncompleteControl extends CallSite {
    label: string;
    group: string[];
    incomplete: true;
}

export interface StaticControls {
    sliders: Array<StaticSlider | IncompleteControl>;
    buttons: Array<StaticButton | IncompleteControl>;
    groups: StaticGroup[];
}

export interface ResolvedControls {
    sliders: Array<StaticSlider & { incomplete: boolean }>;
    buttons: Array<StaticButton & { incomplete: boolean }>;
    groups: StaticGroup[];
}

function rangeOf(node: ShorelineNode): SourceRange {
    return { end: node.end, start: node.start };
}

function sliderLiteral(node: ShorelineNode): number | string | null {
    return stringLiteral(node, true) ?? negatableNumber(node);
}

function arityOk(args: readonly ShorelineNode[], groupIndex: number): boolean {
    return args.length === groupIndex || args.length === groupIndex + 1;
}

function toSlider(
    args: readonly ShorelineNode[],
): Pick<StaticSlider, 'max' | 'min' | 'unit' | 'value' | 'valueRange'> | null {
    if (!arityOk(args, GROUP_ARG_INDEX.$slider)) {
        return null;
    }
    const literals = args.slice(1, 4).map(sliderLiteral);
    if (literals.some((l) => l === null)) {
        return null;
    }
    try {
        const [value, min, max] = literals.map((l) =>
            parseSliderValue(l as number | string),
        );
        if (value.unit !== min.unit || value.unit !== max.unit) {
            return null;
        }
        if (min.volts >= max.volts) {
            return null;
        }
        return {
            max: max.volts,
            min: min.volts,
            unit: value.unit,
            value: value.volts,
            valueRange: rangeOf(args[1]),
        };
    } catch {
        return null;
    }
}

function toButton(
    kind: '$btn' | '$toggleBtn',
    args: readonly ShorelineNode[],
): Pick<StaticButton, 'mode' | 'value' | 'stateRange'> | null {
    if (kind === '$btn') {
        return arityOk(args, GROUP_ARG_INDEX.$btn)
            ? { mode: 'gate', stateRange: null, value: false }
            : null;
    }
    const state = arityOk(args, GROUP_ARG_INDEX.$toggleBtn)
        ? booleanLiteral(args[1])
        : null;
    return state === null
        ? null
        : {
              mode: 'toggle',
              stateRange: rangeOf(args[1]),
              value: state,
          };
}

type CollapseTarget =
    | { kind: 'append' }
    | { kind: 'insert'; params: ShorelineNode }
    | { kind: 'replace'; literal: ShorelineNode; state: boolean };

function collapseTarget(args: readonly ShorelineNode[]): CollapseTarget | null {
    if (args.length === 1) {
        return { kind: 'append' };
    }
    const params = args[1];
    if (args.length !== 2 || params.type !== 'ObjectExpression') {
        return null;
    }
    const props = Array.isArray(params.properties) ? params.properties : [];
    const prop = props.find(
        (p): p is ShorelineNode =>
            isNode(p) &&
            p.type === 'Property' &&
            propertyName(p) === 'collapsed',
    );
    if (!prop) {
        return { kind: 'insert', params };
    }
    const state =
        prop.kind === 'init' && !prop.shorthand && isNode(prop.value)
            ? booleanLiteral(prop.value)
            : null;
    return state === null
        ? null
        : {
              kind: 'replace',
              literal: prop.value as ShorelineNode,
              state,
          };
}

function toGroupState(
    args: readonly ShorelineNode[],
): Pick<StaticGroup, 'collapsed' | 'collapsible'> {
    const target = collapseTarget(args);
    return {
        collapsed: target?.kind === 'replace' ? target.state : false,
        collapsible: target !== null,
    };
}

export function groupCollapseEdit(
    source: string,
    callStart: number,
    collapsed: boolean,
    layout: CodeStyle,
): { span: SourceRange; text: string } | null {
    const parsed = parseShoreline(source, { recover: true });
    const found = findControlCalls(parsed.program).find(
        (c) => c.kind === '$cGroup' && c.name.start === callStart,
    );
    const args =
        found && Array.isArray(found.call.arguments)
            ? found.call.arguments.filter((a): a is ShorelineNode => isNode(a))
            : [];
    const target = found && collapseTarget(args);
    if (!found || !target) {
        return null;
    }
    if (target.kind === 'replace') {
        return {
            span: rangeOf(target.literal),
            text: String(collapsed),
        };
    }
    const prop = `collapsed: ${String(collapsed)}`;
    const edit =
        target.kind === 'insert'
            ? appendObjectProperty(parsed, target.params, prop, layout)
            : appendObjectArgument(parsed, found.call, prop, layout);
    return edit && { span: edit.span, text: edit.newText };
}

export function extractControls(source: string): StaticControls {
    const parsed = parseShoreline(source, { recover: true });
    const sliders: StaticControls['sliders'] = [];
    const buttons: StaticControls['buttons'] = [];
    const groups: StaticGroup[] = [];
    const controlKeys = new Set<string>();
    const groupKeys = new Set<string>();

    for (const found of findControlCalls(parsed.program)) {
        const { kind, call, name } = found;
        const group = [...found.group];
        const args = Array.isArray(call.arguments)
            ? call.arguments.filter((a): a is ShorelineNode => isNode(a))
            : [];
        const label = args[0] ? stringLiteral(args[0], true) : null;
        if (label === null) {
            continue;
        }
        const parens = callParens(call, source);
        const argsStart = parens ? parens.open : name.end + 1;
        const site: CallSite = {
            argsStart,
            callStart: name.start,
        };
        const key = JSON.stringify([...group, label]);

        if (kind === '$cGroup') {
            if (!groupKeys.has(key)) {
                groupKeys.add(key);
                groups.push({
                    ...site,
                    ...toGroupState(args),
                    group,
                    label,
                });
            }
            continue;
        }

        if (controlKeys.has(key)) {
            continue;
        }
        controlKeys.add(key);
        const incomplete: IncompleteControl = {
            ...site,
            group,
            incomplete: true,
            label,
        };
        if (kind === '$slider') {
            const slider = toSlider(args);
            sliders.push(
                slider ? { ...slider, ...site, group, label } : incomplete,
            );
        } else {
            const button = toButton(kind, args);
            buttons.push(
                button ? { ...button, ...site, group, label } : incomplete,
            );
        }
    }

    return { buttons, groups, sliders };
}

export function isIncomplete(
    control: StaticSlider | StaticButton | IncompleteControl,
): control is IncompleteControl {
    return 'incomplete' in control && control.incomplete;
}

export function resolveControls(
    current: StaticControls,
    previous: ResolvedControls | null | undefined = null,
): ResolvedControls {
    const keyOf = (c: { label: string; group: string[] }) =>
        JSON.stringify([...c.group, c.label]);
    const prevSliders = new Map(
        (previous?.sliders ?? []).map((s) => [keyOf(s), s]),
    );
    const prevButtons = new Map(
        (previous?.buttons ?? []).map((b) => [keyOf(b), b]),
    );

    const sliders: ResolvedControls['sliders'] = [];
    for (const s of current.sliders) {
        if (!isIncomplete(s)) {
            sliders.push({ ...s, incomplete: false });
        } else {
            const prev = prevSliders.get(keyOf(s));
            if (prev) {
                sliders.push({
                    ...prev,
                    argsStart: s.argsStart,
                    callStart: s.callStart,
                    incomplete: true,
                });
            }
        }
    }

    const buttons: ResolvedControls['buttons'] = [];
    for (const b of current.buttons) {
        if (!isIncomplete(b)) {
            buttons.push({ ...b, incomplete: false });
        } else {
            const prev = prevButtons.get(keyOf(b));
            if (prev) {
                buttons.push({
                    ...prev,
                    argsStart: b.argsStart,
                    callStart: b.callStart,
                    incomplete: true,
                });
            }
        }
    }

    return { buttons, groups: current.groups, sliders };
}
