import {
    outerRange,
    type BlockExpression,
    type InlineBindingExpression,
    type InvalidPatternQuote,
    type TrackStatement,
    type ValueBindingReference,
    type ValueBindingStatement,
} from './ast';
import { openNode, type OpenNode } from './nodeBase';
import { identifier, make, type TreeSource } from './prettierNodes';
import { canonicalizeTrackLabel } from './trackLabels';

/** The source text of a `$'...'` pattern, printed as it is written. */
export const RAW_PATTERN_QUOTE = 'rawShorelinePatternQuote';

/** Marks the label of a track, apart from a label on any other statement. */
export const TRACK = 'shorelineTrack';

/** Marks a `.sl2` `~name: expr` value binding label. */
export const VALUE_BINDING = 'shorelineValueBinding';

/** `(a: T := 1)` or `(a: T)`, which without its brackets is a label. */
export function keepBrackets(node: OpenNode): OpenNode {
    const typed =
        node.type === 'TSTypeCastExpression' ||
        (node.operator === ':=' && 'typeAnnotation' in (node.left as OpenNode));
    return typed
        ? make('ParenthesizedExpression', outerRange(node), {
              expression: node,
          })
        : node;
}

export function trackStatement(node: TrackStatement): OpenNode {
    const { start } = outerRange(node.body);
    return make('LabeledStatement', node, {
        [TRACK]: true,
        body: make(
            'ExpressionStatement',
            { end: node.end, start },
            { expression: keepBrackets(openNode(node.body)) },
        ),
        label: make('Identifier', node.label, {
            name: canonicalizeTrackLabel(node.label.raw),
        }),
    });
}

export function valueBindingStatement(node: ValueBindingStatement): OpenNode {
    const { start } = outerRange(node.body);
    return make('LabeledStatement', node, {
        [TRACK]: true,
        [VALUE_BINDING]: true,
        body: make(
            'ExpressionStatement',
            { end: node.end, start },
            { expression: keepBrackets(openNode(node.body)) },
        ),
        label: make('Identifier', node.label, {
            name: node.label.raw,
        }),
    });
}

export function valueBindingReference(node: ValueBindingReference): OpenNode {
    return make('Identifier', node, {
        name: `~${node.name}`,
    });
}

export function blockExpression(node: BlockExpression): OpenNode {
    return make('BlockExpression', node, {
        body: node.body,
        directives: [],
    });
}

export function inlineBinding(node: InlineBindingExpression): OpenNode {
    const { right, typeAnnotation } = node;
    const id = openNode(node.id);
    if (typeAnnotation) {
        id.typeAnnotation = typeAnnotation;
        id.end = typeAnnotation.end;
        id.range = [id.start, id.end];
    }
    return make('AssignmentExpression', node, {
        left: id,
        operator: ':=',
        right,
    });
}

export function patternQuote(
    node: InvalidPatternQuote,
    { text }: TreeSource,
): OpenNode {
    const body = { end: node.end - 1, start: node.start + 2 };
    const raw = node.rawString.slice(1, -1);
    return make('TaggedTemplateExpression', node, {
        [RAW_PATTERN_QUOTE]: text.slice(node.start, node.end),
        quasi: make(
            'TemplateLiteral',
            { end: node.end, start: node.start + 1 },
            {
                expressions: [],
                quasis: [
                    make('TemplateElement', body, {
                        tail: true,
                        value: { cooked: raw, raw },
                    }),
                ],
            },
        ),
        tag: identifier('$', node.start),
    });
}
