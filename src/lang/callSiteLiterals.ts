import { isIdentifier, isNode, LineIndex, walkAst, type Program } from './ast';
import {
    booleanLiteral,
    dottedName,
    propertyName,
    signedNumericLiteral,
    stringLiteral,
} from './astLiterals';

export interface CallLiteralArg {
    index: number;
    name?: string;
    start: number;
    end: number;
    line: number;
    column: number;
    value: string | number | boolean;
}

export interface CallSiteLiteralRecord {
    callee: string;
    calleeStart: number;
    calleeEnd: number;
    callStart: number;
    callEnd: number;
    line: number;
    column: number;
    args: CallLiteralArg[];
}

/**
 * Extracts a lightweight call-site literal table from Stage 1 AST, allowing the
 * runtime to locate literal argument spans without re-parsing.
 */
export function extractCallSiteLiterals(
    program: Program,
    source: string,
): CallSiteLiteralRecord[] {
    const lines = new LineIndex(source);
    const records: CallSiteLiteralRecord[] = [];

    walkAst(program, (node) => {
        if (node.type !== 'CallExpression' || !isNode(node.callee)) {
            return;
        }
        const calleeName =
            node.callee.type === 'MemberExpression' &&
            node.callee.computed === false &&
            isIdentifier(node.callee.property)
                ? (dottedName(node.callee) ?? `.${node.callee.property.name}`)
                : dottedName(node.callee);
        if (!calleeName) {
            return;
        }

        const anchorOffset =
            node.callee.type === 'MemberExpression' &&
            isNode(node.callee.property)
                ? node.callee.property.start
                : node.callee.start;
        const pos = lines.positionAt(anchorOffset);

        const args: CallLiteralArg[] = [];
        const argNodes = Array.isArray(node.arguments) ? node.arguments : [];
        for (let i = 0; i < argNodes.length; i++) {
            const arg = argNodes[i];
            if (!isNode(arg)) {
                continue;
            }
            const primitive =
                signedNumericLiteral(arg) ??
                booleanLiteral(arg) ??
                stringLiteral(arg);
            if (primitive !== null) {
                const argPos = lines.positionAt(arg.start);
                args.push({
                    column: argPos.character + 1,
                    end: arg.end,
                    index: i,
                    line: argPos.line + 1,
                    start: arg.start,
                    value: primitive,
                });
                continue;
            }
            if (
                arg.type === 'ObjectExpression' &&
                Array.isArray(arg.properties)
            ) {
                for (const prop of arg.properties) {
                    if (
                        !isNode(prop) ||
                        prop.type !== 'Property' ||
                        !isNode(prop.value)
                    ) {
                        continue;
                    }
                    const key = propertyName(prop);
                    if (!key) {
                        continue;
                    }
                    const val =
                        signedNumericLiteral(prop.value) ??
                        booleanLiteral(prop.value) ??
                        stringLiteral(prop.value);
                    if (val !== null) {
                        const valPos = lines.positionAt(prop.value.start);
                        args.push({
                            column: valPos.character + 1,
                            end: prop.value.end,
                            index: i,
                            line: valPos.line + 1,
                            name: key,
                            start: prop.value.start,
                            value: val,
                        });
                    }
                }
            }
        }

        records.push({
            args,
            callEnd: node.end,
            callStart: node.start,
            callee: calleeName,
            calleeEnd: node.callee.end,
            calleeStart: node.callee.start,
            column: pos.character + 1,
            line: pos.line + 1,
        });
    });

    return records;
}
