import { useEffect, useState } from 'react';
import { AudioSettingsTab } from './AudioSettings';
import { EditorSettingsTab } from './EditorSettingsTab';
import { FormatterSettingsTab } from './FormatterSettingsTab';
import { bindSettingsVisible } from '../keybindings/contextKeyBootstrap';
import type { AppConfig } from '../../shared/ipcTypes';
import { Tabs } from './ui';
import './Settings.css';

type SettingsTabId = 'editor' | 'audio' | 'formatter';

const TABS: { id: SettingsTabId; label: string }[] = [
    { id: 'editor', label: 'Editor' },
    { id: 'audio', label: 'Audio' },
    { id: 'formatter', label: 'Formatter' },
];

interface SettingsPanelProps {
    hidden: boolean;
    config: AppConfig;
    onConfigChange: (partial: Partial<AppConfig>) => void;
}

/** The app's settings in the sidebar. Editor and formatter changes save as they are made. */
export function SettingsPanel({
    hidden,
    config,
    onConfigChange,
}: SettingsPanelProps) {
    const [activeTab, setActiveTab] = useState<SettingsTabId>('editor');

    useEffect(() => bindSettingsVisible(!hidden), [hidden]);

    return (
        <div className="settings-sidebar" hidden={hidden}>
            <Tabs
                tabs={TABS}
                value={activeTab}
                onChange={setActiveTab}
                className="settings-tabs"
            />

            <div className="settings-body">
                {activeTab === 'editor' && (
                    <EditorSettingsTab
                        config={config}
                        onConfigChange={onConfigChange}
                    />
                )}
                {activeTab === 'audio' && (
                    <AudioSettingsTab isActive={!hidden} />
                )}
                {activeTab === 'formatter' && (
                    <FormatterSettingsTab
                        config={config}
                        onConfigChange={onConfigChange}
                    />
                )}
            </div>
        </div>
    );
}
