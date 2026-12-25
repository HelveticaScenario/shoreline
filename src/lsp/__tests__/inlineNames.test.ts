import { refuses } from './inlineHarness';
import { startClient } from './sharedClient';

startClient();

refuses('names that mean something else at the use', [
    [
        'a name the use shadows',
        'const x = 1\nconst |y = x + 1\nfunction f(x) {\n    return y + x\n}\nconsole.log(f(1))\n',
    ],
    [
        'a name a parameter shadows',
        'const b = 1\nconst |a = b\nconst f = (b) => a + b\nconsole.log(f(2))\n',
    ],
    [
        'a name a block declares later',
        'const b = 1\nconst |a = b\n{\n    console.log(a)\n    const b = 2\n    console.log(b)\n}\n',
    ],
    [
        'a type the use shadows',
        'type T = number\nconst |a = 1 as T\nfunction f() {\n    type T = string\n    return [a, "" as T]\n}\nconsole.log(f())\n',
    ],
    [
        'a global the use shadows',
        'const |a = 1 + Math.PI\nfunction f(Math) {\n    return a + Math\n}\nconsole.log(f(1))\n',
    ],
    [
        'a value that reads itself',
        'const f = () => 1\n{\n    const |f = () => f()\n    f()\n}\n',
    ],
]);

refuses('values that belong to one function', [
    [
        'this in another function',
        'function f() {\n    const |s = this\n    return function () {\n        return s\n    }\n}\nconsole.log(f)\n',
    ],
    [
        'arguments in another function',
        'function f(..._a) {\n    const |s = arguments\n    return function () {\n        return s\n    }\n}\nconsole.log(f)\n',
    ],
    [
        'await in another function',
        'async function f(p) {\n    const |a = await p\n    return () => a\n}\nconsole.log(f)\n',
    ],
]);

refuses('uses with another value than the declaration gives', [
    [
        'a use the declaration does not reach',
        'if (1 > 2) {\n    var |a = 1\n}\nconsole.log(a)\n',
    ],
    ['a use before', 'console.log(a)\nvar |a = 1\nconsole.log(a)\n'],
    ['a variable that gets a new value', 'let |a = 1\na = 2\nconsole.log(a)\n'],
    ['a variable declared twice', 'var |a = 1\nvar a = 2\nconsole.log(a)\n'],
]);

refuses('uses that cannot all be changed', [
    [
        'a name written with an escape',
        'const |f = 220\nkick: $saw(\\u0066).lpf(f)\n',
    ],
    [
        'a name that a doc comment links to',
        '/** {@link f} */\nconst |f = 220\nkick: $saw(f)\n',
    ],
    [
        'a new error of a control',
        "const |p = { collapsed: true } as const\n$cGroup('g', p)\n",
    ],
    [
        'a new type error',
        'const |o: { n: number; m?: number } = { n: 1 }\nconsole.log(o.m)\n',
    ],
    [
        'a type read from it',
        'const |a = 1\nlet b: typeof a\nconsole.log(a, b)\n',
    ],
]);
