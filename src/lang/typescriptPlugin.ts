import { tokTypes, type Parser } from 'acorn';
import type { ShorelineNode, TSImportType } from './ast';
import { CASTS } from './nodeQueries';
import type { ParserConstructor, ParserInternals } from './parserInternals';

/** Reads the TypeScript that acorn-typescript does not. */
export function typescriptPlugin(BaseParser: typeof Parser): typeof Parser {
    const Base = BaseParser as unknown as ParserConstructor;

    class TypescriptParser extends Base {
        // acorn-typescript throws a TypeError at some code that ends early or
        // has a token in the wrong place, such as `export type` by itself.
        parseStatement(
            ...args: Parameters<ParserInternals['parseStatement']>
        ): ShorelineNode {
            try {
                return super.parseStatement(...args);
            } catch (error) {
                if (error instanceof TypeError) {
                    this.unexpected();
                }
                throw error;
            }
        }

        // Code nested deeper than the call stack is for the recovery to report.
        catchStackOverflow<T>(read: () => T): T {
            return read();
        }

        // `const` type parameters of function types and methods.
        tsTryParseTypeParameters(
            parseModifiers = this.tsParseConstModifier,
        ): ShorelineNode | undefined {
            return super.tsTryParseTypeParameters(parseModifiers);
        }

        // Parameters of a signature, none of them left out.
        tsParseBindingListForSignature(): ShorelineNode[] {
            const params = this.parseBindingList(tokTypes.parenR, false, true);
            const value = params.find(
                ({ type }) => type === 'AssignmentPattern',
            );
            if (value) {
                this.raise(value.start, 'A type gives no default values');
            }
            return params;
        }

        // `import('x', { with: … })`.
        tsParseImportType(): ShorelineNode {
            const node = this.startNode();
            this.expect(tokTypes._import);
            this.expect(tokTypes.parenL);
            if (this.type !== tokTypes.string) {
                this.raise(
                    this.start,
                    'An import type names its file in quotes',
                );
            }
            const argument = this.parseExprAtom();
            const options =
                this.eat(tokTypes.comma) && this.type !== tokTypes.parenR
                    ? this.parseExprAtom()
                    : null;
            this.eat(tokTypes.comma);
            this.expect(tokTypes.parenR);
            const type: Omit<TSImportType, 'type'> = Object.assign(node, {
                argument,
                options,
            });
            if (this.eat(tokTypes.dot)) {
                type.qualifier = this.tsParseEntityName();
            }
            if (this.tsMatchLeftRelational()) {
                type.typeArguments = this.tsParseTypeArguments();
            }
            return this.finishNode<TSImportType>(type, 'TSImportType');
        }

        // A cast to the left of a loop's `of` or `in`.
        toAssignable(
            ...[node, isBinding, errors, keepCast]: Parameters<
                ParserInternals['toAssignable']
            >
        ): ShorelineNode {
            const isTarget = !isBinding && CASTS.has(node.type);
            return super.toAssignable(
                node,
                isBinding || isTarget,
                errors,
                keepCast || isTarget,
            );
        }
    }
    return TypescriptParser as unknown as typeof Parser;
}
