// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApiError, type Api, type ProfileData } from '../../web/src/api.ts';
import { You } from '../../web/src/components/settings/You.tsx';
import { en } from '../../web/src/i18n/en.ts';

afterEach(cleanup);

const ty = en.settings.you;
const start: ProfileData = { name: 'Ana', about: 'I code.', rules: '', approvalMinutes: 5, toolMinutes: 1, scheduledRunsPerDay: 48 };

function show(change: Partial<Api> = {}) {
  let stored = { ...start };
  const api = {
    getProfile: vi.fn(async () => ({ ...stored })),
    saveProfile: vi.fn(async (patch: Partial<ProfileData>) => (stored = { ...stored, ...patch })),
    ...change,
  };
  render(<You api={api as unknown as Api} />);
  return api;
}
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const save = () => screen.getByRole('button', { name: ty.save }) as HTMLButtonElement;
const loaded = () => waitFor(() => expect(field(ty.name).value).toBe('Ana'));

describe('Settings: You and your bots', () => {
  test('shows what is stored; Save is off until something changes', async () => {
    show();
    await loaded();
    expect(field(ty.about).value).toBe('I code.');
    expect(field(ty.approvalMinutes).value).toBe('5');
    expect(field(ty.toolMinutes).value).toBe('1');
    expect(save().disabled).toBe(true);
  });

  test('Save sends only what changed, as typed, and says it was saved', async () => {
    const api = show();
    await loaded();
    type(ty.rules, '  Answer in Portuguese.\n');
    type(ty.approvalMinutes, '10');
    fireEvent.click(save());
    expect(await screen.findByText(ty.saved)).toBeTruthy();
    expect(api.saveProfile).toHaveBeenCalledWith({ rules: '  Answer in Portuguese.\n', approvalMinutes: 10 });
    expect(save().disabled).toBe(true);
  });

  test('changing a text warns that bots start a fresh engine session; changing only a limit does not', async () => {
    show();
    await loaded();
    type(ty.toolMinutes, '3');
    expect(screen.queryByText(ty.newSessionWarning)).toBeNull();
    type(ty.about, 'I code in Go.');
    expect(screen.getByText(ty.newSessionWarning)).toBeTruthy();
  });

  test('a limit that is not a whole number in range is refused here, before the core is asked', async () => {
    const api = show();
    await loaded();
    type(ty.approvalMinutes, '0');
    fireEvent.click(save());
    expect(await screen.findByText(ty.fieldErrors.approvalMinutes)).toBeTruthy();
    expect(field(ty.approvalMinutes).getAttribute('aria-invalid')).toBe('true');
    type(ty.approvalMinutes, '5');
    type(ty.toolMinutes, '2.5');
    fireEvent.click(save());
    expect(await screen.findByText(ty.fieldErrors.toolMinutes)).toBeTruthy();
    expect(api.saveProfile).not.toHaveBeenCalled();
  });

  test('the daily cap of scheduled runs is shown, saved as a number, and refused over 200', async () => {
    const api = show();
    await loaded();
    expect(field(ty.scheduledRunsPerDay).value).toBe('48');
    type(ty.scheduledRunsPerDay, '201');
    fireEvent.click(save());
    expect(await screen.findByText(ty.fieldErrors.scheduledRunsPerDay)).toBeTruthy();
    expect(api.saveProfile).not.toHaveBeenCalled();
    type(ty.scheduledRunsPerDay, '12');
    fireEvent.click(save());
    expect(await screen.findByText(ty.saved)).toBeTruthy();
    expect(api.saveProfile).toHaveBeenCalledWith({ scheduledRunsPerDay: 12 });
  });

  test('a field the core refuses is marked, and what was typed stays', async () => {
    show({ saveProfile: vi.fn(async () => Promise.reject(new ApiError('invalid_profile', 400, 'name'))) });
    await loaded();
    type(ty.name, 'Someone');
    fireEvent.click(save());
    expect(await screen.findByText(ty.fieldErrors.name)).toBeTruthy();
    expect(field(ty.name).value).toBe('Someone');
    expect(save().disabled).toBe(false);
  });

  test('another failure is said', async () => {
    show({ saveProfile: vi.fn(async () => Promise.reject(new ApiError('network', 0))) });
    await loaded();
    type(ty.name, 'Someone');
    fireEvent.click(save());
    expect(await screen.findByText(en.errors.network)).toBeTruthy();
  });

  test('a profile that cannot be read shows an error and no form', async () => {
    show({ getProfile: vi.fn(async () => Promise.reject(new ApiError('network', 0))) });
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByLabelText(ty.name)).toBeNull();
  });

  test('the counters say how much room is left in the long texts', async () => {
    show();
    await loaded();
    expect(screen.getByText(ty.chars(7, 2000))).toBeTruthy();
    expect(screen.getByText(ty.chars(0, 4000))).toBeTruthy();
  });
});
