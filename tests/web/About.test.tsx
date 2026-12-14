// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApiError, type Api } from '../../web/src/api.ts';
import { About } from '../../web/src/components/settings/About.tsx';
import { en } from '../../web/src/i18n/en.ts';
import { pt } from '../../web/src/i18n/pt.ts';

afterEach(cleanup);
const ta = en.settings.about;
const show = (getAbout: Api['getAbout'] = vi.fn(async () => ({ version: '0.1.0' }))) => render(<About api={{ getAbout }} />);

describe('Settings: Privacy and about', () => {
  test('says the version the core reports', async () => {
    show();
    expect(await screen.findByText(ta.version('0.1.0'))).toBeTruthy();
  });

  test('a version that cannot be read is left out; the rest still shows', async () => {
    show(vi.fn(async () => Promise.reject(new ApiError('network', 0))));
    await waitFor(() => expect(screen.getByText(ta.rows[0]!.title)).toBeTruthy());
    expect(screen.queryByText(/^Trama \d/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('every row has a title and a text', () => {
    show();
    for (const row of ta.rows) {
      expect(screen.getByText(row.title)).toBeTruthy();
      expect(screen.getByText(row.text)).toBeTruthy();
    }
  });

  test.each([['en', en], ['pt', pt]])('%s: the text covers what the app really does with data', (_lang, dict) => {
    const all = dict.settings.about.rows.map((row) => `${row.title} ${row.text}`).join(' ').toLowerCase();
    // One word per promise the rest of the app keeps: engines, connectors, the profile, notices, the export file, no API key.
    for (const word of ['engine', 'conect|connect', 'você e seus bots|you and your bots', 'aviso|notice', 'export', 'api']) expect(all).toMatch(new RegExp(word));
    expect(dict.settings.about.rows.length).toBe(en.settings.about.rows.length);
  });

  test.each([['en', en, /schedule[\s\S]*by itself[\s\S]*open/], ['pt', pt, /agend[\s\S]*sozinho[\s\S]*aberto/]])('%s: says the app starts turns by itself on a schedule, only while open', (_lang, dict, pattern) => {
    const all = dict.settings.about.rows.map((row) => `${row.title} ${row.text}`).join(' ').toLowerCase();
    expect(all).toMatch(pattern);
  });
});
