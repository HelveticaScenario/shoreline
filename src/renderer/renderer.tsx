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
import { Component, StrictMode } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import App from './App';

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
                color: '#ff6b6b',
                fontFamily: 'monospace',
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

class ErrorBoundary extends Component<
    { children: ReactNode },
    { error: Error | null }
> {
    state = { error: null as Error | null };

    static getDerivedStateFromError(error: Error) {
        return { error };
    }

    componentDidCatch(error: Error, info: ErrorInfo) {
        console.error(
            '[ErrorBoundary] Render error:',
            error,
            info.componentStack,
        );
    }

    render() {
        const { error } = this.state;
        if (error) {
            return (
                <CrashReport
                    title="Renderer crashed"
                    error={error}
                    retry={{
                        label: 'Retry',
                        onClick: () => this.setState({ error: null }),
                    }}
                />
            );
        }
        return this.props.children;
    }
}
import { ThemeProvider } from './themes/ThemeContext';

import { startMonaco } from './monacoSetup';
import { installHoverDelegateAnchor } from './components/monaco/hoverDelegateAnchor';
import { disableReplacedJavascriptProviders } from './components/monaco/bundledProviders';

// Suppress Monaco Editor's harmless "Canceled" errors that occur during
// Normal operations like dismissing the "Go to Symbol" dialog with Escape.
// These must be registered early before React/webpack error overlays catch them.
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
); // Use capture phase to intercept before other handlers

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
    const failure = error instanceof Error ? error : new Error(String(error));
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

// Before any model exists: see disableReplacedJavascriptProviders.
disableReplacedJavascriptProviders(monaco);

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

createRoot(root).render(
    <StrictMode>
        <ErrorBoundary>
            <ThemeProvider>
                <App />
            </ThemeProvider>
        </ErrorBoundary>
    </StrictMode>,
);
