/** Returns whole numbers from 0 up to `below`. */
export type Random = (below: number) => number;

/** The same numbers for the same seed (mulberry32). */
export function seededRandom(seed: number): Random {
    let state = seed;
    return (below) => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * below) | 0;
    };
}

/** Writes one patch that is valid, though it may mean nothing. */
class PatchWriter {
    private names = 0;
    private readonly lines: string[] = [];

    constructor(private readonly random: Random) {}

    write(): string {
        const groups = this.random(2) ? ['sc'] : [];
        for (const group of groups) {
            this.lines.push(`${group}: $group((mix) => mix.comp())`);
        }
        const count = 1 + this.random(7);
        for (let i = 0; i < count; i++) {
            this.lines.push(this.statement(groups));
        }
        return this.lines.join(this.pick(['\n', '\n\n', ' \n', '\n// note\n']));
    }

    private pick<T>(options: readonly T[]): T {
        return options[this.random(options.length)];
    }

    private name(prefix: string): string {
        return `${prefix}${this.names++}`;
    }

    private statement(groups: readonly string[]): string {
        return this.pick([
            () => this.track(groups),
            () => this.track(groups),
            () => this.track(groups),
            () => `const ${this.name('c')} = ${this.value(2)}${this.semi()}`,
            () =>
                `const ${this.name('c')} = { ${this.blockBody()} }${this.semi()}`,
            () =>
                `const ${this.name('f')} = (n: number) => ${this.body(2)}${this.semi()}`,
            () => `$setTempo(${this.value(1)})${this.semi()}`,
            () => `interface ${this.name('I')} { a: number; b?: string }`,
            () => `type ${this.name('T')} = (n: number) => string`,
            () => `$setMainGain(${this.value(1)}) // ${this.value(0)}`,
        ])();
    }

    private blockBody(): string {
        return this.pick([
            () =>
                `let ${this.name('l')}: Signal | number = ${this.value(2)}; ${this.call(1)}`,
            () =>
                `function ${this.name('g')}<T>(x: T): T { ${this.call(1)}; return x } ${this.call(1)}`,
            () =>
                `if (${this.value(1)}) ${this.call(1)};\nelse { ${this.call(1)} }\n${this.call(1)}`,
            () =>
                `for (const v of [${this.value(1)}]) ${this.call(1)}; ${this.call(1)}`,
            () => `enum ${this.name('E')} { A = ${this.value(1)}, B = 2 } 1`,
            () =>
                `namespace ${this.name('N')} { export const q = ${this.value(1)} } 1`,
            () => this.call(2),
        ])();
    }

    private semi(): string {
        return this.pick(['', ';', ' ;']);
    }

    private track(groups: readonly string[]): string {
        const prefix = this.pick(['', '', '_', 'S_', 'S__']);
        const suffix = this.pick([
            '',
            '',
            '$2',
            '$3m',
            ...groups.map((group) => `$${group}`),
        ]);
        const gap = this.pick([' ', '', '\n    ', ' /* a */ ']);
        const mix = this.pick([
            () => '',
            () => `.track({ gain: ${this.value(1)} })`,
            () => `.track()\n    .scope()`,
        ])();
        return `${prefix}${this.name('t')}${suffix}:${gap}${this.call(3)}${mix}${this.semi()}`;
    }

    /** An arrow function's body. */
    private body(depth: number): string {
        return this.pick([
            () => this.value(depth),
            () => `({ a: ${this.value(depth)} })`,
            () => `(${this.value(depth)})`,
            () => `{ return ${this.value(depth)} }`,
        ])();
    }

    private call(depth: number): string {
        const callee = this.pick(['$sine', '$saw', '$tr909.kick', '$mi.rings']);
        return `${callee}(${this.value(depth)})${this.chain(depth)}`;
    }

    private chain(depth: number): string {
        let chain = '';
        for (let links = this.random(3); links > 0; links--) {
            chain += this.pick([
                () => `.amp(${this.value(depth - 1)})`,
                () => `\n    .lpf(${this.value(depth - 1)}, 2)`,
                () => `?.amp(${this.value(depth - 1)})`,
                () => `[${this.value(depth - 1)}]`,
            ])();
        }
        return chain;
    }

    private value(depth: number): string {
        const leaf = [
            () => `${this.random(100)}`,
            () => `'c${this.random(8)}'`,
            () => '$`c e <g b>`',
            () => "$'0 0 [0 0]'",
            () => '$"a b"',
            () => '`c${1 + 1} e`',
            () => 'x',
            () => '/[:=]+/',
        ];
        if (depth <= 0) {
            return this.pick(leaf)();
        }
        return this.pick([
            ...leaf,
            () => this.call(depth - 1),
            () => this.binding(depth - 1),
            () => this.binding(depth - 1),
            () => this.binding(depth - 1),
            () => `(${this.value(depth - 1)})`,
            () => `(${this.value(depth - 1)}, ${this.value(depth - 1)})`,
            () => `[${this.value(depth - 1)}, ...${this.value(depth - 1)}]`,
            () => `({ a: ${this.value(depth - 1)}, x, ...${this.value(0)} })`,
            () => `(x ? ${this.value(depth - 1)} : ${this.value(depth - 1)})`,
            () => `(x ?? ${this.value(depth - 1)})`,
            () => `(x ||= ${this.value(depth - 1)})`,
            () => `(${this.value(depth - 1)} as Signal)`,
            () => `((n: number, m = 2) => ${this.body(depth - 1)})`,
            () => `(function (n?: string) { return ${this.value(depth - 1)} })`,
            () => `x!.a(${this.value(depth - 1)})`,
            () => `(\`a\${${this.value(depth - 1)}}b\`)`,
        ])();
    }

    private binding(depth: number): string {
        const name = this.name('b');
        const type = this.pick(['', '', ': number', ': Array<number>']);
        const gap = this.pick([' ', '', '\n']);
        return `(${name}${type}${gap}:=${gap}${this.value(depth)})`;
    }
}

export function randomPatch(random: Random): string {
    return new PatchWriter(random).write();
}
