import type { ShorelineDiagnostic, ShorelineNode } from '../ast';
import {
    booleanLiteral,
    callArguments,
    controlLiteral,
    stringLiteral,
} from '../astLiterals';
import { propertyName, unwrapExpression } from '../nodeQueries';
import { assignedValue, propertiesOf } from '../edits/nodeLists';
import type { ControlCall } from '../controls/controlCalls';
import { diagnostic } from '../diagnostics';

/**
 * The arguments of a control call the Control panel cannot read. The panel
 * shows controls before the patch runs and rewrites their literals in place.
 */
export function controlErrors({
    call,
    kind,
}: ControlCall): ShorelineDiagnostic[] {
    const errors: ShorelineDiagnostic[] = [];
    const refuse = (at: ShorelineNode, rule: string): void => {
        errors.push(diagnostic('CONTROL', at, `${kind}() ${rule}`));
    };
    const args = callArguments(call);
    if (args.length > 0 && stringLiteral(args[0]) === null) {
        refuse(args[0], 'label (argument 1) must be a string literal');
    }
    if (kind === '$slider') {
        const names = ['value', 'min', 'max'];
        for (const [i, arg] of args.slice(1, 4).entries()) {
            if (controlLiteral(arg) === null) {
                refuse(
                    arg,
                    `${names[i]} (argument ${i + 2}) must be a numeric or string literal`,
                );
            }
        }
    } else if (kind === '$toggleBtn') {
        if (args.length > 1 && booleanLiteral(args[1]) === null) {
            refuse(
                args[1],
                'initial state (argument 2) must be a true or false literal',
            );
        }
    } else if (kind === '$cGroup' && args.length > 1) {
        const [, written] = args;
        const params = unwrapExpression(written);
        if (params !== written && params.type === 'ObjectExpression') {
            // Compiling removes a cast, so the run cannot see it.
            refuse(
                written,
                'params (argument 2) must be a plain object literal, without a cast or a name',
            );
        }
        const collapsed = propertiesOf(written).find(
            (prop) => propertyName(prop) === 'collapsed',
        );
        if (collapsed && booleanLiteral(assignedValue(collapsed)) === null) {
            refuse(collapsed, 'collapsed must be a true or false literal');
        }
    }
    return errors;
}
