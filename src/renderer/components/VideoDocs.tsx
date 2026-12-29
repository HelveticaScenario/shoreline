import React from 'react';
import {
    VIDEO_CHAIN,
    VIDEO_CHAIN_EXAMPLES,
    VIDEO_CHAIN_INTRO,
    VIDEO_DOCS,
    VIDEO_GROUPS,
    VIDEO_INTRO,
} from '../../shared/dsl/videoDocs';
import type { VideoDocParam } from '../../shared/dsl/videoDocs';
import { useQuoteExample } from '../hooks/useQuoteExample';
import { CodeExample } from './CodeExample';

/** Docs text with its `code` spans rendered. */
const withCodeSpans = (text: string) =>
    text
        .split(/(`[^`]+`)/)
        .map((part, i) =>
            part.startsWith('`') ? (
                <code key={i}>{part.slice(1, -1)}</code>
            ) : (
                part
            ),
        );

const Prose: React.FC<{ text: string }> = ({ text }) => (
    <>
        {text.split('\n\n').map((paragraph) => (
            <p key={paragraph}>{withCodeSpans(paragraph)}</p>
        ))}
    </>
);

const ParamList: React.FC<{ params: VideoDocParam[] }> = ({ params }) => (
    <ul>
        {params.map((param) => (
            <li key={param.name}>
                <strong>{param.name}</strong> &mdash;{' '}
                {withCodeSpans(param.description)}
            </li>
        ))}
    </ul>
);

/** One box per patch, so that each copies as a patch that runs. */
const Examples: React.FC<{ codes: readonly string[] }> = ({ codes }) => {
    const quote = useQuoteExample();
    return (
        <>
            {codes.map((code) => (
                <CodeExample key={code} code={quote(code)} />
            ))}
        </>
    );
};

/** The Docs panel's Video page, rendered from {@link VIDEO_DOCS}. */
export const VideoDocs: React.FC = () => {
    return (
        <div>
            <h2>Video</h2>
            <div className="types-intro" id="video-$v">
                <Prose text={VIDEO_INTRO.description} />
                <Examples codes={VIDEO_INTRO.examples} />
            </div>
            <h3>Chaining</h3>
            <div className="module-card">
                <Prose text={VIDEO_CHAIN_INTRO} />
                <Examples codes={VIDEO_CHAIN_EXAMPLES} />
                <h5>Methods</h5>
                <ul>
                    {VIDEO_CHAIN.map((method) => (
                        <li key={method.name} id={`video-.${method.name}`}>
                            <strong>.{method.name}</strong> &mdash;{' '}
                            {method.description}
                            {method.params && method.params.length > 0 && (
                                <ParamList params={method.params} />
                            )}
                        </li>
                    ))}
                </ul>
            </div>
            {VIDEO_GROUPS.map((group) => (
                <div key={group}>
                    <h3>{group}</h3>
                    {VIDEO_DOCS.filter((doc) => doc.group === group).map(
                        (doc) => (
                            <div
                                key={doc.name}
                                id={`video-$v.${doc.name}`}
                                className="module-card"
                            >
                                <h4>
                                    <code>$v.{doc.name}</code>
                                </h4>
                                <pre>{doc.declarations.join('\n')}</pre>
                                <Prose text={doc.description} />
                                {doc.params.length > 0 && (
                                    <>
                                        <h5>Parameters</h5>
                                        <ParamList params={doc.params} />
                                    </>
                                )}
                                {doc.examples.length > 0 && (
                                    <>
                                        <h5>Example</h5>
                                        <Examples codes={doc.examples} />
                                    </>
                                )}
                            </div>
                        ),
                    )}
                </div>
            ))}
        </div>
    );
};
