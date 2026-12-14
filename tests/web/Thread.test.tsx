// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApiError } from '../../web/src/api.ts';
import type { ThreadState } from '../../src/core/fold.ts';
import type { BotConfig } from '../../src/harness/harness.ts';
import { Thread } from '../../web/src/components/Thread.tsx';
import { en } from '../../web/src/i18n/en.ts';

const bot: BotConfig = { id: 'biscoito', name: 'Biscoito', instructions: '', model: 'claude/haiku', mcpServers: [], internalTools: [], sensitiveTools: [], allowedEngines: [] };

function failedThread(error: string): ThreadState {
  return {
    threadId: 'dm-biscoito',
    activeTurnId: null,
    seenIds: new Set(), lastAt: null,
    messages: [{ id: 't1', role: 'bot', botId: 'biscoito', text: '', status: 'failed', error, usage: null, tools: [], parentTurnId: null, task: null, route: null, model: null, to: null, posts: [] }],
  };
}

const noDecision = async () => {};

afterEach(cleanup);

describe('Thread', () => {
  describe('with tool calls hidden', () => {
    const withTools = (tools: ThreadState['messages'][number]['tools'], status: 'streaming' | 'done' = 'streaming'): ThreadState => ({
      threadId: 'dm-biscoito',
      activeTurnId: status === 'streaming' ? 't1' : null,
      seenIds: new Set(), lastAt: null,
      messages: [{ id: 't1', role: 'bot', botId: 'biscoito', text: 'Here it is.', status, error: null, usage: null, parentTurnId: null, task: null, route: null, model: null, to: null, posts: [], tools }],
    });
    const call = (id: string, status: 'ok' | 'error' | 'running' | 'waiting') => ({ id, name: `notes · ${id}`, status, input: '{"a":1}', inputTruncated: false });

    test('finished and running calls are not drawn; the answer still is', () => {
      const { container } = render(<Thread onDecide={noDecision} bot={bot} bots={[bot]} showTools={false} thread={withTools([call('u1', 'ok'), call('u2', 'error'), call('u3', 'running')])} />);
      expect(container.querySelectorAll('.tool').length).toBe(0);
      expect(container.querySelector('.tools')).toBeNull();
      expect(screen.getByText('Here it is.')).toBeTruthy();
    });

    test('a call that waits for approval is always drawn, with its buttons', () => {
      const { container } = render(<Thread onDecide={noDecision} bot={bot} bots={[bot]} showTools={false} thread={withTools([call('u1', 'ok'), call('u2', 'waiting')])} />);
      expect(container.querySelectorAll('.tool').length).toBe(0);
      expect(container.querySelectorAll('.approval').length).toBe(1);
      expect(screen.getByRole('button', { name: en.approval.approve })).toBeTruthy();
      expect(screen.getByText('{"a":1}')).toBeTruthy();
    });

    test('left out, the calls show as before', () => {
      const { container } = render(<Thread onDecide={noDecision} bot={bot} bots={[bot]} thread={withTools([call('u1', 'ok')], 'done')} />);
      expect(container.querySelectorAll('.tool').length).toBe(1);
    });
  });

  test('a missing claude CLI is explained in the interface language', () => {
    render(<Thread onDecide={noDecision} bot={bot} bots={[bot]} thread={failedThread('claude CLI not found')} />);
    expect(screen.getByText(new RegExp(en.errors.engine_missing.replace('.', '\\.')))).toBeTruthy();
    expect(screen.queryByText(/claude CLI not found/)).toBeNull();
  });

  test('tool calls are listed under the message with their state in words', () => {
    const thread: ThreadState = {
      threadId: 'dm-biscoito',
      activeTurnId: 't1',
      seenIds: new Set(), lastAt: null,
      messages: [
        {
          id: 't1',
          role: 'bot',
          botId: 'biscoito',
          text: '',
          status: 'streaming',
          error: null,
          usage: null,
          parentTurnId: null,
          task: null,
          route: null, model: null, to: null, posts: [],
          tools: [
            { id: 'u1', name: 'notes · list_notes', status: 'ok', input: '{}', inputTruncated: false },
            { id: 'u2', name: 'notes · read_note', status: 'error', input: '{}', inputTruncated: false },
            { id: 'u3', name: 'notes · read_note', status: 'running', input: '{}', inputTruncated: false },
          ],
        },
      ],
    };
    render(<Thread onDecide={noDecision} bot={bot} bots={[bot]} thread={thread} />);
    const items = screen.getAllByRole('listitem').filter((li) => li.className === 'tool');
    expect(items.map((li) => li.textContent)).toEqual([
      `notes · list_notes${en.tool.ok}`,
      `notes · read_note${en.tool.error}`,
      `notes · read_note${en.tool.running}`,
    ]);
  });

  test('a message without tool calls shows no tool list', () => {
    render(<Thread onDecide={noDecision} bot={bot} bots={[bot]} thread={failedThread('x')} />);
    expect(document.querySelector('.tools')).toBeNull();
  });

  test('any other engine failure is shown as it came', () => {
    render(<Thread onDecide={noDecision} bot={bot} bots={[bot]} thread={failedThread('model overloaded')} />);
    expect(screen.getByText(/model overloaded/)).toBeTruthy();
  });

  describe('messages from more than one bot', () => {
    const maestro: BotConfig = { id: 'maestro', name: 'Maestro', instructions: '', model: 'claude/haiku', mcpServers: [], internalTools: ['delegate'], sensitiveTools: [], allowedEngines: [] };
    const arquivista: BotConfig = { id: 'arquivista', name: 'Arquivista', instructions: '', model: 'claude/haiku', mcpServers: ['notes'], internalTools: [], sensitiveTools: [], allowedEngines: [] };
    const base = { status: 'done' as const, error: null, usage: null, tools: [], parentTurnId: null, task: null, route: null, model: null, to: null, posts: [] };
    const thread: ThreadState = {
      threadId: 'dm-maestro',
      activeTurnId: null,
      seenIds: new Set(), lastAt: null,
      messages: [
        { ...base, id: 'u1', role: 'user', botId: null, text: 'when is the pilot?' },
        { ...base, id: 'r1', role: 'bot', botId: 'maestro', text: 'The pilot is on the 20th.' },
        { ...base, id: 'c1', role: 'bot', botId: 'arquivista', text: 'Day 20, from segunda.md.', parentTurnId: 'r1', task: 'Find the pilot day in the notes.' },
        { ...base, id: 'c2', role: 'bot', botId: 'gone-bot', text: 'old answer', parentTurnId: 'r1', task: null },
      ],
    };

    test('each bot message is signed by the bot that wrote it, not by the bot of the conversation', () => {
      render(<Thread onDecide={noDecision} bot={maestro} bots={[maestro, arquivista]} thread={thread} />);
      const authors = [...document.querySelectorAll('.message .author')].map((el) => el.textContent);
      expect(authors).toEqual([en.you, 'Maestro', 'Arquivista', 'gone-bot']);
    });

    test('a message a schedule sent is signed by the schedule, not by the person', () => {
      const scheduled: ThreadState = { ...thread, messages: [{ ...base, id: 'u2', role: 'user', botId: null, text: 'Summarise.', schedule: { id: 's-1', name: 'Morning' } }] };
      render(<Thread onDecide={noDecision} bot={maestro} bots={[maestro]} thread={scheduled} />);
      expect(document.querySelector('.message .author')!.textContent).toBe(en.scheduleAuthor('Morning'));
      // The person's own author line is hidden; this one is shown.
      expect(document.querySelector('.message')!.getAttribute('data-scheduled')).toBe('true');
    });

    test('a delegated turn is marked as a child and shows who asked and what for', () => {
      render(<Thread onDecide={noDecision} bot={maestro} bots={[maestro, arquivista]} thread={thread} />);
      const items = [...document.querySelectorAll('li.message')];
      expect(items.map((el) => el.getAttribute('data-child'))).toEqual([null, null, 'true', 'true']);
      expect(items[2]!.querySelector('.task')!.textContent).toBe(`${en.delegatedBy('Maestro')} Find the pilot day in the notes.`);
      expect(items[3]!.querySelector('.task')).toBeNull();
      expect(items[1]!.querySelector('.task')).toBeNull();
    });

    test('a child whose parent is not in the thread still shows its task', () => {
      const orphan: ThreadState = { ...thread, messages: [{ ...thread.messages[2]!, parentTurnId: 'missing' }] };
      render(<Thread onDecide={noDecision} bot={maestro} bots={[maestro, arquivista]} thread={orphan} />);
      expect(document.querySelector('.task')!.textContent).toContain('Find the pilot day in the notes.');
    });
  });

  describe('a tool call waiting for approval', () => {
    const waitingThread = (change: Partial<ThreadState['messages'][number]['tools'][number]> = {}, status: 'streaming' | 'done' = 'streaming'): ThreadState => ({
      threadId: 'dm-biscoito',
      activeTurnId: status === 'streaming' ? 't1' : null,
      seenIds: new Set(), lastAt: null,
      messages: [
        {
          id: 't1', role: 'bot', botId: 'biscoito', text: '', status, error: null, usage: null, parentTurnId: null, task: null, route: null, model: null, to: null, posts: [],
          tools: [{ id: 'u1', name: 'notes · read_note', status: 'waiting', input: '{"name":"segunda.md"}', inputTruncated: false, ...change }],
        },
      ],
    });
    const card = () => screen.getByRole('group', { name: en.approval.title('Biscoito', 'notes · read_note') });
    const button = (name: string) => within(card()).getByRole('button', { name }) as HTMLButtonElement;

    test('a script the command would run is on the card whole, with its path and the start of its hash', () => {
      const scripts = [{ path: 'scripts/x.py', sha256: '0123456789abcdef'.repeat(4), text: 'import os\nos.remove("a")\n' }];
      render(<Thread approvalArmMs={0} onDecide={noDecision} bot={bot} bots={[bot]} thread={waitingThread({ scripts })} />);
      const shown = card().querySelector('.approval-script')!;
      expect(shown.textContent).toContain('scripts/x.py');
      expect(shown.textContent).toContain('0123456789ab');
      expect(shown.querySelector('pre')!.textContent).toBe('import os\nos.remove("a")\n');
      expect(card().textContent).toContain(en.approval.scriptsLead);
    });

    test('the card with a script is drawn even with tool calls hidden', () => {
      const scripts = [{ path: 'x.py', sha256: 'a'.repeat(64), text: 'print(1)' }];
      render(<Thread showTools={false} approvalArmMs={0} onDecide={noDecision} bot={bot} bots={[bot]} thread={waitingThread({ scripts })} />);
      expect(card().querySelector('.approval-script pre')!.textContent).toBe('print(1)');
    });

    test('what the call would destroy is on the card under its own heading, not as something that runs', () => {
      const scripts = [{ path: 'diario.md', sha256: 'b'.repeat(64), text: 'o que eu escrevi', use: 'lost' as const }];
      render(<Thread approvalArmMs={0} onDecide={noDecision} bot={bot} bots={[bot]} thread={waitingThread({ name: 'notebook · replace_note', scripts })} />);
      const shown = screen.getByRole('group', { name: en.approval.title('Biscoito', 'notebook · replace_note') });
      expect(shown.textContent).toContain(en.approval.lostLead);
      expect(shown.textContent).not.toContain(en.approval.scriptsLead);
      expect(shown.querySelector('.approval-script pre')!.textContent).toBe('o que eu escrevi');
    });

    test('an empty note that would be lost says it is empty', () => {
      const scripts = [{ path: 'vazia.md', sha256: 'c'.repeat(64), text: '', use: 'lost' as const }];
      render(<Thread approvalArmMs={0} onDecide={noDecision} bot={bot} bots={[bot]} thread={waitingThread({ scripts })} />);
      expect(card().textContent).toContain(en.approval.emptyFile);
    });

    test('a card with no script has no such part', () => {
      render(<Thread approvalArmMs={0} onDecide={noDecision} bot={bot} bots={[bot]} thread={waitingThread()} />);
      expect(card().querySelector('.approval-script')).toBeNull();
      expect(card().textContent).not.toContain(en.approval.scriptsLead);
    });

    test('shows who wants to use what, with the exact input, and two buttons', () => {
      render(<Thread approvalArmMs={0} onDecide={noDecision} bot={bot} bots={[bot]} thread={waitingThread()} />);
      expect(card().textContent).toContain(en.approval.wants('Biscoito'));
      expect(card().querySelector('pre')!.textContent).toBe('{"name":"segunda.md"}');
      expect(button(en.approval.approve).disabled).toBe(false);
      expect(button(en.approval.deny).disabled).toBe(false);
      expect(card().textContent).not.toContain(en.approval.truncated);
      // Nothing is pre-selected: approving takes a deliberate click.
      expect(document.activeElement === button(en.approval.approve)).toBe(false);
    });

    test('the input is shown as text, never as markup', () => {
      render(<Thread approvalArmMs={0} onDecide={noDecision} bot={bot} bots={[bot]} thread={waitingThread({ input: '<img src=x onerror=alert(1)>' })} />);
      expect(card().querySelector('img')).toBeNull();
      expect(card().querySelector('pre')!.textContent).toBe('<img src=x onerror=alert(1)>');
    });

    test('says so when the input shown may not be all of it', () => {
      render(<Thread approvalArmMs={0} onDecide={noDecision} bot={bot} bots={[bot]} thread={waitingThread({ inputTruncated: true })} />);
      expect(card().textContent).toContain(en.approval.truncated);
    });

    test.each([['approve', () => en.approval.approve], ['deny', () => en.approval.deny]] as const)('%s sends that decision once and locks both buttons', async (decision, label) => {
      let release = () => {};
      const onDecide = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
      render(<Thread approvalArmMs={0} onDecide={onDecide} bot={bot} bots={[bot]} thread={waitingThread()} />);
      fireEvent.click(button(label()));
      fireEvent.click(button(label()));
      expect(onDecide).toHaveBeenCalledTimes(1);
      expect(onDecide).toHaveBeenCalledWith('u1', decision);
      expect(button(en.approval.approve).disabled).toBe(true);
      expect(button(en.approval.deny).disabled).toBe(true);
      release();
      // Still locked: the card goes away with the event that follows, not with the answer.
      await waitFor(() => expect(button(en.approval.deny).disabled).toBe(true));
    });

    test('a failure is shown in the card and the buttons work again', async () => {
      const onDecide = vi.fn(async () => Promise.reject(new ApiError('network', 0)));
      render(<Thread approvalArmMs={0} onDecide={onDecide} bot={bot} bots={[bot]} thread={waitingThread()} />);
      fireEvent.click(button(en.approval.approve));
      expect(await within(card()).findByRole('alert')).toBeTruthy();
      expect(within(card()).getByRole('alert').textContent).toBe(en.errors.network);
      expect(button(en.approval.approve).disabled).toBe(false);
    });

    test('a call someone else already decided shows no error', async () => {
      const onDecide = vi.fn(async () => Promise.reject(new ApiError('approval_not_found', 404)));
      render(<Thread approvalArmMs={0} onDecide={onDecide} bot={bot} bots={[bot]} thread={waitingThread()} />);
      fireEvent.click(button(en.approval.approve));
      await waitFor(() => expect(onDecide).toHaveBeenCalled());
      expect(within(card()).queryByRole('alert')).toBeNull();
      expect(button(en.approval.approve).disabled).toBe(true);
    });

    test('there is a card only while the call waits in a turn that is running', () => {
      const { rerender } = render(<Thread approvalArmMs={0} onDecide={noDecision} bot={bot} bots={[bot]} thread={waitingThread({ status: 'running' })} />);
      expect(screen.queryByRole('group')).toBeNull();
      rerender(<Thread approvalArmMs={0} onDecide={noDecision} bot={bot} bots={[bot]} thread={waitingThread({}, 'done')} />);
      expect(screen.queryByRole('group')).toBeNull();
      expect(screen.queryByRole('button', { name: en.approval.approve })).toBeNull();
    });

    test('a denied call is a chip that says denied', () => {
      render(<Thread approvalArmMs={0} onDecide={noDecision} bot={bot} bots={[bot]} thread={waitingThread({ status: 'denied' })} />);
      const chip = document.querySelector('li.tool')!;
      expect(chip.textContent).toBe(`notes · read_note${en.tool.denied}`);
      expect(chip.getAttribute('data-status')).toBe('denied');
    });

    test('a card that just appeared ignores clicks for a moment, so a click meant for the previous card approves nothing', () => {
      vi.useFakeTimers();
      try {
        const onDecide = vi.fn(async () => {});
        render(<Thread onDecide={onDecide} bot={bot} bots={[bot]} thread={waitingThread()} />);
        expect(button(en.approval.approve).disabled).toBe(true);
        expect(button(en.approval.deny).disabled).toBe(true);
        fireEvent.click(button(en.approval.approve));
        act(() => void vi.advanceTimersByTime(599));
        expect(button(en.approval.approve).disabled).toBe(true);
        expect(onDecide).not.toHaveBeenCalled();
        act(() => void vi.advanceTimersByTime(1));
        expect(button(en.approval.approve).disabled).toBe(false);
        fireEvent.click(button(en.approval.approve));
        expect(onDecide).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    test('characters that hide or reorder text are shown as codes, in the input and in the tool name', () => {
      const tricky = waitingThread({ name: 'notes · read\u202Enote', input: '{"name":"a\u202Eb\u200Bc\u2066d\uFEFF"}' });
      render(<Thread approvalArmMs={0} onDecide={noDecision} bot={bot} bots={[bot]} thread={tricky} />);
      const shown = screen.getByRole('group');
      expect(shown.querySelector('pre')!.textContent).toBe('{"name":"a\\u202Eb\\u200Bc\\u2066d\\uFEFF"}');
      expect(shown.querySelector('.approval-title code')!.textContent).toBe('notes · read\\u202Enote');
    });

    test('the whole input is on screen: its box is never clipped or scrolled', async () => {
      const { readFile } = await import('node:fs/promises');
      // Tests run from the repository root.
      const css = await readFile('web/src/styles.css', 'utf8');
      const rule = /\.approval-input\s*\{([^}]*)\}/.exec(css)![1]!;
      expect(rule).not.toMatch(/max-height|overflow\s*:\s*(auto|hidden|scroll)/);
    });

    test('the card of a child turn names the bot that is asking', () => {
      const helper: BotConfig = { ...bot, id: 'arquivista', name: 'Arquivista' };
      const thread = waitingThread();
      thread.messages = [
        { ...thread.messages[0]!, tools: [] },
        { ...thread.messages[0]!, id: 'c1', botId: 'arquivista', parentTurnId: 't1', task: 'read it' },
      ];
      render(<Thread approvalArmMs={0} onDecide={noDecision} bot={bot} bots={[bot, helper]} thread={thread} />);
      expect(screen.getByRole('group', { name: en.approval.title('Arquivista', 'notes · read_note') })).toBeTruthy();
    });
  });
});

describe('Thread: the model the router chose', () => {
  const autoBot: BotConfig = { ...bot, model: 'auto' };
  const routed = (change: Partial<ThreadState['messages'][number]> = {}): ThreadState => ({
    threadId: 'dm-biscoito',
    activeTurnId: null,
    seenIds: new Set(), lastAt: null,
    messages: [
      {
        id: 't1', role: 'bot', botId: 'biscoito', text: 'done', status: 'done', error: null, usage: null, tools: [], parentTurnId: null, task: null,
        route: { chosen: 'claude/sonnet', taskType: 'synthesis', difficulty: 'medium', reason: 'cheapest_eligible' },
        model: 'claude/sonnet',
        to: null,
        posts: [],
        ...change,
      },
    ],
  });
  const show = (thread: ThreadState, of: BotConfig = autoBot) => render(<Thread onDecide={noDecision} bot={of} bots={[of]} thread={thread} />);

  test('under the answer: the model, the kind of task and why, in words', () => {
    show(routed());
    const line = screen.getByText(/claude\/sonnet/).closest('p')!;
    expect(line.textContent).toBe(`claude/sonnet · ${en.route.taskType.synthesis}, ${en.route.difficulty.medium} · ${en.route.reason.cheapest_eligible}`);
  });

  test.each(['cheapest_eligible', 'best_available', 'retry_after_rate_limit'] as const)('the reason %s has its own sentence', (reason) => {
    show(routed({ route: { chosen: 'claude/opus', taskType: 'code', difficulty: 'high', reason } }));
    expect(screen.getByText(new RegExp(en.route.reason[reason].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeTruthy();
  });

  test('every reason, kind and difficulty has a different text', () => {
    for (const group of [en.route.reason, en.route.taskType, en.route.difficulty]) {
      const texts = Object.values(group);
      expect(new Set(texts).size).toBe(texts.length);
    }
  });

  test('while the model is being chosen the message says so', () => {
    show(routed({ text: '', status: 'streaming', route: null, model: null, to: null, posts: [] }));
    expect(screen.getByText(en.route.choosing)).toBeTruthy();
  });

  test('once text arrives without a route, nothing claims to be choosing', () => {
    show(routed({ text: 'hello', status: 'streaming', route: null, model: null, to: null, posts: [] }));
    expect(screen.queryByText(en.route.choosing)).toBeNull();
  });

  test('a bot with a fixed model shows neither', () => {
    show(routed({ text: '', status: 'streaming', route: null, model: null, to: null, posts: [] }), bot);
    expect(screen.queryByText(en.route.choosing)).toBeNull();
    cleanup();
    show(routed({ route: null, model: null, to: null, posts: [] }), bot);
    expect(screen.queryByText(/·/)).toBeNull();
  });

  test('every model out of quota is explained, and what the engine said stays in view', () => {
    const error = 'the model hit its rate limit and no other model is available: You have hit your limit';
    show(routed({ text: '', status: 'failed', route: null, model: null, to: null, posts: [], error }));
    const tag = screen.getByText(/You have hit your limit/);
    expect(tag.textContent).toContain(en.errors.rate_limited);
    expect(tag.textContent).not.toContain('the model hit its rate limit');
  });

  test('no model to choose from is explained in the interface language', () => {
    show(routed({ text: '', status: 'failed', route: null, model: null, to: null, posts: [], error: 'no model is available for this bot' }));
    expect(screen.getByText(new RegExp(en.errors.no_model.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeTruthy();
    expect(screen.queryByText(/no model is available/)).toBeNull();
  });
});

describe('Thread: what a whole request cost', () => {
  type M = ThreadState['messages'][number];
  const boss: BotConfig = { ...bot, id: 'boss', name: 'Boss' };
  const message = (id: string, parentTurnId: string | null, model: string | null, change: Partial<M> = {}): M => ({
    id, role: 'bot', botId: parentTurnId === null ? 'boss' : 'helper', text: 'ok', status: 'done', error: null, usage: null, tools: [],
    parentTurnId, task: parentTurnId === null ? null : 'do it', route: null, model, to: null, posts: [], ...change,
  });
  const table = {
    minScore: { low: 1, medium: 2, high: 3 },
    models: [
      { model: 'fake/fast', costWeight: 1, source: 's', scores: { conversation: 1, extraction: 1, synthesis: 1, code: 1, reasoning: 1 } },
      { model: 'fake/careful', costWeight: 5, source: 's', scores: { conversation: 1, extraction: 1, synthesis: 1, code: 1, reasoning: 1 } },
    ],
  };
  const show = (messages: M[], withTable = true) =>
    render(
      <Thread
        onDecide={noDecision}
        bot={boss}
        bots={[boss]}
        table={withTable ? table : null}
        thread={{ threadId: 'dm-boss', activeTurnId: null, seenIds: new Set(), lastAt: null, messages }}
      />,
    );
  const team = [message('root', null, 'fake/careful'), message('c1', 'root', 'fake/fast'), message('c2', 'root', 'fake/fast'), message('g1', 'c2', 'fake/fast')];

  test('under the answer of the bot that was asked: turns, cost and models of the whole request', () => {
    show(team);
    const lines = document.querySelectorAll('.request-total');
    expect(lines).toHaveLength(1);
    expect(lines[0]!.textContent).toBe('4 turns · cost 8 · fake/fast ×3, fake/careful ×1');
    expect(lines[0]!.closest('li')!.textContent).toContain('Boss');
  });

  test('with no model table, the line has turns and models only', () => {
    show(team, false);
    expect(document.querySelector('.request-total')!.textContent).toBe('4 turns · fake/fast ×3, fake/careful ×1');
  });

  test('a model that is not in the table makes the cost a partial one', () => {
    show([message('root', null, 'fake/careful'), message('c1', 'root', 'other/big')]);
    expect(document.querySelector('.request-total')!.textContent).toBe(`2 turns · ${en.request.partialCost('5')} · fake/careful ×1, other/big ×1`);
  });

  test('a turn that failed is counted', () => {
    show([message('root', null, 'fake/fast'), message('c1', 'root', 'fake/fast', { status: 'failed', error: 'boom' })]);
    expect(document.querySelector('.request-total')!.textContent).toContain('2 turns');
  });

  test('an answer with no helpers, or a request still running, gets no line', () => {
    show([message('root', null, 'fake/fast')]);
    expect(document.querySelector('.request-total')).toBeNull();
    cleanup();
    show([message('root', null, 'fake/careful', { status: 'streaming' }), message('c1', 'root', 'fake/fast')]);
    expect(document.querySelector('.request-total')).toBeNull();
  });

  test('a conversation recorded before models were kept shows turns only', () => {
    show([message('root', null, null), message('c1', 'root', null)]);
    expect(document.querySelector('.request-total')!.textContent).toBe('2 turns');
  });
});

describe('Thread: a conversation with several bots', () => {
  const other: BotConfig = { ...bot, id: 'farelo', name: 'Farelo' };
  const base = { error: null, usage: null, tools: [], parentTurnId: null, task: null, route: null, model: null };
  const thread: ThreadState = {
    threadId: 'g-sala',
    activeTurnId: null,
    seenIds: new Set(), lastAt: null,
    messages: [
      { ...base, id: 'u1', role: 'user', botId: null, text: '@Farelo how far?', status: 'done', to: 'farelo', posts: [] },
      { ...base, id: 't1', role: 'bot', botId: 'farelo', text: 'Done.', status: 'done', to: null, posts: [{ id: 'p1', text: 'halfway there' }, { id: 'p2', text: 'almost' }] },
    ],
  };

  test('a message of the person says which bot it went to', () => {
    render(<Thread onDecide={noDecision} bot={bot} bots={[bot, other]} thread={thread} group />);
    expect(screen.getByText(en.sentTo('Farelo'))).toBeTruthy();
  });

  test('with one bot there is nobody else to name', () => {
    render(<Thread onDecide={noDecision} bot={bot} bots={[bot, other]} thread={thread} />);
    expect(screen.queryByText(en.sentTo('Farelo'))).toBeNull();
  });

  test('the notes a bot posted during its turn are shown inside that turn, in order, before the answer', () => {
    render(<Thread onDecide={noDecision} bot={bot} bots={[bot, other]} thread={thread} group />);
    const notes = screen.getByRole('list', { name: en.posts });
    expect(Array.from(notes.querySelectorAll('li')).map((li) => li.textContent)).toEqual(['halfway there', 'almost']);
    const message = notes.closest('li.message')!;
    expect(message.querySelector('.author')!.textContent).toBe('Farelo');
    expect(notes.compareDocumentPosition(message.querySelector('.bubble')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('an empty conversation invites by its title', () => {
    render(<Thread onDecide={noDecision} bot={null} bots={[bot]} thread={{ ...thread, messages: [] }} group title="Sala" />);
    expect(screen.getByText(en.emptyGroup('Sala'))).toBeTruthy();
  });
});
