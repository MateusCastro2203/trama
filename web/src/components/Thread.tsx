import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ThreadState, ToolCall } from '../../../src/core/fold.ts';
import type { BotConfig } from '../../../src/harness/harness.ts';
import type { ModelTable } from '../../../src/router/models.ts';
import { avatarOf } from '../../../src/registry/avatars.ts';
import { requestCost } from '../../../src/team/measure.ts';
import { ApiError, type Decision } from '../api.ts';
import { errorText, useT } from '../i18n/index.ts';
import type { Dict } from '../i18n/pt.ts';
import { Avatar } from './Avatar.tsx';
import { BlackHole } from './BlackHole.tsx';

/** Engine failures the window knows how to say in the person's language; the rest is shown as it came. */
function failureText(t: Dict, error: string): string {
  if (error === 'claude CLI not found') return t.errors.engine_missing;
  if (error === 'no model is available for this bot') return t.errors.no_model;
  const afterLimit = 'the model hit its rate limit and no other model is available';
  // What the engine itself said stays in view: it tells a real limit from an error mistaken for one.
  if (error.startsWith(afterLimit)) return `${t.errors.rate_limited}${error.slice(afterLimit.length)}`;
  return error;
}

/** How close to the bottom still counts as "following the conversation". */
const FOLLOW_THRESHOLD_PX = 80;

/** How long a card that just appeared ignores clicks. */
const APPROVAL_ARM_MS = 600;

/**
 * Characters that hide or reorder text (zero-width, direction overrides) are
 * shown as their code: what a person approves must read the way it will run.
 */
function visible(text: string): string {
  return text.replace(
    /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`,
  );
}

/**
 * A tool call that waits for a person. Shows exactly what the bot asked to do;
 * nothing runs until one of the two buttons is clicked.
 */
function ApprovalCard(props: {
  botName: string;
  tool: ToolCall;
  armMs: number;
  onDecide: (toolId: string, decision: Decision) => Promise<void>;
}) {
  const { t } = useT();
  const { tool } = props;
  /** Stays true after the answer: the card leaves with the event that follows. */
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A new card takes the place of the one just answered. Without this pause a
  // second click meant for the old card would approve the new one unread.
  const [armed, setArmed] = useState(props.armMs <= 0);
  useEffect(() => {
    if (armed) return;
    const timer = setTimeout(() => setArmed(true), props.armMs);
    return () => clearTimeout(timer);
  }, [armed, props.armMs]);

  function decide(decision: Decision) {
    if (sent || !armed) return;
    setSent(true);
    setError(null);
    props.onDecide(tool.id, decision).catch((failure: unknown) => {
      const code = failure instanceof ApiError ? failure.code : 'generic';
      // Already answered (another window, or the time ran out): the next event removes the card.
      if (code === 'approval_not_found') return;
      setError(code);
      setSent(false);
    });
  }

  return (
    <li className="approval" role="group" aria-label={t.approval.title(props.botName, tool.name)}>
      <p className="approval-kicker">{t.approval.asks}</p>
      <p className="approval-title">
        {t.approval.wants(props.botName)} <code>{visible(tool.name)}</code>
      </p>
      <pre className="approval-input">{visible(tool.input)}</pre>
      {tool.inputTruncated && <p className="approval-warning">{t.approval.truncated}</p>}
      {tool.scripts !== undefined && tool.scripts.length > 0 && (
        <div className="approval-scripts">
          <p className="approval-scripts-lead">{tool.scripts.every((script) => script.use === 'lost') ? t.approval.lostLead : t.approval.scriptsLead}</p>
          {tool.scripts.map((script) => (
            <div key={script.path} className="approval-script">
              <p className="approval-script-name">
                <code>{visible(script.path)}</code> <span title={script.sha256}>sha256 {script.sha256.slice(0, 12)}</span>
              </p>
              {script.text === '' ? <p className="approval-scripts-lead">{t.approval.emptyFile}</p> : <pre className="approval-input">{visible(script.text)}</pre>}
            </div>
          ))}
        </div>
      )}
      {error !== null && (
        <p className="approval-error" role="alert">
          {errorText(t, error)}
        </p>
      )}
      <div className="approval-actions">
        <button type="button" className="secondary" disabled={sent || !armed} onClick={() => decide('deny')}>
          {t.approval.deny}
        </button>
        <button type="button" disabled={sent || !armed} onClick={() => decide('approve')}>
          {t.approval.approve}
        </button>
      </div>
    </li>
  );
}

export function Thread(props: {
  /** The bot this conversation is with; null in a conversation with several bots that has none left. */
  bot: BotConfig | null;
  /** A conversation with several bots: each message of the person says who it went to. */
  group?: boolean;
  /** The title of such a conversation. */
  title?: string;
  /** Every bot, to sign the messages of bots that were asked to help. */
  bots: BotConfig[];
  thread: ThreadState;
  /** Sends a person's answer for a tool call that is waiting. */
  onDecide: (toolId: string, decision: Decision) => Promise<void>;
  /** The router's model table, to say what a request cost. Without it the total has no cost. */
  table?: ModelTable | null;
  /** False hides finished and running tool calls. A call that waits for approval is always drawn. */
  showTools?: boolean;
  /** Only tests change this. */
  approvalArmMs?: number;
}) {
  const { t } = useT();
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const { messages } = props.thread;
  const showTools = props.showTools ?? true;
  /** A call the person must answer now. */
  const waits = (message: (typeof messages)[number], tool: ToolCall) => tool.status === 'waiting' && message.status === 'streaming';
  const last = messages.at(-1);
  // A bot that was deleted is still named in old messages, by its id.
  const nameOf = (botId: string | null) => props.bots.find((bot) => bot.id === botId)?.name ?? botId ?? props.bot?.name ?? '';
  /** Who delegated this message's turn, when it is a child turn whose parent is still in the thread. */
  const askerOf = (parentTurnId: string | null) => {
    const parent = parentTurnId === null ? undefined : messages.find((m) => m.id === parentTurnId);
    return parent ? nameOf(parent.botId) : null;
  };

  /** A bot in auto whose turn has started and has no model yet. */
  const choosing = (message: (typeof messages)[number]) =>
    message.role === 'bot' &&
    message.status === 'streaming' &&
    message.route === null &&
    message.text === '' &&
    message.tools.length === 0 &&
    props.bots.find((bot) => bot.id === message.botId)?.model === 'auto';

  /**
   * The total of a request that had helpers and has ended: turns, cost and models
   * of the turn that was asked and of every turn under it.
   */
  const totalOf = (message: (typeof messages)[number]): string | null => {
    if (message.role !== 'bot' || message.parentTurnId !== null || message.status === 'streaming') return null;
    if (!messages.some((m) => m.parentTurnId === message.id)) return null;
    const table = props.table ?? null;
    const turns = messages
      .filter((m) => m.role === 'bot')
      .map((m) => ({ id: m.id, parentTurnId: m.parentTurnId, model: m.model, usage: m.usage, classifier: null }));
    const cost = requestCost(turns, message.id, table ?? { minScore: { low: 0, medium: 0, high: 0 }, models: [] });
    const weighed = (model: string) => table?.models.some((entry) => entry.model === model) ?? false;
    const complete = cost.byModel.every((row) => weighed(row.model)) && cost.byModel.reduce((sum, row) => sum + row.turns, 0) === cost.turns;
    const weight = String(Math.round(cost.weightSum * 10) / 10);
    return [
      t.request.turns(cost.turns),
      table === null || !cost.byModel.some((row) => weighed(row.model)) ? null : complete ? t.request.cost(weight) : t.request.partialCost(weight),
      cost.byModel.length === 0 ? null : cost.byModel.map((row) => `${row.model} ×${row.turns}`).join(', '),
    ]
      .filter((part) => part !== null)
      .join(' · ');
  };

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  // Follow new text, unless the person scrolled up to read something older.
  useEffect(() => {
    const el = scroller.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, last?.text, last?.status, last?.tools.length, last?.tools.at(-1)?.status, last?.posts.length]);

  return (
    <div
      className="thread"
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        following.current = el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_THRESHOLD_PX;
      }}
    >
      {messages.length === 0 ? (
        <div className="thread-empty">
          <BlackHole />
          <p className="notice">{props.group ? t.emptyGroup(props.title ?? '') : t.emptyThread(props.bot?.name ?? '')}</p>
        </div>
      ) : (
        <ol>
          {messages.map((message) => (
            <li
              key={message.id}
              className="message"
              data-role={message.role}
              data-status={message.status}
              data-child={message.parentTurnId !== null ? 'true' : undefined}
              data-scheduled={message.schedule ? 'true' : undefined}
            >
              <span className="who">
                {message.role === 'bot' && message.botId !== null && (
                  // A bot that was deleted keeps the face its id gives it.
                  <Avatar kind={avatarOf(props.bots.find((bot) => bot.id === message.botId) ?? { id: message.botId })} size="sm" />
                )}
                <span className="author">{message.role === 'user' ? (message.schedule ? t.scheduleAuthor(message.schedule.name) : t.you) : nameOf(message.botId)}</span>
              </span>
              {props.group && message.role === 'user' && message.to !== null && <span className="sent-to">{t.sentTo(nameOf(message.to))}</span>}
              {message.task !== null && (
                <p className="task">
                  {(() => {
                    const asker = askerOf(message.parentTurnId);
                    return asker === null ? t.delegated : t.delegatedBy(asker);
                  })()}{' '}
                  {message.task}
                </p>
              )}
              {message.posts.length > 0 && (
                <ul className="posts" aria-label={t.posts}>
                  {message.posts.map((post) => (
                    <li key={post.id} className="post">
                      {post.text}
                    </li>
                  ))}
                </ul>
              )}
              <div className="bubble">
                {message.text}
                {message.status === 'streaming' &&
                  (message.text === '' ? (
                    <span className="orbit" role="img" aria-label={t.working} />
                  ) : (
                    <span className="cursor" aria-label={t.working} />
                  ))}
              </div>
              {message.route !== null && (
                <p className="route">
                  {`${message.route.chosen} · ${t.route.taskType[message.route.taskType]}, ${t.route.difficulty[message.route.difficulty]} · ${t.route.reason[message.route.reason]}`}
                </p>
              )}
              {choosing(message) && <p className="route">{t.route.choosing}</p>}
              {totalOf(message) !== null && <p className="route request-total">{totalOf(message)}</p>}
              {message.tools.some((tool) => showTools || waits(message, tool)) && (
                <ul className="tools" aria-label={t.toolCalls}>
                  {message.tools.map((tool) =>
                    waits(message, tool) ? (
                      <ApprovalCard
                        key={tool.id}
                        botName={nameOf(message.botId)}
                        tool={tool}
                        armMs={props.approvalArmMs ?? APPROVAL_ARM_MS}
                        onDecide={props.onDecide}
                      />
                    ) : !showTools ? null : (
                      <li key={tool.id} className="tool" data-status={tool.status}>
                        <code>{tool.name}</code>
                        <span className="tool-status">{t.tool[tool.status]}</span>
                      </li>
                    ),
                  )}
                </ul>
              )}
              {message.status === 'cancelled' && <span className="tag">{t.cancelled}</span>}
              {message.status === 'failed' && (
                <span className="tag error">
                  {t.failed}
                  {message.error ? `: ${failureText(t, message.error)}` : ''}
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
