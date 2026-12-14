import { useState } from 'react';
import type { BotConfig } from '../../../../src/harness/harness.ts';
import type { Api } from '../../api.ts';
import { useT } from '../../i18n/index.ts';
import { About } from './About.tsx';
import { Connectors, type AddMcpServer } from './Connectors.tsx';
import { Appearance } from './Appearance.tsx';
import { Data } from './Data.tsx';
import { Engines } from './Engines.tsx';
import { General, type ShellExtras } from './General.tsx';
import { Schedules } from './Schedules.tsx';
import { Spending } from './Spending.tsx';
import { Transfer } from './Transfer.tsx';
import { You } from './You.tsx';

export type { AddMcpResult, AddMcpServer, McpServerDraft } from './Connectors.tsx';

const SECTIONS = ['connectors', 'schedules', 'engines', 'you', 'spending', 'data', 'transfer', 'appearance', 'general', 'about'] as const;
export type SettingsSection = (typeof SECTIONS)[number];

/**
 * The settings: the list of sections on the left, one section beside it. A new
 * section is one more name in SECTIONS and one more branch here.
 */
export function Settings(props: {
  api: Pick<Api, 'listMcpCatalog' | 'listConnectorTools' | 'deleteMcpServer' | 'updateBot' | 'listEngines' | 'listModels' | 'modelsFile' | 'getProfile' | 'saveProfile' | 'getData' | 'removeOrphans' | 'getSpending' | 'getExport' | 'previewImport' | 'importBots' | 'getAbout' | 'listSchedules' | 'createSchedule' | 'updateSchedule' | 'deleteSchedule' | 'runSchedule' | 'listThreads'>;
  /** Null outside the desktop app: only the shell can ask the person and add. */
  addMcpServer: AddMcpServer | null;
  /** Null outside the desktop app: notices and opening at login are the shell's to do. */
  shell?: ShellExtras | null;
  bots: BotConfig[];
  /** A bot was given or lost a connector: the list of bots has to be read again. */
  onBotsChanged: () => void | Promise<void>;
  onClose: () => void;
  initialSection?: SettingsSection;
  /** Goes up each time the core says the schedules changed. */
  schedulesVersion?: number;
}) {
  const { t } = useT();
  const ts = t.settings;
  const [section, setSection] = useState<SettingsSection>(props.initialSection ?? 'connectors');

  return (
    <div className="settings">
      <header className="settings-head">
        <h1>{ts.title}</h1>
        <button type="button" className="settings-close" onClick={props.onClose}>
          {ts.close}
        </button>
      </header>
      <nav className="settings-nav" aria-label={ts.sections}>
        {SECTIONS.map((id) => (
          <button key={id} type="button" aria-current={section === id ? 'page' : undefined} onClick={() => setSection(id)}>
            {ts.sectionNames[id]}
          </button>
        ))}
      </nav>
      <div className="settings-body">
        {section === 'connectors' ? (
          <Connectors api={props.api} addMcpServer={props.addMcpServer} bots={props.bots} onBotsChanged={props.onBotsChanged} />
        ) : section === 'schedules' ? (
          <Schedules api={props.api} bots={props.bots} version={props.schedulesVersion ?? 0} />
        ) : section === 'engines' ? (
          <Engines api={props.api} bots={props.bots} />
        ) : section === 'you' ? (
          <You api={props.api} />
        ) : section === 'spending' ? (
          <Spending api={props.api} bots={props.bots} />
        ) : section === 'data' ? (
          <Data api={props.api} shell={props.shell ?? null} />
        ) : section === 'transfer' ? (
          <Transfer api={props.api} addMcpServer={props.addMcpServer} onBotsChanged={props.onBotsChanged} />
        ) : section === 'appearance' ? (
          <Appearance />
        ) : section === 'general' ? (
          <General shell={props.shell ?? null} />
        ) : (
          <About api={props.api} />
        )}
      </div>
    </div>
  );
}
