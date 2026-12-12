// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApiError } from '../../web/src/api.ts';
import { Sidebar } from '../../web/src/components/Sidebar.tsx';
import { en } from '../../web/src/i18n/en.ts';

afterEach(cleanup);

type Result = { created: { name: string }[]; existing: string[]; notCreated: string[]; stale?: string[] };
function show(onAddTeam: () => Promise<Result>, loaded = true) {
  render(
    <Sidebar
      bots={[]}
      selectedId={null}
      activeBotIds={new Set()}
      status="connected"
      loaded={loaded}
      onSelect={() => {}}
      onNew={() => {}}
      onAddTeam={onAddTeam as never}
    />,
  );
  return screen.queryByRole('button', { name: new RegExp(en.addTeam) });
}

/** The connection state in the footer is a status too, so the note is found by its own class. */
const teamNote = () => waitFor(() => {
  const note = document.querySelector('.team-note');
  if (!note) throw new Error('no note yet');
  return note;
});

describe('Sidebar: the example team button', () => {
  test('asks for the team once and says what was created and what was already there', async () => {
    let finish: (result: Result) => void = () => {};
    const add = vi.fn(() => new Promise<Result>((resolve) => (finish = resolve)));
    const button = show(add)!;
    fireEvent.click(button);
    fireEvent.click(button);
    expect(add).toHaveBeenCalledTimes(1);
    expect((button as HTMLButtonElement).disabled).toBe(true);
    finish({ created: [{ name: 'Pauteiro' }, { name: 'Redator' }], existing: ['Coletor'], notCreated: [] });
    const note = await teamNote();
    expect(note.getAttribute('role')).toBe('status');
    expect(note.textContent).toBe(`${en.team.created('Pauteiro, Redator')} ${en.team.existing('Coletor')}`);
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });

  test('bots left out by the limit are named', async () => {
    fireEvent.click(show(async () => ({ created: [], existing: [], notCreated: ['Pauteiro'] }))!);
    expect((await teamNote()).textContent).toBe(en.team.notCreated('Pauteiro'));
  });

  test('a bot of the team that points at a bot that is gone is named', async () => {
    fireEvent.click(show(async () => ({ created: [{ name: 'Coletor' }], existing: ['Pauteiro'], notCreated: [], stale: ['Pauteiro'] }))!);
    expect((await teamNote()).textContent).toBe(`${en.team.created('Coletor')} ${en.team.existing('Pauteiro')} ${en.team.stale('Pauteiro')}`);
  });

  test('a failure is said in the interface language, and the button works again', async () => {
    const button = show(async () => Promise.reject(new ApiError('network', 0)))!;
    fireEvent.click(button);
    expect((await screen.findByRole('alert')).textContent).toBe(en.errors.network);
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  });

  test('there is no button before the bot list arrives', () => {
    expect(show(async () => ({ created: [], existing: [], notCreated: [] }), false)).toBeNull();
  });
});

describe('Sidebar: conversations with several bots', () => {
  const bot = { id: 'a', name: 'Bot A', instructions: '', model: 'fake/fast', mcpServers: [], internalTools: [], sensitiveTools: [], allowedEngines: [] };
  const groups = [
    { id: 'g-sala', title: 'Sala', botIds: ['a'], defaultBotId: 'a' },
    { id: 'g-cozinha', title: 'Cozinha', botIds: ['a'], defaultBotId: 'a' },
  ];
  function showGroups(change: { bots?: (typeof bot)[]; selectedThreadId?: string | null; active?: string[] } = {}) {
    const onSelectThread = vi.fn();
    const onNewThread = vi.fn();
    render(
      <Sidebar
        bots={change.bots ?? [bot]}
        selectedId={null}
        activeBotIds={new Set()}
        status="connected"
        loaded
        onSelect={() => {}}
        onNew={() => {}}
        onAddTeam={(async () => ({ created: [], existing: [], notCreated: [] })) as never}
        groups={groups}
        selectedThreadId={change.selectedThreadId ?? null}
        activeThreadIds={new Set(change.active ?? [])}
        onSelectThread={onSelectThread}
        onNewThread={onNewThread}
      />,
    );
    return { onSelectThread, onNewThread, nav: screen.getByRole('navigation', { name: en.threads }) };
  }

  test('lists them under their own heading and selects one by click', () => {
    const { onSelectThread, nav } = showGroups({ selectedThreadId: 'g-cozinha', active: ['g-sala'] });
    const buttons = Array.from(nav.querySelectorAll('button.bot'));
    expect(buttons.map((b) => b.querySelector('.bot-name')!.textContent)).toEqual(['Sala', 'Cozinha']);
    expect(buttons.map((b) => b.getAttribute('aria-current'))).toEqual([null, 'true']);
    expect(buttons[0]!.querySelector('[role="status"]')).not.toBeNull();
    expect(buttons[1]!.querySelector('[role="status"]')).toBeNull();
    fireEvent.click(buttons[0]!);
    expect(onSelectThread).toHaveBeenCalledWith('g-sala');
  });

  test('a new conversation can be started when there is a bot to put in it', () => {
    const { onNewThread } = showGroups();
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.newThread) }));
    expect(onNewThread).toHaveBeenCalled();
    cleanup();
    showGroups({ bots: [] });
    expect(screen.queryByRole('button', { name: new RegExp(en.newThread) })).toBeNull();
  });
});

describe('Sidebar: settings', () => {
  const base = { bots: [], selectedId: null, activeBotIds: new Set<string>(), status: 'connected' as const, loaded: true, onSelect: () => {}, onNew: () => {}, onAddTeam: async () => ({ created: [], existing: [], notCreated: [] }) };

  test('the settings button opens the settings', () => {
    const onSettings = vi.fn();
    render(<Sidebar {...base} onSettings={onSettings} />);
    fireEvent.click(screen.getByRole('button', { name: en.settings.open }));
    expect(onSettings).toHaveBeenCalledTimes(1);
  });

  test('it is marked while the settings are open, and is not there when nothing listens', () => {
    const view = render(<Sidebar {...base} onSettings={() => {}} settingsOpen />);
    expect(screen.getByRole('button', { name: en.settings.open }).getAttribute('aria-current')).toBe('true');
    view.unmount();
    render(<Sidebar {...base} />);
    expect(screen.queryByRole('button', { name: en.settings.open })).toBeNull();
  });
});
