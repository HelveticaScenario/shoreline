import { inlines, refuses } from './inlineHarness';
import { startClient } from './sharedClient';

startClient();

refuses('code that would run again, or at another time', [
    ['an update used twice', 'let i = 0\nconst |a = i++\nconsole.log(a, a)\n'],
    ['an update past a read', 'let i = 0\nconst |a = i++\nconsole.log(i, a)\n'],
    [
        'a module used twice',
        "const |n = $noise('white')\na: n.amp(1)\nb: n.amp(2)\n",
    ],
    ['a pattern used twice', 'const |p = $`c2 e2`\na: $saw(p)\nb: $saw(p)\n'],
    [
        'a module used in a loop',
        "const |n = $noise('white')\nfor (const v of [1, 2]) n.amp(v)\n",
    ],
    [
        'a module used in a function',
        "const |n = $noise('white')\nconst f = (v) => n.amp(v)\na: f(1)\nb: f(2)\n",
    ],
    [
        'a module used in a branch',
        "const on = true\nconst |n = $noise('white')\na: on ? n : $saw('c2')\n",
    ],
    [
        'calls that change places',
        'let i = 0\nconst next = () => i++\nconst |a = next()\nconst b = next()\nconsole.log(b, a)\n',
    ],
]);

refuses("calls whose code is the patch's", [
    [
        'a method named as a built-in one',
        'let i = 0\nconst o = { at() { return i++ } }\nconst |x = o.at()\nconsole.log(x, x)\n',
    ],
    [
        'a module named as a built-in method',
        "const o = { at: $noise }\nconst |x = o.at('white')\na: x\nb: x\n",
    ],
    [
        'a method that writes what is read',
        'let i = 0\nconst o = { values() { return i++ } }\nconst |x = i\no.values()\nconsole.log(x)\n',
    ],
    [
        'a method given to a list',
        'let v = 1\nconst ops = { bump() { v = 2 } }\nconst |a = v\n;[1].forEach(ops.bump)\nconsole.log(a)\n',
    ],
    [
        'a method given to pipe',
        "let v = 1\nconst |a = v\nconst up = { go: (s) => { v = 5; return s } }\nx: $saw('c2').pipe(up.go)\nconsole.log(a)\n",
    ],
    [
        'a function given to a list',
        'let i = 0\nconst next = () => i++\nconst |x = [1].map(next)\nconsole.log(i, x)\n',
    ],
    [
        'functions in a list',
        'let i = 0\nconst fs = [() => i++]\nconst |x = fs.map((f) => f())\nconsole.log(x[0], x[0])\n',
    ],
    [
        'a function given to a function',
        'let k = 0\nconst |v = k * 2\nconst go = () => { k = 5 }\nconst run = (f) => f()\nrun(go)\nconsole.log(v)\n',
    ],
    [
        'a getter',
        'let i = 0\nconst o = { get x() { return i++ } }\nconst |a = o.x\nconsole.log(a, a)\n',
    ],
    [
        'a proxy',
        'let i = 0\nconst o: any = new Proxy({}, { get: () => i++ })\nconst |a = o.x\nconsole.log(a, a)\n',
    ],
    [
        'a conversion',
        'let i = 0\nconst o: any = { [Symbol.toPrimitive]: () => i++ }\nconst |a = o + 1\nconsole.log(a, a)\n',
    ],
    [
        'a toString',
        'let i = 0\nconst t = { toString() { return String(i++) } }\nconst |s = `${t}`\nconsole.log(s, s)\n',
    ],
    [
        'an iterator that is read twice',
        'function* g() { yield 1; yield 2 }\nconst it = g()\nconst |a = [...it]\nconsole.log(a, a)\n',
    ],
    [
        'the values of a list, read twice',
        'const it = [1, 2].values()\nconst |a = [...it]\nconsole.log(a.length, a.length)\n',
    ],
    [
        'a pattern that runs code',
        'let v = 1\nconst |a = v\nconst [z] = { *[Symbol.iterator]() { v = 9; yield 1 } }\nconsole.log(a, z)\n',
    ],
    [
        'a date that is set',
        'const d = new Date()\nconst |s = d.toString()\nd.setFullYear(2000)\nconsole.log(s === d.toString())\n',
    ],
    [
        'a regular expression',
        "const r = /a/g\nconst |x = r.test('a')\nconsole.log(x, x)\n",
    ],
    ['code in text', "const |x = 1\neval('console.log(x)')\nconsole.log(x)\n"],
]);

refuses("calls of functions whose code is not the patch's", [
    [
        'a function that a module is given',
        "const box = { n: 1 }\nconst f = (cb: any) => {\n    const |v = box.n\n    const s = $super('c2', cb)\n    return s.amp(v)\n}\na: f((v: any) => { box.n = 2; return $saw(v) })\n",
    ],
    [
        'what pipe gives',
        "const o = { go: () => { o.n += 1 }, n: 1 }\nconst |v = o.n\n$saw('c2').pipe(() => o).go()\nconsole.log(v)\n",
    ],
    [
        'random numbers that change places',
        'const |a = Math.random()\nconst b = Math.random()\nconsole.log(b, a)\n',
    ],
]);

refuses('objects that a copy would differ from', [
    [
        'a function in a set',
        'const s = new Set()\nconst |f = () => 1\ns.add(f)\ns.delete(f)\nconsole.log(s.size)\n',
    ],
    [
        'a function that is looked for',
        'const |f = () => 1\nconsole.log([f].includes(f))\n',
    ],
    ["a function's name", 'const |f = () => 1\nconsole.log(f.name)\n'],
    ["a function's text", "const |f = () => 1\nconsole.log(f + '')\n"],
    ["a class's name", 'const |C = class {}\nconsole.log(C.name)\n'],
    ["a class's text", 'const |C = class {}\nconsole.log(String(C))\n'],
    ['a class that is compared', 'const |C = class {}\nconsole.log(C === C)\n'],
    ['the name an object shows', 'const |C = class {}\nconsole.log(new C())\n'],
    [
        'the name an object of a function shows',
        'const |f = function () {}\nconsole.log(new f())\n',
    ],
    [
        'a class that makes and checks',
        'const |C = class {}\nconsole.log(new C() instanceof C)\n',
    ],
    ['a member of a list', 'const |x = [[1]][0]\nconsole.log(x === x)\n'],
    [
        'valueOf',
        'const |o = { a: 1 }\nconst p = o.valueOf()\nconst q = o.valueOf()\nconsole.log(p === q)\n',
    ],
    [
        'a list a callback is given',
        'const |l = [1, 2]\nl.forEach((x, i, all) => { all[i] = 5 })\nconsole.log(l)\n',
    ],
    [
        'a list of entries',
        'const |v = Object.entries({ a: 1 })\nconsole.log(v === v)\n',
    ],
    ['a list that is filled', 'const |l = []\nl.push(1)\nconsole.log(l)\n'],
    [
        'an object an arrow gives',
        'const |o = { a: 1 }\nconst f = () => o\nconsole.log(f() === f())\n',
    ],
    [
        'a function that is chosen and compared',
        'const b = 1\nconst |a = b ? (p) => p : 2\nconsole.log(a === a)\n',
    ],
]);

refuses('methods whose object would change', [
    [
        'called through !',
        'const o = { x: 1, m() { return this?.x } }\nconst |m = o.m\nconsole.log(m!())\n',
    ],
    [
        'called through a cast',
        'const o = { x: 1, m() { return this?.x } }\nconst |m = o.m\nconsole.log((m as any)())\n',
    ],
    [
        'a method without its object',
        'const o = {\n    x: 1,\n    m() {\n        return this.x\n    },\n}\nconst |m = o.m\nconsole.log(m())\n',
    ],
]);

inlines('inlines what nothing changes', [
    [
        'a value a function reads, when nothing writes it',
        'const base = 2\nconst |cut = base * 100\nconst voice = (v) => $saw(v).lpf(cut)\na: voice(1)\n',
        'const base = 2\nconst voice = (v) => $saw(v).lpf(base * 100)\na: voice(1)\n',
    ],
    [
        'a sum of a loop, read later',
        'for (let i = 0; i < 3; i++) {\n    const |f = i * 100\n    const g = () => f\n    console.log(g())\n}\n',
        'for (let i = 0; i < 3; i++) {\n    const g = () => i * 100\n    console.log(g())\n}\n',
    ],
    [
        'a member of a parameter, read twice',
        'function f(p) {\n    const |a = p.x\n    return [a, a]\n}\nconsole.log(f({ x: 1 }))\n',
        'function f(p) {\n    return [p.x, p.x]\n}\nconsole.log(f({ x: 1 }))\n',
    ],
    [
        'a member before its object changes',
        'const l = [1]\nconst |a = l[0]\nconsole.log(a, a)\nl.push(2)\n',
        'const l = [1]\nconsole.log(l[0], l[0])\nl.push(2)\n',
    ],
    [
        'a parameter of each run',
        'const go = (k) => {\n    const |a = k\n    return () => a\n}\nconsole.log(go(1)(), go(2)())\n',
        'const go = (k) => {\n    return () => k\n}\nconsole.log(go(1)(), go(2)())\n',
    ],
    [
        'a function that a list calls',
        'const |v = (n) => $saw(n)\na: v(1)\nb: $mix([1, 2].map(v))\n',
        'a: ((n) => $saw(n))(1)\nb: $mix([1, 2].map((n) => $saw(n)))\n',
    ],
    [
        'past modules, in a function',
        "const f = (g) => {\n    const |s = $saw('c2').amp(g)\n    const t = $sine('c3').amp(g)\n    return $mix([s, t])\n}\na: f(2)\n",
        "const f = (g) => {\n    const t = $sine('c3').amp(g)\n    return $mix([$saw('c2').amp(g), t])\n}\na: f(2)\n",
    ],
    [
        'a call that only works something out, past another',
        'const half = (n) => n / 2\nconst |a = half(4)\nconst b = half(8)\nconsole.log(b, a)\n',
        'const half = (n) => n / 2\nconst b = half(8)\nconsole.log(b, half(4))\n',
    ],
    [
        'a length of a made list',
        'const |n = 4\nconst l = Array.from({ length: n }, (_, i) => i * n)\nconsole.log(l)\n',
        'const l = Array.from({ length: 4 }, (_, i) => i * 4)\nconsole.log(l)\n',
    ],
]);
