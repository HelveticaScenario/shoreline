import schemas from '@modular/core/schemas.json';
import type { ModuleSchema } from '@modular/core';
import {
    buildRunTable,
    parseShoreline,
    type RunTable,
    type RunTableCall,
} from '@shoreline/lang';

export function runTable(source: string): RunTable {
    return buildRunTable(
        parseShoreline(source, { cache: false, recover: true }),
        schemas as unknown as ModuleSchema[],
    );
}

/** The arguments of `call` as `name=text …`. */
function argText(source: string, { args }: RunTableCall): string {
    return Object.entries(args)
        .map(([name, { end, start }]) => `${name}=${source.slice(start, end)}`)
        .join(' ');
}

/** Each call with arguments, as `anchor kind name=text …`. */
export function entries(source: string): string[] {
    return runTable(source)
        .calls.filter(({ args }) => Object.keys(args).length > 0)
        .map((call) => `${call.anchor} ${call.kind} ${argText(source, call)}`);
}

/** The interpolations of the first template, as `text@start+length`. */
export function resolutions(source: string): string[] {
    return (runTable(source).interpolations[0]?.parts ?? []).map(
        ({
            constLiteralSpan: { end, start },
            evaluatedLength,
            evaluatedStart,
        }) =>
            `${source.slice(start, end)}@${evaluatedStart}+${evaluatedLength}`,
    );
}
