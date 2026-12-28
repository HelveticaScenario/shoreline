import { useQuery } from '@tanstack/react-query';
import type { AppConfig, PrettierConfig } from '../../shared/ipcTypes';
import {
    DEFAULT_CURSOR_STYLE,
    type CursorStyle,
} from '../../shared/cursorStyle';
import {
    performanceViewSettings,
    type PerformanceViewSettings,
} from '../performance/settings';
import { configQuery } from '../queries/config';

interface Settings {
    cursorStyle: CursorStyle;
    font: string;
    fontLigatures: boolean;
    fontSize: number;
    prettierConfig: PrettierConfig;
    codeBackdropOpacity: number;
    showPlayingCode: boolean;
    performanceScale: number;
    performanceView: PerformanceViewSettings;
}

function settingsOf(config: AppConfig): Settings {
    return {
        codeBackdropOpacity: config.codeBackdropOpacity ?? 0.6,
        cursorStyle: config.cursorStyle ?? DEFAULT_CURSOR_STYLE,
        font: config.font || 'Fira Code',
        fontLigatures: config.fontLigatures ?? false,
        fontSize: config.fontSize ?? 17,
        performanceScale: config.performanceScale ?? 1,
        performanceView: performanceViewSettings(config),
        prettierConfig: config.prettier ?? {},
        showPlayingCode: config.showPlayingCode ?? true,
    };
}

const DEFAULT_SETTINGS = settingsOf({});

/** The settings that change how code and the performance view look, with
 *  defaults for what the config file leaves out. */
export function useSettings(): Settings {
    const { data } = useQuery({ ...configQuery, select: settingsOf });
    return data ?? DEFAULT_SETTINGS;
}
