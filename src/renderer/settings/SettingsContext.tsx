import React, {
    createContext,
    useContext,
    useEffect,
    useMemo,
    useState,
} from 'react';
import electronAPI from '../electronAPI';
import type { AppConfig, PrettierConfig } from '../../shared/ipcTypes';
import {
    DEFAULT_CURSOR_STYLE,
    type CursorStyle,
} from '../../shared/cursorStyle';
import {
    performanceViewSettings,
    type PerformanceViewSettings,
} from '../performance/settings';

interface SettingsContextValue {
    cursorStyle: CursorStyle;
    font: string;
    fontLigatures: boolean;
    fontSize: number;
    prettierConfig: PrettierConfig;
    codeBackdropOpacity: number;
    performanceScale: number;
    performanceView: PerformanceViewSettings;
    structuralEditing: boolean;
}

const EMPTY_PRETTIER_CONFIG: PrettierConfig = {};

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({ children }: { children: React.ReactNode }) {
    const [config, setConfig] = useState<AppConfig>({});

    useEffect(() => {
        let cancelled = false;
        let receivedChange = false;

        const unsubscribe = electronAPI.config.onChange((next) => {
            receivedChange = true;
            setConfig(next);
        });

        electronAPI.config
            .read()
            .then((initial) => {
                if (!cancelled && !receivedChange) {
                    setConfig(initial);
                }
            })
            .catch(console.error);

        return () => {
            cancelled = true;
            unsubscribe();
        };
    }, []);

    const value = useMemo<SettingsContextValue>(
        () => ({
            codeBackdropOpacity: config.codeBackdropOpacity ?? 0.6,
            cursorStyle: config.cursorStyle ?? DEFAULT_CURSOR_STYLE,
            font: config.font || 'Fira Code',
            fontLigatures: config.fontLigatures ?? false,
            fontSize: config.fontSize ?? 17,
            performanceScale: config.performanceScale ?? 1,
            performanceView: performanceViewSettings(config),
            prettierConfig: config.prettier ?? EMPTY_PRETTIER_CONFIG,
            structuralEditing: config.structuralEditing ?? false,
        }),
        [config],
    );

    return (
        <SettingsContext.Provider value={value}>
            {children}
        </SettingsContext.Provider>
    );
}

export function useSettings() {
    const ctx = useContext(SettingsContext);
    if (!ctx) {
        throw new Error('useSettings must be used within SettingsProvider');
    }
    return ctx;
}
