import { type ReactNode, useRef } from 'react';
import Markdown, { type Components, type ExtraProps } from 'react-markdown';
import {
    combineReleaseNotes,
    compareVersions,
    RELEASE_NOTE_KINDS,
    type ReleaseNotes,
} from '../../shared/releaseNotes';
import { ColorizedCode } from './ColorizedCode';
import { Badge, Button, Callout, Dialog } from './ui';
import './ReleaseNotesDialog.css';

export interface ReleaseNotesAction {
    label: string;
    onClick: () => void;
    primary?: boolean;
}

interface Props {
    title: string;
    /** One line under the title, such as the installed and offered versions. */
    summary?: ReactNode;
    /** Newest first. */
    releases: ReleaseNotes[];
    /**
     * Collect every breaking change into one box at the top. Off, they stay
     * in their own release, which suits a full history.
     */
    liftBreaking?: boolean;
    /** Marks each release as installed or not yet installed relative to this version. */
    installedVersion?: string;
    /** A link shown in the footer, opened in the system browser. */
    link?: { label: string; href: string };
    /** Footer buttons; a lone Close button when omitted. */
    actions?: ReleaseNotesAction[];
    onClose: () => void;
}

function InstallTag({
    version,
    installedVersion,
}: {
    version: string;
    installedVersion: string;
}) {
    const order = compareVersions(version, installedVersion);
    if (order > 0) {
        return <Badge tone="info">Not installed</Badge>;
    }
    if (order === 0) {
        return <Badge tone="accent">Installed</Badge>;
    }
    return null;
}

/**
 * Release bodies come from the network, so raw HTML is dropped, and links
 * open with target=_blank, which the main window's open handler sends to the
 * system browser instead of navigating the app.
 */
const MARKDOWN_COMPONENTS: Components = {
    a: ({ href, children }) => (
        <a href={href} target="_blank" rel="noreferrer noopener">
            {children}
        </a>
    ),
    pre: ({ node, children }) => {
        const code = node?.children[0];
        if (code?.type !== 'element' || code.tagName !== 'code') {
            return <pre>{children}</pre>;
        }
        return <ColorizedCode code={textOf(code).replace(/\n$/, '')} />;
    },
    // Block code renders through `pre`, so `code` here is always inline.
    code: ({ node }) =>
        node ? <ColorizedCode code={textOf(node)} inline /> : null,
};

function textOf(element: NonNullable<ExtraProps['node']>): string {
    return element.children
        .map((child) => (child.type === 'text' ? child.value : ''))
        .join('');
}

function NoteMarkdown({ text }: { text: string }) {
    return (
        <Markdown skipHtml components={MARKDOWN_COMPONENTS}>
            {text}
        </Markdown>
    );
}

export function ReleaseNotesDialog({
    title,
    summary,
    releases,
    liftBreaking = true,
    installedVersion,
    link,
    actions,
    onClose,
}: Props) {
    const combined = liftBreaking
        ? combineReleaseNotes(releases)
        : { breaking: [], releases };
    const footer = actions ?? [
        { label: 'Close', onClick: onClose, primary: true },
    ];

    const primaryRef = useRef<HTMLButtonElement>(null);

    const isEmpty =
        combined.breaking.length === 0 && combined.releases.length === 0;

    return (
        <Dialog
            open
            onClose={onClose}
            size="lg"
            title={title}
            subtitle={summary}
            initialFocus={primaryRef}
            panelClassName="release-notes-panel"
            bodyClassName="release-notes-body"
            footer={
                <>
                    {link && (
                        <a
                            className="release-notes-link"
                            href={link.href}
                            target="_blank"
                            rel="noreferrer noopener"
                        >
                            {link.label}
                        </a>
                    )}
                    {footer.map((action) => (
                        <Button
                            key={action.label}
                            variant={action.primary ? 'primary' : 'secondary'}
                            onClick={action.onClick}
                            ref={action.primary ? primaryRef : undefined}
                        >
                            {action.label}
                        </Button>
                    ))}
                </>
            }
        >
            {isEmpty && (
                <p className="release-notes-empty">
                    There are no release notes to show yet.
                </p>
            )}

            {combined.breaking.length > 0 && (
                <Callout tone="warning" className="release-notes-breaking">
                    <h3>Breaking changes</h3>
                    <p className="release-notes-breaking-intro">
                        Some of your patches may need small edits to keep
                        sounding the same.
                    </p>
                    <ul>
                        {combined.breaking.map((change, index) => (
                            <li key={`${change.version}-${index}`}>
                                <Badge tone="warning" variant="outline">
                                    {change.version}
                                </Badge>
                                <div className="release-notes-entry">
                                    <NoteMarkdown text={change.entry} />
                                </div>
                            </li>
                        ))}
                    </ul>
                </Callout>
            )}

            {combined.releases.map((release) => (
                <section
                    key={release.version}
                    className="release-notes-release"
                >
                    <h3>
                        Version {release.version}
                        {installedVersion && (
                            <InstallTag
                                version={release.version}
                                installedVersion={installedVersion}
                            />
                        )}
                        {release.date && (
                            <span className="release-notes-date">
                                {release.date}
                            </span>
                        )}
                    </h3>
                    {RELEASE_NOTE_KINDS.map((kind) => {
                        const entries = release.sections[kind];
                        if (!entries?.length) return null;
                        return (
                            <div
                                key={kind}
                                className={`release-notes-kind--${kind.toLowerCase()}`}
                            >
                                <h4>{kind}</h4>
                                <ul>
                                    {entries.map((entry, index) => (
                                        <li key={index}>
                                            <div className="release-notes-entry">
                                                <NoteMarkdown text={entry} />
                                            </div>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        );
                    })}
                </section>
            ))}
        </Dialog>
    );
}
