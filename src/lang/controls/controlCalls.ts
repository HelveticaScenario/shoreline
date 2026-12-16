/**
 * Locates DSL control calls (`$slider`, `$btn`, `$toggleBtn`, `$cGroup`) and
 * resolves the statically known control group path each belongs to.
 */
import {
    isIdentifier,
    isValueBindingReference,
    type Program,
    type ShorelineNode,
} from '../ast';
import { callArguments, stringLiteral } from '../astLiterals';
import { isGlobal } from '../effects/values';
import { isField, propertiesOf } from '../edits/nodeLists';
import { propertyName, unwrapExpression } from '../nodeQueries';
import { oncePer } from '../oncePer';
import { buildScopes, type Binding, type ScopeIndex } from '../scope';
import { walkAst } from '../walk';
import { bindingAtOffset } from './bindingGroups';

type ControlKind = '$slider' | '$btn' | '$toggleBtn' | '$cGroup';

export const GROUP_ARG_INDEX = {
    $btn: 1,
    $slider: 4,
    $toggleBtn: 2,
} as const;

const KINDS = new Set<string>(['$slider', '$btn', '$toggleBtn', '$cGroup']);

export interface ControlCall {
    kind: ControlKind;
    call: ShorelineNode;
    /** The callee name node (`$slider`, …) */
    name: ShorelineNode;
}

interface PlacedControlCall extends ControlCall {
    group: string[];
    /** True when the control's group came from its enclosing `.sl2` binding. */
    autoBinding: boolean;
}

/** The control `call` makes by naming the DSL's own function directly. */
function kindOf(call: ShorelineNode, scopes: ScopeIndex): ControlKind | null {
    if (call.type !== 'CallExpression' || call.optional) {
        return null;
    }
    const { callee } = call;
    if (
        !isIdentifier(callee) ||
        callee.extra?.parenStart !== undefined ||
        !KINDS.has(callee.name)
    ) {
        return null;
    }
    return isGlobal(callee, scopes) ? (callee.name as ControlKind) : null;
}

function groupOfCall(
    call: ShorelineNode,
    kind: ControlKind,
    scopes: ScopeIndex,
    program: Program,
    reading: readonly Binding[] = [],
): { group: string[]; autoBinding: boolean } | null {
    const args = callArguments(call);
    if (kind !== '$cGroup') {
        const arg = args[GROUP_ARG_INDEX[kind]];
        if (arg) {
            const explicit = groupPathOf(arg, scopes, program, reading);
            return explicit ? { autoBinding: false, group: explicit } : null;
        }
        const binding = bindingAtOffset(program, call.start);
        return binding
            ? { autoBinding: true, group: [...binding.path] }
            : { autoBinding: false, group: [] };
    }
    const params = args[1];
    if (!params) {
        return { autoBinding: false, group: [] };
    }
    const options =
        params.type === 'ObjectExpression' ? propertiesOf(params) : null;
    if (!options?.every(isField)) {
        return null;
    }
    const group = options.find((option) => propertyName(option) === 'group');
    if (!group) {
        return { autoBinding: false, group: [] };
    }
    const parent = groupPathOf(group.value, scopes, program, reading);
    return parent ? { autoBinding: false, group: parent } : null;
}

function groupPathOf(
    expr: ShorelineNode,
    scopes: ScopeIndex,
    program: Program,
    reading: readonly Binding[] = [],
): string[] | null {
    const node = unwrapExpression(expr);
    if (isIdentifier(node) || isValueBindingReference(node)) {
        const binding = scopes.resolve(node);
        return binding?.init && !reading.includes(binding)
            ? groupPathOf(binding.init, scopes, program, [...reading, binding])
            : null;
    }
    if (kindOf(node, scopes) !== '$cGroup') {
        return null;
    }
    const label = stringLiteral(callArguments(node)[0]);
    if (label === null) {
        return null;
    }
    const parent = groupOfCall(node, '$cGroup', scopes, program, reading);
    return parent ? [...parent.group, label] : null;
}

/** Every control call in `program`, ordered by callee start offset. */
export const allControlCalls = oncePer((program: Program) => {
    const calls: ControlCall[] = [];
    const scopes = buildScopes(program);
    walkAst(program, (node) => {
        const kind = kindOf(node, scopes);
        if (kind && 'callee' in node) {
            calls.push({ call: node, kind, name: node.callee });
        }
    });
    calls.sort((a, b) => a.name.start - b.name.start);
    return calls as readonly ControlCall[];
});

/**
 * The control calls in `program` whose group the text alone gives, each with
 * the path of that group, [] for none. Ordered by callee start offset.
 */
export const findControlCalls = oncePer(
    (program: Program): readonly PlacedControlCall[] => {
        const scopes = buildScopes(program);
        return allControlCalls(program).flatMap((found) => {
            const placed = groupOfCall(found.call, found.kind, scopes, program);
            return placed ? [{ ...found, ...placed }] : [];
        });
    },
);

function samePath(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((part, i) => part === b[i]);
}

/**
 * Labels of every control in the default group for a newly generated control at
 * `atOffset`: ungrouped controls in `.sl`, or controls in the enclosing binding's
 * automatic cGroup in `.sl2`. Sliders and buttons share one label namespace per
 * group.
 */
export function ungroupedLabels(
    program: Program,
    atOffset?: number,
): Set<string> {
    const targetGroup =
        atOffset !== undefined
            ? (bindingAtOffset(program, atOffset)?.path ?? [])
            : [];
    return new Set(
        findControlCalls(program).flatMap(({ call, group, kind }) => {
            const label = stringLiteral(callArguments(call)[0]);
            return kind !== '$cGroup' &&
                samePath(group, targetGroup) &&
                label !== null
                ? [label]
                : [];
        }),
    );
}
