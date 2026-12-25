import { refuses } from './inlineHarness';
import { startClient } from './sharedClient';

startClient();

refuses('names and members written later', [
    [
        'a variable written after',
        'let n = 1\nconst |a = n\nn = 5\nconsole.log(a)\n',
    ],
    [
        'a variable a function writes',
        'let n = 1\nconst |a = n\nfunction up() {\n    n++\n}\nup()\nconsole.log(a)\n',
    ],
    [
        'a variable a loop writes',
        'let n = 1\nconst |a = n\nfor (const b of [1, 2]) {\n    console.log(a, b)\n    n++\n}\n',
    ],
    [
        'a member written after',
        'const o = { x: 1 }\nconst |a = o.x\no.x = 2\nconsole.log(a)\n',
    ],
    [
        'a list that grows',
        'const l = [1]\nconst |a = l.length\nl.push(2)\nconsole.log(a)\n',
    ],
    [
        'a member read later',
        'const o = { x: 1 }\nconst |a = o.x\nconst f = () => a\no.x = 2\nconsole.log(f())\n',
    ],
]);

refuses('a var that each turn of a loop changes', [
    [
        'a var made again by a loop',
        'const fs = []\nfor (let i = 0; i < 2; i++) {\n    var |a = !i\n    fs.push(() => a)\n}\nconsole.log(fs)\n',
    ],
    [
        'a var of a loop',
        'const fs = []\nfor (var v of [1, 2]) {\n    const |a = v\n    fs.push(() => a)\n}\nconsole.log(fs)\n',
    ],
]);

refuses('values that each run of a function changes', [
    [
        'read by a function it gives',
        "let n = 0\nconst voice = () => {\n    n += 1\n    const |level = n\n    return () => level\n}\nconst a = voice()\nconst b = voice()\nx: $saw('c2').amp(a())\ny: $saw('c2').amp(b())\n",
    ],
    [
        'in a name it gives',
        "let id = 0\nconst mk = () => {\n    id += 1\n    const |name = 'v' + id\n    return { name: () => name }\n}\nconst a = mk()\nconst b = mk()\nconsole.log(a.name(), b.name())\n",
    ],
    [
        'when the function calls itself',
        'let n = 0\nfunction f(k) {\n    n++\n    const |a = n\n    if (k > 0) f(k - 1)\n    console.log(a)\n}\nf(2)\n',
    ],
    [
        'of a member, when the function calls itself',
        'const o = { x: 0 }\nfunction f(k) {\n    o.x = o.x + 1\n    const |a = o.x\n    if (k > 0) f(k - 1)\n    console.log(a)\n}\nf(2)\n',
    ],
    [
        'across an await',
        'let n = 0\nasync function f() {\n    n++\n    const |a = n\n    await null\n    console.log(a)\n}\nf()\nf()\n',
    ],
    [
        'across a yield',
        'let n = 0\nfunction* g() {\n    n++\n    const |a = n\n    yield 1\n    console.log(a)\n}\nconst p = g()\nconst q = g()\np.next()\nq.next()\np.next()\n',
    ],
    [
        'by a member, read by a function it gives',
        'const go = (l: number[]) => { const |a = l[0]; return () => a }\nconst l = [1]\nconst p = go(l)\nl[0] = 4\nconsole.log(p())\n',
    ],
    [
        'by a field of a class',
        'let n = 0\nclass K {\n    a = n++\n}\nconst |x = n\nnew K()\nconsole.log(x)\n',
    ],
]);

refuses('reads of an object that then changes', [
    [
        'with in',
        "const opts: any = {}\nconst |on = 'wide' in opts\nopts.wide = 1\na: $saw('c2').amp(on ? 1 : 2)\n",
    ],
    [
        'as text',
        'const l = [1, 2]\nconst |s = String(l)\nl.push(3)\nconsole.log(s)\n',
    ],
    [
        'in a template',
        'const l = [1, 2]\nconst |s = `${l}`\nl.push(3)\nconsole.log(s)\n',
    ],
    [
        'before a sum',
        "const l = [1, 2]\nconst |s = l + 'a'\nl.push(3)\nconsole.log(s)\n",
    ],
    [
        'in a sum',
        "const l = [1, 2]\nconst |s = 'a' + l\nl.push(3)\nconsole.log(s)\n",
    ],
    [
        'as a number',
        'const l: any = [5]\nconst |s = Math.max(l as any, 2)\nl[0] = 9\nconsole.log(s)\n',
    ],
    ['by a module', 'const l = [1]\nconst |s = $saw(l)\nl.push(2)\nx: s\n'],
    [
        'by a method',
        'const xs = [1, 2]\nconst |v = xs.map(Number)\nxs.push(3)\nconsole.log(v)\n',
    ],
    [
        'of a map',
        "const m = new Map([['a', 1]])\nconst |v = m.get('a')\nm.set('a', 2)\nconsole.log(v)\n",
    ],
    [
        'of a list of the DSL',
        'const xs = $cartesian([1, 2], [3])\nconst |v = xs.length\nxs.push([1, 2])\nconsole.log(v)\n',
    ],
    [
        'of its names',
        'const o: any = { a: 1 }\nconst |k = Object.keys(o)\no.b = 2\nconsole.log(k.length)\n',
    ],
    [
        'of the size of a set',
        'const s = new Set([1])\nconst |v = s.size\ns.add(2)\nconsole.log(v)\n',
    ],
    [
        'with a method of its prototype',
        'const l = [3, 1]\nconst |first = l[0]\nArray.prototype.sort.call(l)\nconsole.log(first)\n',
    ],
    [
        'with defineProperties',
        'const o = { x: 1 }\nconst |v = o.x\nObject.defineProperties(o, { x: { value: 2 } })\nconsole.log(v)\n',
    ],
    [
        'with a bound method',
        'const l = [1]\nconst p = l.unshift.bind(l)\nconst |v = l[0]\np(3)\nconsole.log(v)\n',
    ],
    [
        'in a pattern',
        'const o: any = {}\nconst |v = o.x ?? 1\n;({ x: o.x } = { x: 5 })\nconsole.log(v)\n',
    ],
    [
        'in the head of a loop',
        'const l = [1]\nconst |v = l[0]\nfor (l[0] of [5]) ;\nconsole.log(v)\n',
    ],
]);

refuses('uses that code after them runs before', [
    [
        'a default in a pattern',
        'let v = 1\nconst |a = v\nconst { x = a } = (v = 2, {} as any)\nconsole.log(x)\n',
    ],
    [
        'a case after the default',
        'let n = 1\nconst |a = n\nswitch (3) {\n    default:\n        console.log(a)\n        break\n    case ((n = 2), 4):\n}\n',
    ],
]);
