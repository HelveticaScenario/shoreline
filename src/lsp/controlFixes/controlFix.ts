import type { SourceEdit, SourceSpan } from '@shoreline/lang';

/** One edit a control quick fix can make. */
export interface ControlFix extends SourceEdit {
    title: string;
    /** Where the control starts in `text`. */
    controlOffset: number;
    /** Where the control ends in `text`. */
    caretOffset: number;
    /** The choice to make by default at the replaced literal. */
    preferred?: boolean;
    /** Whether `text` has many values on one line, for formatting to lay out. */
    unlaid?: boolean;
}

/** The fix that puts the control `text` in place of `node`. */
export function replacement(
    { end, start }: SourceSpan,
    text: string,
    title: string,
    preferred?: boolean,
): ControlFix {
    return {
        caretOffset: text.length,
        controlOffset: 0,
        end,
        preferred,
        start,
        text,
        title,
    };
}
