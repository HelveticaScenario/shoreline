/** TypeScript that parses but cannot run, refused at the text that breaks the rule. */
import { describe, expect, test } from 'vitest';
import { refusals } from '../../main/dsl/__tests__/runPatch';

describe('a class member is refused', () => {
    test.each([
        [
            'override m() {}',
            'override',
            "This member cannot have an 'override' modifier because its containing class does not extend another class.",
        ],
        [
            'abstract m(): void',
            'abstract',
            'Abstract methods can only appear within an abstract class.',
        ],
        [
            'private #x = 1',
            'private',
            "Private elements cannot have an accessibility modifier ('private').",
        ],
        [
            'readonly readonly x = 1',
            'readonly',
            "Duplicate modifier: 'readonly'.",
        ],
        ['public private x', 'private', 'Accessibility modifier already seen.'],
        [
            'accessor x() {}',
            'accessor x',
            '`accessor` only works on a property.',
        ],
        [
            'accessor get x() { return 1 }',
            'accessor get x',
            '`accessor` only works on a property.',
        ],
        [
            'accessor constructor() {}',
            'accessor constructor',
            '`accessor` only works on a property.',
        ],
        [
            'static declare x: number',
            'declare',
            "'declare' modifier must precede 'static' modifier.",
        ],
        [
            'readonly declare x: number',
            'declare',
            "'declare' modifier must precede 'readonly' modifier.",
        ],
        [
            'static /* c */ declare x: number',
            'declare',
            "'declare' modifier must precede 'static' modifier.",
        ],
        ['accessor x = 1', 'accessor x', 'A patch cannot use `accessor`.'],
        ['@d m() {}', '@d', 'A patch cannot use decorators.'],
        [
            'declare accessor x',
            'declare accessor x',
            '`accessor` and `declare` do not go together.',
        ],
        [
            'declare #x',
            'declare #x',
            '`declare` does not go before a private name.',
        ],
        [
            'constructor(public { x } = { x: 1 }) {}',
            'public { x } = { x: 1 }',
            'A parameter property needs one name.',
        ],
        [
            'm(private x) {}',
            'private x',
            'A parameter property only works in a constructor with a body.',
        ],
        [
            'static constructor() {}',
            'static constructor',
            'A constructor cannot be `static`.',
        ],
        [
            'constructor(): void {}',
            'constructor',
            'A constructor has no return type.',
        ],
        ['set a() {}', '(', 'A setter needs a parameter'],
        [
            'private static {}',
            'private static {}',
            'A static block has no modifiers.',
        ],
        [
            '#b; m(a) { return a?.#b }',
            '#b',
            'An optional chain cannot contain private identifiers.',
        ],
    ])('%j', (member, text, message) => {
        expect(refusals(`class A { ${member} }`)).toEqual([[text, message]]);
    });
});

describe('a form is refused', () => {
    test.each([
        [
            'abstract class A { abstract m() {} }',
            'abstract',
            "Method 'm' cannot have an implementation because it is marked abstract.",
        ],
        [
            'abstract class A { abstract private m(): void }',
            'private',
            "'private' modifier must precede 'abstract' modifier.",
        ],
        [
            'abstract class A { abstract /* c */ private x: number }',
            'private',
            "'private' modifier must precede 'abstract' modifier.",
        ],
        [
            'class B {} class A extends B { override constructor() {} }',
            'override constructor',
            'A constructor cannot be `override`.',
        ],
        [
            'class A { async m() { class B { declare x() {} } } }',
            'declare',
            "Class methods cannot have the 'declare' modifier.",
        ],
        [
            'module Foo { const a = 1 }',
            'module',
            'Write `namespace` in place of `module`.',
        ],
        [
            'declare /* c */ module Foo { }',
            'module',
            'Write `namespace` in place of `module`.',
        ],
        [
            'declare class A { m() {} }',
            'm',
            'A method of a declared class cannot have a body.',
        ],
        [
            'module "foo" {}',
            'module',
            'A module with a name in quotes needs `declare`.',
        ],
        ['abstract interface I {}', 'I', 'An interface cannot be `abstract`.'],
        [
            'namespace N { const a = 1; export { a } }',
            'export { a }',
            'A namespace can only export names it declares.',
        ],
        [
            'function f(a? = 1) {}',
            'a? = 1',
            'A parameter with a default is optional without its `?`.',
        ],
        [
            'function f(...a?) {}',
            '...a?',
            'A rest parameter cannot be optional.',
        ],
        [
            'function f(a, this) {}',
            'this',
            '`this` has to be the first parameter.',
        ],
        [
            'for (const x: number of []) {}',
            'number',
            'The variable of a `for` loop cannot have a type.',
        ],
        [
            'const c = () => new.target',
            'new.target',
            "'new.target' can only be used in functions and class static block",
        ],
        ['let x\nx as any = 1', '=', "';' expected."],
        [
            '010',
            '010',
            "Octal literals are not allowed. Use the syntax '0o10'.",
        ],
        [
            '<any>1 ** 2',
            '<any>1',
            expect.stringContaining('Consider enclosing'),
        ],
    ])('%j', (source, text, message) => {
        expect(refusals(source)).toEqual([[text, message]]);
    });
});
