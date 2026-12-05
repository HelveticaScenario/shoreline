import type {
    PatchLocation,
    PatchPositions,
    RunTableCall,
} from '@shoreline/lang';

/** The lines of the script before the patch's own. */
let wrapperLines = 0;
/** Reads the running script's positions as the patch's. */
let positions: PatchPositions | null = null;

/** Set what the positions of the script that runs mean, or that none does. */
export function setRunningPatch(
    patch: { positions: PatchPositions; wrapperLines: number } | null,
): void {
    positions = patch?.positions ?? null;
    wrapperLines = patch?.wrapperLines ?? 0;
}

/** The call the running patch has at `location`. */
export function runningCallAt(
    location: PatchLocation | undefined,
): RunTableCall | undefined {
    return location && positions?.callAt(location);
}

let pinnedLocation: PatchLocation | undefined;

/**
 * Run `body` with every capture inside it reading `location`: a call made on
 * the script's behalf belongs to the place the script wrote, not to the place
 * that happened to trigger it.
 */
export function withSourceLocation<T>(
    location: PatchLocation | undefined,
    body: () => T,
): T {
    if (!location) {
        return body();
    }
    const outer = pinnedLocation;
    pinnedLocation = location;
    try {
        return body();
    } finally {
        pinnedLocation = outer;
    }
}

/**
 * The place in the patch that called in, from the current stack trace: its
 * innermost frame in the vm script compiled by `executePatchScript`, whose
 * default filename is `evalmachine.<anonymous>`.
 *
 * Returns `undefined` if the place cannot be determined.
 */
export function captureSourceLocation(): PatchLocation | undefined {
    if (pinnedLocation) {
        return pinnedLocation;
    }
    const stackHolder: { stack?: string } = {};
    Error.captureStackTrace(stackHolder, captureSourceLocation);
    return stackHolder.stack === undefined
        ? undefined
        : patchLocationIn(stackHolder.stack);
}

/**
 * Where in the patch an error thrown while compiling or running the patch
 * script points: at the call the patch wrote, or for a SyntaxError at the text
 * V8 refuses.
 */
export function errorSourceLocation(error: unknown): PatchLocation | undefined {
    const stack =
        typeof error === 'object' && error !== null
            ? (error as { stack?: unknown }).stack
            : undefined;
    return typeof stack === 'string' ? patchLocationIn(stack) : undefined;
}

/** ` (line N)` for an error message about `location`, or nothing without one. */
export function lineSuffix(location: { line: number } | undefined): string {
    return location ? ` (line ${location.line})` : '';
}

/**
 * The first place of the script in a stack. A frame reads
 * `evalmachine.<anonymous>:line:column`, and a SyntaxError opens with
 * `evalmachine.<anonymous>:line`, that line's text, and carets under the error.
 */
const SCRIPT_PLACE = /<anonymous>:(\d+)(?::(\d+)|\n[^\n]*\n([ \t]*)\^)/;

function patchLocationIn(stack: string): PatchLocation | undefined {
    if (!positions) {
        return undefined;
    }
    const found = SCRIPT_PLACE.exec(stack);
    if (!found) {
        return undefined;
    }
    const [, scriptLine, scriptColumn, caretIndent] = found;
    return positions.ofRuntime(
        Number(scriptLine) - wrapperLines,
        scriptColumn === undefined
            ? caretIndent.length + 1
            : Number(scriptColumn),
    );
}
