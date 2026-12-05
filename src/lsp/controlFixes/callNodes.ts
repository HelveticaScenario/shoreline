import { controlLiteral, type ShorelineNode } from '@shoreline/lang';
import type { ParamLiteral } from './controlChoices';

/** The literal a control can hold that `node` is, or null. */
export function asLiteral(
    node: ShorelineNode,
    source: string,
): ParamLiteral | null {
    const value = controlLiteral(node);
    return value === null
        ? null
        : { text: source.slice(node.start, node.end), value };
}
