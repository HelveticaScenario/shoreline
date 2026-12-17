/**
 * Finds the controls and control groups a patch declares, without running it.
 * A broken statement is read as far as it can be, so its controls stay in the
 * panel while it is being typed.
 */
import type { ShorelineNode, SourceSpan } from '../ast';
import {
    booleanLiteral,
    callArguments,
    controlLiteral,
    stringLiteral,
} from '../astLiterals';
import type { PatchDialect } from '../dialect';
import { parseShoreline } from '../parser';
import type { ButtonDefinition } from '../../shared/dsl/buttonTypes';
import { findControlCalls, GROUP_ARG_INDEX } from './controlCalls';
import {
    bindingCollapseEdit,
    bindingGroups,
    collapsedCommentSpan,
    type BindingGroupInfo,
} from './bindingGroups';
import { controlKey } from './findControl';
import type { SliderDefinition } from '../../shared/dsl/sliderTypes';
import { parseSliderValue } from '../../shared/dsl/sliderUnits';
import {
    appendObjectArgument,
    appendObjectProperty,
    type CodeStyle,
} from '../edits/listEdits';
import { argumentList, assignedValue, findProperty } from '../edits/nodeLists';
import { strictNode } from '../edits/strictParse';
import { spanOf } from '../spans';
import type { SourceEdit } from '../textEdit';

interface CallSite {
    callStart: number;
    argsStart: number;
}

export type StaticSlider = Omit<
    SliderDefinition,
    'moduleId' | 'sourceLocation'
> &
    CallSite & {
        valueRange: SourceSpan;
    };

export type StaticButton = Omit<
    ButtonDefinition,
    'moduleId' | 'sourceLocation'
> &
    CallSite & {
        stateRange: SourceSpan | null;
    };

export interface StaticGroup extends CallSite {
    label: string;
    group: string[];
    collapsed: boolean;
    collapsible: boolean;
    /** True when created automatically for a `.sl2` top-level binding. */
    auto?: boolean;
}

interface IncompleteControl extends CallSite {
    label: string;
    group: string[];
    incomplete: true;
}

interface StaticControls {
    sliders: Array<StaticSlider | IncompleteControl>;
    buttons: Array<StaticButton | IncompleteControl>;
    groups: StaticGroup[];
}

export interface ResolvedControls {
    sliders: Array<StaticSlider & { incomplete: boolean }>;
    buttons: Array<StaticButton & { incomplete: boolean }>;
    groups: StaticGroup[];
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
    const literals = args.slice(1, 4).map(controlLiteral);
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
            valueRange: spanOf(args[1]),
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
              stateRange: spanOf(args[1]),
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
    const prop = findProperty(params, 'collapsed');
    if (!prop) {
        return { kind: 'insert', params };
    }
    const literal = assignedValue(prop);
    const state = booleanLiteral(literal);
    return literal && state !== null
        ? { kind: 'replace', literal, state }
        : null;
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

/**
 * The edit that writes a group's collapsed state into the `$cGroup` call or
 * `.sl2` top-level binding at `callStart`, or null when its source has no
 * editable form for it.
 */
export function groupCollapseEdit(
    source: string,
    callStart: number,
    collapsed: boolean,
    layout: CodeStyle,
    dialect?: PatchDialect,
): SourceEdit | null {
    const patch = parseShoreline(source, { dialect });
    const found = findControlCalls(patch.program).find(
        (c) => c.kind === '$cGroup' && c.name.start === callStart,
    );
    if (found) {
        const strict = strictNode(patch, found.call);
        const target = strict && collapseTarget(callArguments(strict.node));
        if (!strict || !target) {
            return null;
        }
        const { node: call, parsed } = strict;
        if (target.kind === 'replace') {
            return { ...spanOf(target.literal), text: String(collapsed) };
        }
        const prop = `collapsed: ${String(collapsed)}`;
        return target.kind === 'insert'
            ? appendObjectProperty(parsed, target.params, prop, layout)
            : appendObjectArgument(parsed, call, prop, layout);
    }
    const binding = bindingGroups(patch.program).find(
        ({ node }) => node.start === callStart,
    );
    return binding
        ? bindingCollapseEdit(source, patch.comments, binding.node, collapsed)
        : null;
}

export function extractControls(
    source: string,
    dialect?: PatchDialect,
): StaticControls {
    const parsed = parseShoreline(source, { dialect });
    const sliders: StaticControls['sliders'] = [];
    const buttons: StaticControls['buttons'] = [];
    const groups: StaticGroup[] = [];
    const controlKeys = new Set<string>();
    const groupKeys = new Set<string>();
    const neededBindingPaths = new Set<string>();
    const owningBindingByPath = new Map<string, BindingGroupInfo>();

    for (const found of findControlCalls(parsed.program)) {
        const { autoBinding, kind, call, name } = found;
        const group = [...found.group];
        const args = callArguments(call);
        const label = args[0] ? stringLiteral(args[0]) : null;
        if (label === null) {
            continue;
        }
        const site: CallSite = {
            argsStart: argumentList(call, source)?.open ?? name.end + 1,
            callStart: name.start,
        };
        const key = controlKey({ group, label });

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
        if (autoBinding && group.length > 0) {
            const fullKey = JSON.stringify(group);
            if (!owningBindingByPath.has(fullKey)) {
                owningBindingByPath.set(fullKey, autoBinding);
            }
            for (let depth = 1; depth <= group.length; depth++) {
                neededBindingPaths.add(JSON.stringify(group.slice(0, depth)));
            }
        }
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

    if (neededBindingPaths.size > 0) {
        const pushAutoGroup = (binding: BindingGroupInfo): void => {
            const fullKey = JSON.stringify(binding.path);
            if (!neededBindingPaths.has(fullKey) || groupKeys.has(fullKey)) {
                return;
            }
            groupKeys.add(fullKey);
            groups.push({
                argsStart: binding.node.start,
                auto: true,
                callStart: binding.node.start,
                collapsed:
                    collapsedCommentSpan(
                        source,
                        parsed.comments,
                        binding.node,
                    ) !== null,
                collapsible: true,
                group: binding.path.slice(0, -1),
                label: binding.name,
            });
        };
        for (const binding of owningBindingByPath.values()) {
            pushAutoGroup(binding);
        }
        for (const binding of bindingGroups(parsed.program)) {
            pushAutoGroup(binding);
        }
        groups.sort((a, b) => a.callStart - b.callStart);
    }

    return { buttons, groups, sliders };
}

export function isIncomplete(
    control: StaticSlider | StaticButton | IncompleteControl,
): control is IncompleteControl {
    return 'incomplete' in control;
}

/** Each control, as `previous` has it when its text is incomplete. */
function resolved<T extends StaticSlider | StaticButton>(
    controls: ReadonlyArray<T | IncompleteControl>,
    previous: readonly T[] = [],
): Array<T & { incomplete: boolean }> {
    const known = new Map(previous.map((one) => [controlKey(one), one]));
    return controls.flatMap((control): Array<T & { incomplete: boolean }> => {
        if (!isIncomplete(control)) {
            return [{ ...control, incomplete: false }];
        }
        const { argsStart, callStart } = control;
        const before = known.get(controlKey(control));
        return before
            ? [
                  Object.assign({}, before, {
                      argsStart,
                      callStart,
                      incomplete: true,
                  }),
              ]
            : [];
    });
}

export function resolveControls(
    current: StaticControls,
    previous: ResolvedControls | null = null,
): ResolvedControls {
    const sliders = resolved(current.sliders, previous?.sliders);
    const buttons = resolved(current.buttons, previous?.buttons);
    const hasAuto = current.groups.some((g) => g.auto);
    let groups = current.groups;
    if (hasAuto) {
        const usedPaths = new Set<string>();
        const markPrefixes = (path: readonly string[]) => {
            for (let depth = 1; depth <= path.length; depth++) {
                usedPaths.add(JSON.stringify(path.slice(0, depth)));
            }
        };
        for (const s of sliders) {
            markPrefixes(s.group);
        }
        for (const b of buttons) {
            markPrefixes(b.group);
        }
        for (const g of current.groups) {
            if (!g.auto) {
                markPrefixes([...g.group, g.label]);
            }
        }
        groups = current.groups.filter(
            (g) =>
                !g.auto || usedPaths.has(JSON.stringify([...g.group, g.label])),
        );
    }
    return {
        buttons,
        groups,
        sliders,
    };
}
