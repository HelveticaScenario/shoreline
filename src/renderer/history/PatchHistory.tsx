import { useState } from 'react';
import type { HistoryRow, TagEdit } from '../../shared/historyTypes';
import { Button, Callout } from '../components/ui';
import electronAPI from '../electronAPI';
import { openHistoryPreview, useHistoryPreview } from './historyPreviewStore';
import { HistoryRows } from './HistoryRows';
import { type HistoryViewKind, shownRows } from './historyViews';
import { useHistory } from './useHistory';

const EMPTY_VIEW_MESSAGES: Record<HistoryViewKind, string> = {
    all: 'No updates yet.',
    labelled: 'Nothing labelled yet. Label a row from its menu.',
    starred: 'Nothing starred yet. Saving stars what the patch plays.',
};

/**
 * What `kind` shows of the history of the patch at `target`, the same one for
 * as long as the component shows.
 */
export function PatchHistory({
    target,
    kind,
}: {
    target: string;
    kind: HistoryViewKind;
}) {
    const { failed, retry, view } = useHistory(target);
    const preview = useHistoryPreview();
    /** Says what the user last asked for and didn't get. */
    const [refusal, setRefusal] = useState<string | null>(null);
    const ask = (request: Promise<void>, otherwise: string) => {
        setRefusal(null);
        request.catch((error: unknown) => {
            console.error(otherwise, error);
            setRefusal(otherwise);
        });
    };
    const open = (row: HistoryRow) =>
        ask(openHistoryPreview(target, row), "Couldn't open this update.");
    const tag = (edit: TagEdit) =>
        ask(
            electronAPI.history.tag(target, edit),
            "Couldn't change the star or label.",
        );

    const notice = failed ? "Couldn't read this patch's history." : refusal;
    const shown = view ? shownRows(view, kind) : null;
    return (
        <>
            {notice !== null && (
                <Callout className="history-problem" tone="error" role="alert">
                    {notice}
                    {failed && (
                        <Button size="xs" onClick={retry}>
                            Try again
                        </Button>
                    )}
                </Callout>
            )}
            {view === null && !failed && (
                <p className="history-empty">
                    No history yet. Playing this patch starts it.
                </p>
            )}
            {shown &&
                (shown.rows.length === 0 ? (
                    <p className="history-empty">{EMPTY_VIEW_MESSAGES[kind]}</p>
                ) : (
                    <HistoryRows
                        // Another view starts from its newest row.
                        key={kind}
                        shown={shown}
                        previewing={
                            preview?.filePath === target
                                ? preview.row.id
                                : undefined
                        }
                        onTag={tag}
                        onOpen={open}
                    />
                ))}
        </>
    );
}
