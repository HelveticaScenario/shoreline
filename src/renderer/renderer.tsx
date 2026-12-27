/**
 * This file will automatically be loaded by vite and run in the "renderer" context.
 * To learn more about the differences between the "main" and the "renderer" context in
 * Electron, visit:
 *
 * https://electronjs.org/docs/tutorial/process-model
 *
 * By default, Node.js integration in this file is disabled. When enabling Node.js integration
 * in a renderer process, please be aware of potential security implications. You can read
 * more about security risks here:
 *
 * https://electronjs.org/docs/tutorial/security
 *
 * To enable Node.js integration in this file, open up `main.ts` and enable the `nodeIntegration`
 * flag:
 *
 * ```
 *  // Create the browser window.
 *  mainWindow = new BrowserWindow({
 *    width: 800,
 *    height: 600,
 *    webPreferences: {
 *      nodeIntegration: true
 *    }
 *  });
 * ```
 */

import { createRoot } from 'react-dom/client';
import './index.css';
import { StrictMode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { ErrorBoundary, type FallbackProps } from 'react-error-boundary';
import App from './App';
import { applyMonacoTheme } from './components/monaco/theme';
import { tokens } from './design';
import { queryClient } from './queries/client';
import { watchConfig } from './queries/config';
import { startMonaco } from './monacoSetup';
import { installHoverDelegateAnchor } from './components/monaco/hoverDelegateAnchor';

const asError = (error: unknown) =>
    error instanceof Error ? error : new Error(String(error));

/** What the renderer shows when it cannot go on: the error and a way out. */
function CrashReport({
    title,
    error,
    retry,
}: {
    title: string;
    error: Error;
    retry: { label: string; onClick: () => void };
}) {
    return (
        <div
            style={{
                color: tokens.color.status.error,
                fontFamily: tokens.font.mono,
                padding: 24,
                whiteSpace: 'pre-wrap',
            }}
        >
            <strong>{title}</strong>
            {'\n\n'}
            {error.message}
            {'\n\n'}
            {error.stack}
            {'\n\n'}
            <button onClick={retry.onClick}>{retry.label}</button>
        </div>
    );
}

function RenderCrash({ error, resetErrorBoundary }: FallbackProps) {
    return (
        <CrashReport
            title="Renderer crashed"
            error={asError(error)}
            retry={{ label: 'Retry', onClick: resetErrorBoundary }}
        />
    );
}

// The editor rejects with a harmless "Canceled" during normal operations, such
// as dismissing Go to Symbol with Escape. These capture-phase listeners swallow
// it before any other error handler sees it.
window.addEventListener(
    'error',
    (event) => {
        if (event.error?.message === 'Canceled') {
            event.preventDefault();
            event.stopImmediatePropagation();
            return false;
        }
    },
    true,
);

window.addEventListener(
    'unhandledrejection',
    (event) => {
        if (event.reason?.message === 'Canceled') {
            event.preventDefault();
            event.stopImmediatePropagation();
            return false;
        }
    },
    true,
);

const root = document.getElementById('root');
if (!root) {
    throw new Error('Failed to find the root element');
}

// No editor can exist before the editor's services start, so a failure here
// leaves the app nothing to show but the error.
const monaco = await startMonaco().catch((error: unknown) => {
    const failure = asError(error);
    createRoot(root).render(
        <CrashReport
            title="The editor could not start"
            error={failure}
            retry={{ label: 'Reload', onClick: () => location.reload() }}
        />,
    );
    throw failure;
});
// The editor's loader takes the instance it finds here.
(window as any).monaco = monaco;

// Pin monaco's process-global hover-delegate factory to an immortal anchor
// editor so transient editors (the save-conflict DiffEditor) can't dangle it on
// dispose, which otherwise throws "InstantiationService has been disposed" on
// the next suggest/hover. monaco-editor#4612.
installHoverDelegateAnchor(monaco);
applyMonacoTheme(monaco);

// Set up main process log forwarding to renderer console
// This allows viewing main process logs in the renderer's DevTools
window.electronAPI.onMainLog((entry) => {
    const prefix = '[main]';
    const args = entry.args.map((arg) => {
        // Reconstruct Error objects
        if (arg && typeof arg === 'object' && '__error' in arg) {
            const errorLike = arg as unknown as {
                name: string;
                message: string;
                stack?: string;
            };
            const err = new Error(errorLike.message);
            err.name = errorLike.name;
            if (errorLike.stack) {
                err.stack = errorLike.stack;
            }
            return err;
        }
        return arg;
    });

    switch (entry.level) {
        case 'log':
            console.log(prefix, ...args);
            break;
        case 'info':
            console.info(prefix, ...args);
            break;
        case 'warn':
            console.warn(prefix, ...args);
            break;
        case 'error':
            console.error(prefix, ...args);
            break;
        case 'debug':
            console.debug(prefix, ...args);
            break;
    }
});

watchConfig();

createRoot(root).render(
    <StrictMode>
        <ErrorBoundary
            FallbackComponent={RenderCrash}
            onError={(error, info) =>
                console.error(
                    '[ErrorBoundary] Render error:',
                    error,
                    info.componentStack,
                )
            }
        >
            <QueryClientProvider client={queryClient}>
                <App />
            </QueryClientProvider>
        </ErrorBoundary>
    </StrictMode>,
);
