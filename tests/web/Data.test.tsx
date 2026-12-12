// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApiError, type Api, type DataInfo } from '../../web/src/api.ts';
import { Data, formatBytes } from '../../web/src/components/settings/Data.tsx';
import type { ShellExtras } from '../../web/src/components/settings/General.tsx';
import { en } from '../../web/src/i18n/en.ts';

afterEach(cleanup);

const td = en.settings.data;
const info: DataInfo = { home: '/Users/me/.trama', modelsFile: '/Users/me/.trama/models.yaml', threads: { count: 4, bytes: 3_250_000 }, orphans: { count: 2, bytes: 1_500, ids: ['dm-gone', 'g-old'] } };
const clean: DataInfo = { ...info, threads: { count: 2, bytes: 2_000 }, orphans: { count: 0, bytes: 0, ids: [] } };

function show(options: { data?: DataInfo; shell?: Partial<ShellExtras> | null; change?: Partial<Api> } = {}) {
  let current = options.data ?? info;
  const api = {
    getData: vi.fn(async () => current),
    removeOrphans: vi.fn(async () => {
      const removed = current.orphans;
      current = clean;
      return { removed: removed.ids, bytes: removed.bytes };
    }),
    ...options.change,
  };
  const shell = options.shell === null ? null : ({ reveal: vi.fn(async () => ({ ok: true })), ...options.shell } as unknown as ShellExtras);
  render(<Data api={api as unknown as Api} shell={shell} />);
  return { api, shell };
}
const rowOf = async (title: string) => (await screen.findByText(title, { selector: 'strong' })).closest('.settings-row') as HTMLElement;

describe('formatBytes', () => {
  test.each([[0, 'en', '0 KB'], [1, 'en', '1 KB'], [1_500, 'en', '2 KB'], [999_499, 'en', '999 KB'], [3_250_000, 'en', '3.3 MB'], [3_250_000, 'pt', '3,3 MB'], [2_500_000_000, 'en', '2.5 GB']])('%d bytes in %s is %s', (bytes, lang, text) => {
    expect(formatBytes(bytes, lang as 'en' | 'pt')).toBe(text);
  });
});

describe('Settings: Data', () => {
  test('says where everything is and how much there is', async () => {
    show();
    expect(await screen.findByText('/Users/me/.trama')).toBeTruthy();
    expect(within(await rowOf(td.threads)).getByText(td.threadsCount(4, '3.3 MB'))).toBeTruthy();
    expect(within(await rowOf(td.orphans)).getByText(td.orphansCount(2, '2 KB'))).toBeTruthy();
  });

  test('the three buttons ask the shell by name, never by path', async () => {
    const { shell } = show();
    fireEvent.click(within(await rowOf(td.folder)).getByRole('button', { name: td.openFolder }));
    fireEvent.click(within(await rowOf(td.models)).getByRole('button', { name: td.showFile }));
    fireEvent.click(within(await rowOf(td.log)).getByRole('button', { name: td.showFile }));
    await waitFor(() => expect(shell!.reveal).toHaveBeenCalledTimes(3));
    expect((shell!.reveal as ReturnType<typeof vi.fn>).mock.calls.map(([target]) => target)).toEqual(['home', 'models', 'log']);
  });

  test('a folder the system would not open is said', async () => {
    show({ shell: { reveal: vi.fn(async () => ({ ok: false, error: 'failed' })) as never } });
    fireEvent.click(within(await rowOf(td.folder)).getByRole('button', { name: td.openFolder }));
    expect(await screen.findByText(td.revealFailed)).toBeTruthy();
  });

  test('outside the app the paths still show, with no button to open them', async () => {
    show({ shell: null });
    expect(await screen.findByText('/Users/me/.trama')).toBeTruthy();
    expect(screen.queryByRole('button', { name: td.openFolder })).toBeNull();
    expect(screen.queryByRole('button', { name: td.showFile })).toBeNull();
  });

  test('deleting asks first, says it cannot be undone, then deletes and shows the new count', async () => {
    const { api } = show();
    const row = await rowOf(td.orphans);
    fireEvent.click(within(row).getByRole('button', { name: td.remove }));
    expect(api.removeOrphans).not.toHaveBeenCalled();
    expect(screen.getByText(td.confirmRemove(2))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.editor.confirmYes }));
    expect(await screen.findByText(td.removed(2, '2 KB'))).toBeTruthy();
    expect(api.removeOrphans).toHaveBeenCalledTimes(1);
    expect(within(await rowOf(td.orphans)).getByText(td.noOrphans)).toBeTruthy();
    expect(screen.queryByRole('button', { name: td.remove })).toBeNull();
  });

  test('saying no deletes nothing', async () => {
    const { api } = show();
    fireEvent.click(within(await rowOf(td.orphans)).getByRole('button', { name: td.remove }));
    fireEvent.click(screen.getByRole('button', { name: en.editor.confirmNo }));
    expect(screen.queryByText(td.confirmRemove(2))).toBeNull();
    expect(api.removeOrphans).not.toHaveBeenCalled();
  });

  test('with nothing to delete there is no button', async () => {
    show({ data: clean });
    expect(within(await rowOf(td.orphans)).getByText(td.noOrphans)).toBeTruthy();
    expect(screen.queryByRole('button', { name: td.remove })).toBeNull();
  });

  test('a delete that fails is said and the count stays', async () => {
    show({ change: { removeOrphans: vi.fn(async () => Promise.reject(new ApiError('internal', 500))) } });
    fireEvent.click(within(await rowOf(td.orphans)).getByRole('button', { name: td.remove }));
    fireEvent.click(screen.getByRole('button', { name: en.editor.confirmYes }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(within(await rowOf(td.orphans)).getByText(td.orphansCount(2, '2 KB'))).toBeTruthy();
  });

  test('data that cannot be read shows an error', async () => {
    show({ change: { getData: vi.fn(async () => Promise.reject(new ApiError('network', 0))) } });
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});
