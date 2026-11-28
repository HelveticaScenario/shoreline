/**
 * Starts the VS Code API that monaco-languageclient runs on, in its classic
 * mode: Monarch highlighting and standalone themes, as plain Monaco has. No
 * editor may be created before `startMonaco` resolves. Patches get their
 * language features from the language server (see languageClient).
 */
import { LogLevel } from '@codingame/monaco-vscode-api';
import * as css from '@codingame/monaco-vscode-standalone-css-language-features';
// Monaco's Monarch languages, which the VS Code API's editor leaves out.
import '@codingame/monaco-vscode-standalone-languages';
import * as json from '@codingame/monaco-vscode-standalone-json-language-features';
import * as editorApi from 'monaco-editor';
import {
    getEnhancedMonacoEnvironment,
    MonacoVscodeApiWrapper,
} from 'monaco-languageclient/vscodeApiWrapper';
// Local entries, so the dependency optimizer leaves the workers to Vite.
import cssWorker from './monacoWorkers/css?worker';
import editorWorker from './monacoWorkers/editor?worker';
import jsonWorker from './monacoWorkers/json?worker';
import type { Monaco } from './hooks/useCustomMonaco';
import { registerModelFileSystem } from './modelFileSystem';

function getWorker(_: string, label: string): Worker {
    if (label === 'json') {
        return new jsonWorker();
    }
    if (label === 'css' || label === 'scss' || label === 'less') {
        return new cssWorker();
    }
    return new editorWorker();
}

export async function startMonaco(): Promise<Monaco> {
    const wrapper = new MonacoVscodeApiWrapper({
        $type: 'classic',
        logLevel: LogLevel.Warning,
        monacoWorkerFactory: () => {
            getEnhancedMonacoEnvironment().getWorker = getWorker;
        },
        viewsConfig: { $type: 'EditorService' },
    });
    await wrapper.start();
    registerModelFileSystem();
    // The language namespaces live in their own packages; plain Monaco
    // exposes them on its root.
    return { ...editorApi, css, json };
}
