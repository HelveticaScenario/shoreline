import { isTrackStatement } from './ast';
import { blankComments, isCastArrow } from './castArrow';
import { isOpenNode, openNode, type BaseNode, type OpenNode } from './nodeBase';
import type { ParseResult } from './parser';
import { isPlainName } from './prettierQuotes';
import { canonicalizeTrackLabel } from './trackLabels';
import { walkAst } from './walk';

/** Where text is, how it is spelled, and what a reader of the tree derives. */
const IGNORED_KEYS = new Set([
    'comments',
    'dialect',
    'end',
    'extra',
    'loc',
    'operatorEnd',
    'operatorStart',
    'range',
    'raw',
    'sourceType',
    'start',
]);

function nameOf(node: OpenNode): unknown {
    switch (node.type) {
        case 'Identifier':
            return node.name;
        case 'Literal':
            return String(node.value);
        default:
            return canonical(node);
    }
}

function literal({ bigint, raw, regex, value }: OpenNode): unknown {
    if (regex) {
        // Recovery leaves an unfinished regex without its pattern, and
        // sometimes its flags: its text stands in for both.
        const { flags = '', pattern = raw } = regex as {
            flags?: string;
            pattern?: string;
        };
        return { flags: flags.split('').sort().join(''), pattern };
    }
    return typeof bigint === 'string' ? { bigint } : { literal: value };
}

function plainTemplate(node: OpenNode): string | null {
    const quasis = node.quasis as { value: { cooked: string | null } }[];
    return quasis.length === 1 ? quasis[0].value.cooked : null;
}

/** The operands of a chain of one logical operator, however it is grouped. */
function operands(node: OpenNode, operator: unknown): unknown[] {
    return node.type === 'LogicalExpression' && node.operator === operator
        ? [
              ...operands(node.left as OpenNode, operator),
              ...operands(node.right as OpenNode, operator),
          ]
        : [canonical(node)];
}

/** `(a?.b)?.c` is `a?.b?.c`. */
function chainedBase(node: OpenNode, base: OpenNode): OpenNode {
    return node.optional === true && base.type === 'ChainExpression'
        ? (base.expression as OpenNode)
        : base;
}

/** A class whose `extends A<T>` reads the same wherever its lines break. */
function classFields(node: OpenNode): Record<string, unknown> {
    const superClass = node.superClass as OpenNode | null;
    return superClass?.type === 'TSInstantiationExpression'
        ? fields({
              ...node,
              superClass: superClass.expression,
              superTypeParameters: superClass.typeArguments,
          })
        : fields(node);
}

function fields(node: OpenNode): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(node).sort()) {
        const value = node[key];
        // A flag that is off may be left out.
        if (IGNORED_KEYS.has(key) || value === false) {
            continue;
        }
        if (Array.isArray(value)) {
            const isBlockExprBody =
                node.type === 'BlockExpression' && key === 'body';
            const lastIndex = value.length - 1;
            out[key] = value
                .filter(
                    (item, i) =>
                        item?.type !== 'EmptyStatement' ||
                        (isBlockExprBody && i === lastIndex),
                )
                .map((item) => (isOpenNode(item) ? canonical(item) : item));
        } else if (isOpenNode(value)) {
            out[key] = isPlainName(node, key)
                ? nameOf(value)
                : canonical(chainedBase(node, value));
        } else {
            out[key] = value;
        }
    }
    return out;
}

/** `node` as plain data, alike for every way Prettier may lay it out. */
function canonical(node: OpenNode): unknown {
    if (isTrackStatement(node)) {
        return {
            body: canonical(openNode(node.body)),
            label: canonicalizeTrackLabel(node.label.raw),
        };
    }
    switch (node.type) {
        case 'ClassDeclaration':
        case 'ClassExpression':
            return classFields(node);
        case 'Literal':
            return literal(node);
        case 'LogicalExpression':
            return {
                operands: operands(node, node.operator),
                operator: node.operator,
            };
        case 'ParenthesizedExpression':
            return canonical(node.expression as OpenNode);
        case 'TaggedTemplateExpression':
            return {
                ...fields(node),
                quasi: fields(node.quasi as OpenNode),
            };
        case 'TemplateLiteral': {
            const text = plainTemplate(node);
            return text === null ? fields(node) : { literal: text };
        }
        case 'TSIntersectionType':
        case 'TSUnionType': {
            const types = node.types as OpenNode[];
            return types.length === 1 ? canonical(types[0]) : fields(node);
        }
        case 'TSParenthesizedType':
            return canonical(node.typeAnnotation as OpenNode);
        default:
            return fields(node);
    }
}

function comments({ comments: found }: ParseResult): string[] {
    return found
        .map(({ type, value }) =>
            [type, ...value.split(/\r\n?|\n/).map((line) => line.trim())].join(
                '\n',
            ),
        )
        .sort();
}

/** Every keyword and name outside text the tree spells out, some of which it has no node for. */
function words({ comments: found, program, source }: ParseResult): string[] {
    const spelled = found.map(({ end, start }) => ({ end, start }));
    walkAst(program, (node, parent, key) => {
        if (
            node.type === 'Literal' ||
            node.type === 'TemplateElement' ||
            (parent !== null && key !== null && isPlainName(parent, key))
        ) {
            spelled.push(node);
        }
        if (isTrackStatement(node)) {
            spelled.push(node.label);
        }
    });
    let rest = '';
    let at = 0;
    for (const { end, start } of spelled.sort((a, b) => a.start - b.start)) {
        rest += `${source.slice(at, Math.max(at, start))} `;
        at = Math.max(at, end);
    }
    rest += source.slice(at);
    return (rest.match(/[\p{ID_Start}$_][\p{ID_Continue}$]*/gu) ?? []).sort();
}

/** For each arrow function in source order, whether it is a cast of one. */
function casts({ comments: found, program, source }: ParseResult): boolean[] {
    const code = blankComments(source, found);
    const arrows: BaseNode[] = [];
    walkAst(program, (node) => {
        if (node.type === 'ArrowFunctionExpression') {
            arrows.push(node);
        }
    });
    return arrows
        .sort((a, b) => a.start - b.start)
        .map((arrow) => isCastArrow(arrow, code));
}

/** Null for a patch nested deeper than the call stack. */
function fingerprint(parsed: ParseResult): string | null {
    try {
        return JSON.stringify([
            canonical(openNode(parsed.program)),
            comments(parsed),
            words(parsed),
            casts(parsed),
        ]);
    } catch (err) {
        if (err instanceof RangeError) {
            return null;
        }
        throw err;
    }
}

/**
 * Whether two patches are the same program with the same comments, laid out
 * and quoted in any way. Patches nested too deeply to tell are not.
 */
export function sameProgram(a: ParseResult, b: ParseResult): boolean {
    const first = fingerprint(a);
    return first !== null && first === fingerprint(b);
}
