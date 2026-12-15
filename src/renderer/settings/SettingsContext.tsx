import React, { createContext, useContext, useEffect, useState } from 'react';
import electronAPI from '../electronAPI';
import type { AppConfig, PrettierConfig } from '../../shared/ipcTypes';
import {
    DEFAULT_CURSOR_STYLE,
    type CursorStyle,
} from '../../shared/cursorStyle';
import {
    DEFAULT_PERFORMANCE_VIEW,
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
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({ children }: { children: React.ReactNode }) {
    const [cursorStyle, setCursorStyle] =
        useState<CursorStyle>(DEFAULT_CURSOR_STYLE);
    const [font, setFont] = useState('Fira Code');
    const [fontLigatures, setFontLigatures] = useState(false);
    const [fontSize, setFontSize] = useState(17);
    const [prettierConfig, setPrettierConfig] = useState<PrettierConfig>({});
    const [codeBackdropOpacity, setCodeBackdropOpacity] = useState(0.6);
    const [performanceScale, setPerformanceScale] = useState(1);
    const [performanceView, setPerformanceView] = useState(
        DEFAULT_PERFORMANCE_VIEW,
    );

    useEffect(() => {
        let unsubscribe: (() => void) | null = null;
        let cancelled = false;

        function applyConfig(config: AppConfig) {
            setCursorStyle(config.cursorStyle ?? DEFAULT_CURSOR_STYLE);
            if (config.font) {
                setFont(config.font);
            }
            if (config.fontLigatures != null) {
                setFontLigatures(config.fontLigatures);
            }
            if (config.fontSize != null) {
                setFontSize(config.fontSize);
            }
            if (config.prettier) {
                setPrettierConfig(config.prettier);
            }
            if (config.codeBackdropOpacity != null) {
                setCodeBackdropOpacity(config.codeBackdropOpacity);
            }
            if (config.performanceScale != null) {
                setPerformanceScale(config.performanceScale);
            }
            setPerformanceView(performanceViewSettings(config));
        }

        async function init() {
            const config = await electronAPI.config.read();
            if (cancelled) return;
            applyConfig(config);
            unsubscribe = electronAPI.config.onChange(applyConfig);
        }

        void init();

        return () => {
            cancelled = true;
            unsubscribe?.();
        };
    }, []);

    return (
        <SettingsContext.Provider
            value={{
                codeBackdropOpacity,
                cursorStyle,
                font,
                fontLigatures,
                fontSize,
                performanceScale,
                performanceView,
                prettierConfig,
            }}
        >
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
