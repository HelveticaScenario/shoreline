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
    reading: readonly Binding[] = [],
): string[] | null {
    const args = callArguments(call);
    if (kind !== '$cGroup') {
        const arg = args[GROUP_ARG_INDEX[kind]];
        return arg ? groupPathOf(arg, scopes, reading) : [];
    }
    const params = args[1];
    if (!params) {
        return [];
    }
    const options =
        params.type === 'ObjectExpression' ? propertiesOf(params) : null;
    if (!options?.every(isField)) {
        return null;
    }
    const group = options.find((option) => propertyName(option) === 'group');
    return group ? groupPathOf(group.value, scopes, reading) : [];
}

function groupPathOf(
    expr: ShorelineNode,
    scopes: ScopeIndex,
    reading: readonly Binding[] = [],
): string[] | null {
    const node = unwrapExpression(expr);
    if (isIdentifier(node) || isValueBindingReference(node)) {
        const binding = scopes.resolve(node);
        return binding?.init && !reading.includes(binding)
            ? groupPathOf(binding.init, scopes, [...reading, binding])
            : null;
    }
    if (kindOf(node, scopes) !== '$cGroup') {
        return null;
    }
    const label = stringLiteral(callArguments(node)[0]);
    if (label === null) {
        return null;
    }
    const parent = groupOfCall(node, '$cGroup', scopes, reading);
    return parent ? [...parent, label] : null;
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
export const findControlCalls = oncePer((program: Program) => {
    const scopes = buildScopes(program);
    return allControlCalls(program).flatMap((found) => {
        const group = groupOfCall(found.call, found.kind, scopes);
        return group ? [{ ...found, group }] : [];
    });
});

/**
 * Labels of every ungrouped control in the patch. Sliders and buttons share
 * one label namespace per group, and the generated controls are ungrouped.
 */
export function ungroupedLabels(program: Program): Set<string> {
    return new Set(
        findControlCalls(program).flatMap(({ call, group, kind }) => {
            const label = stringLiteral(callArguments(call)[0]);
            return kind !== '$cGroup' && group.length === 0 && label !== null
                ? [label]
                : [];
        }),
    );
}
