import { isBindingColon } from './colonPlugin';
import { parseTrackLabel } from './trackLabels';

/** Words that start a top-level declaration in column 0. */
const DECLARATION_START =
    /^(?:const|let|var|function|async|class|enum|namespace|type|interface)\s/;
const LABEL_START = /^([^\s:]+)\s*:/;

/**
 * Whether the line from `at` starts its own top-level statement however its
 * text goes on: a declaration, or a track label.
 */
export function startsOwnStatement(source: string, at: number): boolean {
    const line = source.slice(at, at + 200);
    if (DECLARATION_START.test(line)) {
        return true;
    }
    const label = LABEL_START.exec(line);
    return (
        label !== null &&
        !isBindingColon(source, at + label[0].length) &&
        !('error' in parseTrackLabel(label[1]))
    );
}
