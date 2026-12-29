import type {
    PatchLocation,
    PatchPositions,
    RunTableCall,
} from '@shoreline/lang';

/** What the positions of the script that runs mean. */
interface RunningPatch {
    /** The line its errors name for one of its own, or null for none. */
    readonly namedLine: (line: number) => number | null;
    readonly positions: PatchPositions;
    /** The lines of the script before the patch's own. */
    readonly wrapperLines: number;
}

let running: RunningPatch | null = null;

/** The place every capture reads while `withSourceLocation` runs its body. */
let pinnedLocation: PatchLocation | undefined;

/**
 * Set the patch that runs, or that none does. No place is pinned afterwards: a
 * vm timeout ends a script without running its `finally` blocks, so the pin of
 * a run that times out is dropped here.
 */
export function setRunningPatch(patch: RunningPatch | null): void {
    running = patch;
    pinnedLocation = undefined;
}

/** The call the running patch has at `location`. */
export function runningCallAt(
    location: PatchLocation | undefined,
): RunTableCall | undefined {
    return location && running?.positions.callAt(location);
}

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

type Line = Pick<PatchLocation, 'line'>;

/** The line an error about `location` names, or null when it names none. */
function namedLineOf(location: Line | undefined): number | null {
    return location && running
        ? running.namedLine(location.line)
        : (location?.line ?? null);
}

/** ` (line N)` for an error message about `location`, or nothing without one. */
export function lineSuffix(location: Line | undefined): string {
    const line = namedLineOf(location);
    return line === null ? '' : ` (line ${line})`;
}

/** `lineSuffix` as ` at line N`, for the middle of a message. */
export function atLine(location: Line | undefined): string {
    const line = namedLineOf(location);
    return line === null ? '' : ` at line ${line}`;
}

/**
 * The first place of the script in a stack. A frame reads
 * `evalmachine.<anonymous>:line:column`, and a SyntaxError opens with
 * `evalmachine.<anonymous>:line`, that line's text, and carets under the error.
 */
const SCRIPT_PLACE = /<anonymous>:(\d+)(?::(\d+)|\n[^\n]*\n([ \t]*)\^)/;

function patchLocationIn(stack: string): PatchLocation | undefined {
    const found = running && SCRIPT_PLACE.exec(stack);
    if (!found) {
        return undefined;
    }
    const [, scriptLine, scriptColumn, caretIndent] = found;
    return running?.positions.ofRuntime(
        Number(scriptLine) - running.wrapperLines,
        scriptColumn === undefined
            ? caretIndent.length + 1
            : Number(scriptColumn),
    );
}
