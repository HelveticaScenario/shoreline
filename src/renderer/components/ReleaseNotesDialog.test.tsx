// @vitest-environment jsdom

import { expect, test, vi } from 'vitest';
import { mount } from '../__tests__/mount';
import { ReleaseNotesDialog } from './ReleaseNotesDialog';

vi.mock('./ColorizedCode', () => ({ ColorizedCode: () => null }));

test('focuses the main action, then returns focus to the editor', async () => {
    const show = (open: boolean) =>
        mount(
            <>
                <textarea />
                {open && (
                    <ReleaseNotesDialog
                        title="Release Notes"
                        releases={[]}
                        onClose={() => {}}
                    />
                )}
            </>,
        );
    const editor = show(false).querySelector('textarea')!;
    editor.focus();
    show(true);
    await vi.waitFor(() =>
        expect(document.activeElement?.textContent).toBe('Close'),
    );
    show(false);
    await vi.waitFor(() => expect(document.activeElement).toBe(editor));
});
