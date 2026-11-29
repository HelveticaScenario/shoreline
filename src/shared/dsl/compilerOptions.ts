import type * as TS from 'typescript';

/**
 * The compiler options patches are checked with, as a tsconfig writes them:
 * the language server's project takes them as they are, and main's
 * TypeScript 5.9 language service converts them.
 */
export const PATCH_COMPILER_OPTIONS = {
    allowJs: true,
    // Top-level labels are track labels, which no statement jumps to.
    allowUnusedLabels: true,
    checkJs: true,
    // Only syntax the executor can strip to JavaScript in place.
    erasableSyntaxOnly: true,
    lib: ['esnext'],
    module: 'esnext',
    // Each patch and docs example has a scope of its own; the DSL lib, a
    // declaration file, stays global.
    moduleDetection: 'force',
    moduleResolution: 'bundler',
    noEmit: true,
    // An empty array or `let` grows its type from what is assigned to it,
    // as JavaScript's checking had it; the errors it adds are dropped.
    noImplicitAny: true,
    skipLibCheck: true,
    strict: false,
    target: 'es2020',
    types: [],
};

/**
 * The errors `noImplicitAny` adds, which a patch never sees: a name left
 * untyped is `any`, as a patch's JavaScript reads it.
 */
const IMPLICIT_ANY_CODES = new Set([
    7005, 7006, 7008, 7009, 7010, 7011, 7012, 7013, 7014, 7015, 7016, 7017,
    7018, 7019, 7020, 7022, 7023, 7024, 7025, 7026, 7031, 7032, 7033, 7034,
    7051, 7052, 7053, 7055, 7057,
]);

export function isImplicitAnyError(code: number | string | undefined): boolean {
    return IMPLICIT_ANY_CODES.has(Number(code));
}

/** {@link PATCH_COMPILER_OPTIONS} as the TypeScript API takes them. */
export function patchCompilerOptions(ts: typeof TS): TS.CompilerOptions {
    return ts.convertCompilerOptionsFromJson(PATCH_COMPILER_OPTIONS, '/')
        .options;
}
