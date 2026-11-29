import type * as TS from 'typescript';

/**
 * The options the editor's TypeScript worker compiles every model with, as
 * TypeScript's own enum values: Monaco's API names no enum for
 * `moduleDetection`.
 *
 * The worker keeps every open model in one program. `moduleDetection: Force`
 * makes each patch and docs example a module of its own, so no model's
 * top-level names reach another's scope; the DSL lib, a declaration file,
 * stays global.
 */
export const EDITOR_COMPILER_OPTIONS = {
    allowJs: true,
    allowNonTsExtensions: true,
    // Top-level labels are track labels, which no statement jumps to.
    allowUnusedLabels: true,
    checkJs: true,
    // Only syntax the executor can strip to JavaScript in place.
    erasableSyntaxOnly: true,
    lib: ['esnext'],
    module: 99 satisfies TS.ModuleKind.ESNext,
    moduleDetection: 3 satisfies TS.ModuleDetectionKind.Force,
    moduleResolution: 2 satisfies TS.ModuleResolutionKind.Node10,
    noEmit: true,
    // An empty array or `let` grows its type from what is assigned to it,
    // as JavaScript's checking had it; the errors it adds are dropped.
    noImplicitAny: true,
    target: 7 satisfies TS.ScriptTarget.ES2020,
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
