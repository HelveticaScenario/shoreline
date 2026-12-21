import { useEffect } from 'react';
import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { PATCH_LANGUAGE } from '../monaco/patchLanguage';
import { computeSlotFoldingRanges } from '../monaco/slotFoldingController';

function parseSlTree(source: string) {
    return buildPatchDocumentTree(
        parseShoreline(source, { cache: false, recover: true }),
    );
}

/**
 * Registers a synchronous folding range provider for Shoreline patches, so
 * every multiline top-level track or const folds immediately, without racing
 * the language server's folding ranges.
 */
export function useSlotFolding(monaco: Monaco | null): void {
    useEffect(() => {
        if (!monaco) {
            return;
        }
        const disposable = monaco.languages.registerFoldingRangeProvider(
            PATCH_LANGUAGE,
            {
                provideFoldingRanges(model) {
                    if (model.isDisposed()) {
                        return [];
                    }
                    const tree = parseSlTree(model.getValue());
                    return computeSlotFoldingRanges(tree);
                },
            },
        );
        return () => disposable.dispose();
    }, [monaco]);
}
