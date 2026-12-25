import { useId } from 'react';
import { DiffEditor } from '@monaco-editor/react';

import { fontFamilyWithFallback } from '../../shared/fonts';
import { useSettings } from '../settings/SettingsContext';
import { MONACO_THEME_ID } from './monaco/theme';
import { PATCH_LANGUAGE } from './monaco/patchLanguage';
import { Banner, Button, Dialog, IconButton } from './ui';
import './SaveConflict.css';

const baseName = (filePath: string) => filePath.split(/[/\\]/).pop() ?? '';

interface NotificationProps {
    filePath: string;
    onCompare: () => void;
    onOverwrite: () => void;
    onDismiss: () => void;
}

/** Non-modal notice for a save refused because the file changed on disk. */
export function SaveConflictNotification({
    filePath,
    onCompare,
    onOverwrite,
    onDismiss,
}: NotificationProps) {
    return (
        <Banner
            tone="error"
            placement="toast"
            role="alert"
            className="save-conflict-notification"
            actions={
                <>
                    <Button size="sm" variant="primary" onClick={onCompare}>
                        Compare
                    </Button>
                    <Button size="sm" onClick={onOverwrite}>
                        Overwrite
                    </Button>
                </>
            }
        >
            <div className="save-conflict-notification__row">
                <span className="save-conflict-notification__message">
                    Failed to save &apos;{baseName(filePath)}&apos;: The content
                    of the file is newer. Please compare your version with the
                    file contents or overwrite the content of the file with your
                    changes.
                </span>
                <IconButton
                    onClick={onDismiss}
                    title="Close"
                    aria-label="Close"
                >
                    ×
                </IconButton>
            </div>
        </Banner>
    );
}

interface DiffProps {
    filePath: string;
    diskContent: string;
    bufferContent: string;
    onAcceptLocal: () => void;
    onRevertLocal: () => void;
    onClose: () => void;
}

/** Disk content (left) against the unsaved buffer (right). */
export function SaveConflictDiff({
    filePath,
    diskContent,
    bufferContent,
    onAcceptLocal,
    onRevertLocal,
    onClose,
}: DiffProps) {
    const { font, fontLigatures, fontSize } = useSettings();
    const diffId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
    const isJson = filePath.endsWith('.json');
    const diffExt = isJson ? '.json' : '.sl.mts';
    const name = baseName(filePath);

    return (
        <Dialog
            open
            onClose={onClose}
            size="xl"
            title={`${name} (in file) ↔ ${name} (in Shoreline) - Resolve save conflict`}
            panelClassName="save-conflict-panel"
            bodyClassName="save-conflict-dialog-body"
        >
            <div className="save-conflict-choices">
                <div className="save-conflict-choice">
                    <span>File on disk</span>
                    <Button
                        size="sm"
                        onClick={onRevertLocal}
                        title="Discard your changes and revert to file contents"
                    >
                        Use file contents
                    </Button>
                </div>
                <div className="save-conflict-choice">
                    <span>Your changes</span>
                    <Button
                        size="sm"
                        variant="primary"
                        onClick={onAcceptLocal}
                        title="Use your changes and overwrite file contents"
                    >
                        Use your changes
                    </Button>
                </div>
            </div>
            <div className="save-conflict-body">
                <DiffEditor
                    original={diskContent}
                    modified={bufferContent}
                    originalModelPath={`save-conflict://disk/${diffId}${diffExt}`}
                    modifiedModelPath={`save-conflict://local/${diffId}${diffExt}`}
                    language={isJson ? 'json' : PATCH_LANGUAGE}
                    theme={MONACO_THEME_ID}
                    options={{
                        readOnly: true,
                        renderSideBySide: true,
                        minimap: { enabled: false },
                        scrollBeyondLastLine: false,
                        fontFamily: fontFamilyWithFallback(font),
                        fontSize,
                        fontLigatures,
                    }}
                    height="100%"
                />
            </div>
        </Dialog>
    );
}
