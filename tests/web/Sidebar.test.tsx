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
