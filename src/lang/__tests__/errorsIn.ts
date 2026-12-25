import { parseShoreline, validateShorelineAst } from '@shoreline/lang';

/** Each error in a patch as the text it covers, its code and its message. */
export function errorsIn(source: string): [string, string, string][] {
    const { diagnostics, program } = parseShoreline(source, { cache: false });
    return validateShorelineAst({
        diagnostics,
        program,
        source,
    }).diagnostics.map(({ code, end, message, start }) => [
        source.slice(start, end),
        code,
        message,
    ]);
}
