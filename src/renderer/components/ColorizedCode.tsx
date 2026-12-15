import React, { useEffect, useState } from 'react';
import { useCustomMonaco } from '../hooks/useCustomMonaco';
import { applyMonacoTheme } from './monaco/theme';
import { PATCH_LANGUAGE } from './monaco/patchLanguage';

/** Colorized HTML by source, so code scrolled or opened back into view keeps
 *  its colours without a flash of plain text. */
const colorized = new Map<string, string>();

/** Whether Modular Dark has been registered on Monaco yet; code can be
 *  colorized while no editor is mounted to have registered it. */
let themeApplied = false;

interface ColorizedCodeProps {
    code: string;
    /** A `<code>` inside running text rather than a `<pre>` block. */
    inline?: boolean;
}

/** Code in the editor's colours, plain until Monaco has tokenized it. */
export const ColorizedCode: React.FC<ColorizedCodeProps> = ({
    code,
    inline = false,
}) => {
    const monaco = useCustomMonaco();
    const [colored, setColored] = useState(() => {
        const html = colorized.get(code);
        return html === undefined ? undefined : { code, html };
    });
    const html = colored?.code === code ? colored.html : colorized.get(code);
    useEffect(() => {
        if (!monaco || colorized.has(code)) {
            return;
        }
        let live = true;
        const timer = setTimeout(() => {
            if (!themeApplied) {
                applyMonacoTheme(monaco);
                themeApplied = true;
            }
            monaco.editor
                .colorize(code, PATCH_LANGUAGE, { tabSize: 2 })
                .then((result) => {
                    // Plain spaces, so copied code parses as it reads. Every
                    // line ends in a `<br/>`; the last one would break an
                    // inline snippet out of its line.
                    const plain = result
                        .replace(/&nbsp;|\u00a0/g, ' ')
                        .replace(/<br\/>$/, '');
                    colorized.set(code, plain);
                    if (live) {
                        setColored({ code, html: plain });
                    }
                })
                .catch(() => {
                    // The plain code stays.
                });
        });
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [monaco, code]);
    const content = html ? (
        // Monaco escapes the source it tokenizes.
        <code dangerouslySetInnerHTML={{ __html: html }} />
    ) : (
        <code>{code}</code>
    );
    return inline ? content : <pre>{content}</pre>;
};
