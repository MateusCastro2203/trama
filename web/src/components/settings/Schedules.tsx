import { useEffect, useId, useState, type FormEvent } from 'react';
import type { BotConfig } from '../../../../src/harness/harness.ts';
import { ApiError, type Api, type ScheduleInfo, type ScheduleInput, type ThreadConfig, type When } from '../../api.ts';
import { errorText, useT } from '../../i18n/index.ts';
import { fromLocalInput, toLocalInput } from '../../schedule-time.ts';

const PROMPT_MAX = 1500;
const FIELDS = ['name', 'botId', 'threadId', 'prompt', 'when'] as const;
type Field = (typeof FIELDS)[number] | 'body';

type Draft = {
  name: string;
  botId: string;
  threadId: string;
  prompt: string;
  kind: When['kind'];
  at: string;
  days: number[];
  time: string;
  minutes: string;
  from: string;
};

/** An hour from now, on the minute: a start that is never in the past. */
const soon = () => toLocalInput(new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000).toISOString());

function draftOf(schedule: ScheduleInfo | null, firstBot: string): Draft {
  const blank: Draft = { name: '', botId: firstBot, threadId: `dm-${firstBot}`, prompt: '', kind: 'weekly', at: soon(), days: [1, 2, 3, 4, 5], time: '09:00', minutes: '60', from: soon() };
  if (schedule === null) return blank;
  const { when } = schedule;
  return {
    ...blank,
    name: schedule.name,
    botId: schedule.botId,
    threadId: schedule.threadId,
    prompt: schedule.prompt,
    kind: when.kind,
    ...(when.kind === 'once' ? { at: toLocalInput(when.at) } : {}),
    ...(when.kind === 'weekly' ? { days: when.days, time: when.time } : {}),
    ...(when.kind === 'every' ? { minutes: String(when.minutes), from: toLocalInput(when.from) } : {}),
  };
}

/** The `when` of a draft, or null when a field cannot be one. The core judges the rest. */
function whenOf(draft: Draft): When | null {
  if (draft.kind === 'once') {
    const at = fromLocalInput(draft.at);
    return at === null ? null : { kind: 'once', at };
  }
  if (draft.kind === 'weekly') return { kind: 'weekly', days: [...draft.days].sort((a, b) => a - b), time: draft.time };
  const from = fromLocalInput(draft.from);
  if (from === null || !/^[0-9]{1,4}$/.test(draft.minutes)) return null;
  return { kind: 'every', minutes: Number(draft.minutes), from };
}

/**
 * The schedules: a list, and one schedule open at a time. A schedule sends a
 * request to a bot at a set time; it holds no permission of its own.
 */
export function Schedules(props: {
  api: Pick<Api, 'listSchedules' | 'createSchedule' | 'updateSchedule' | 'deleteSchedule' | 'runSchedule' | 'listThreads'>;
  bots: BotConfig[];
  /** Changes when the core says the schedules changed: the list is read again. */
  version: number;
}) {
  const { t, lang } = useT();
  const ts = t.settings.schedules;
  const { api, bots } = props;
  const [list, setList] = useState<{ schedules: ScheduleInfo[]; today: { started: number; cap: number } } | null>(null);
  const [groups, setGroups] = useState<ThreadConfig[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** `new`, an id, or null for the list. */
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    api.listSchedules().then(
      (loaded) => current && setList(loaded),
      (error: unknown) => current && setLoadError(error instanceof ApiError ? error.code : 'generic'),
    );
    return () => {
      current = false;
    };
  }, [api, props.version]);

  useEffect(() => {
    let current = true;
    api.listThreads().then(
      (loaded) => current && setGroups(loaded),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [api]);

  const nameOf = (botId: string) => bots.find((bot) => bot.id === botId)?.name ?? botId;
  const format = (iso: string) => new Date(iso).toLocaleString(lang === 'pt' ? 'pt-BR' : 'en-US', { dateStyle: 'short', timeStyle: 'short' });
  const describe = (when: When) =>
    when.kind === 'once'
      ? ts.onceAt(format(when.at))
      : when.kind === 'weekly'
        ? ts.weeklyAt(when.days.map((day) => ts.dayNames[day]!.slice(0, 3)).join(', '), when.time)
        : ts.everyFrom(when.minutes);
  const reload = async () => setList(await api.listSchedules());

  if (loadError !== null) {
    return (
      <section className="settings-section" aria-label={t.settings.sectionNames.schedules}>
        <p className="composer-error" role="alert">
          {errorText(t, loadError)}
        </p>
      </section>
    );
  }
  if (list === null) {
    return (
      <section className="settings-section" aria-label={t.settings.sectionNames.schedules}>
        <p className="field-hint">{ts.loading}</p>
      </section>
    );
  }

  if (open !== null) {
    const schedule = open === 'new' ? null : (list.schedules.find((item) => item.id === open) ?? null);
    return (
      <ScheduleEditor
        key={open}
        api={api}
        bots={bots}
        groups={groups}
        schedule={schedule}
        format={format}
        onClose={() => setOpen(null)}
        onChanged={reload}
      />
    );
  }

  return (
    <section className="settings-section" aria-label={t.settings.sectionNames.schedules}>
      <p className="settings-lead">{ts.lead}</p>
      <div className="settings-bar">
        <h2>{ts.listTitle}</h2>
        <button type="button" className="primary" onClick={() => setOpen('new')} disabled={bots.length === 0}>
          {ts.newSchedule}
        </button>
      </div>
      {list.schedules.length === 0 ? (
        <p className="field-hint">{ts.empty}</p>
      ) : (
        <ul className="settings-card schedules">
          {list.schedules.map((schedule) => {
            const state = schedule.pausedReason !== undefined ? ts.paused : schedule.enabled ? ts.on : ts.off;
            return (
              <li key={schedule.id} className="schedule">
                <button type="button" className="schedule-open" onClick={() => setOpen(schedule.id)}>
                  <span className="schedule-text">
                    <span className="schedule-name">{schedule.name}</span>
                    <span className="schedule-meta">
                      {nameOf(schedule.botId)} · {describe(schedule.when)} · {schedule.nextRun === null ? ts.noNext : ts.next(format(schedule.nextRun))}
                      {schedule.pausedReason !== undefined && ` · ${ts.pausedReasons[schedule.pausedReason as keyof typeof ts.pausedReasons] ?? schedule.pausedReason}`}
                    </span>
                  </span>
                  <span className={`chip${schedule.enabled ? '' : ' chip-off'}`}>{state}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="field-hint">{ts.today(list.today.started, list.today.cap)}</p>
    </section>
  );
}

function ScheduleEditor(props: {
  api: Pick<Api, 'createSchedule' | 'updateSchedule' | 'deleteSchedule' | 'runSchedule'>;
  bots: BotConfig[];
  groups: ThreadConfig[];
  schedule: ScheduleInfo | null;
  format: (iso: string) => string;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const { t } = useT();
  const ts = t.settings.schedules;
  const ids = useId();
  const { api, bots, groups, schedule } = props;
  const [draft, setDraft] = useState<Draft>(() => draftOf(schedule, bots[0]?.id ?? ''));
  const [fieldError, setFieldError] = useState<Field | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [enabled, setEnabled] = useState(schedule?.enabled ?? true);

  const threadsFor = (botId: string) => [
    { id: `dm-${botId}`, label: ts.threadDm(bots.find((bot) => bot.id === botId)?.name ?? botId) },
    ...groups.filter((group) => group.botIds.includes(botId)).map((group) => ({ id: group.id, label: group.title })),
  ];
  const set = (change: Partial<Draft>) => {
    setDraft((old) => {
      const next = { ...old, ...change };
      // A conversation the new bot is not in cannot stay chosen.
      if (change.botId !== undefined && !threadsFor(change.botId).some((thread) => thread.id === next.threadId)) next.threadId = `dm-${change.botId}`;
      return next;
    });
    setFieldError(null);
    setNotice(null);
    setStatus(null);
  };
  const failed = (error: unknown) => {
    if (error instanceof ApiError && error.code === 'invalid_schedule') setFieldError(FIELDS.find((field) => field === error.field) ?? 'body');
    else setNotice(error instanceof ApiError ? error.code : 'generic');
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    const when = whenOf(draft);
    if (when === null) return setFieldError('when');
    const input: ScheduleInput = { name: draft.name, botId: draft.botId, threadId: draft.threadId, prompt: draft.prompt, when };
    setBusy(true);
    try {
      if (schedule === null) await api.createSchedule(input);
      else await api.updateSchedule(schedule.id, input);
      await props.onChanged();
      props.onClose();
    } catch (error) {
      failed(error);
    }
    setBusy(false);
  }

  async function act(work: () => Promise<unknown>, done: string | null) {
    setBusy(true);
    setNotice(null);
    setStatus(null);
    try {
      await work();
      if (done !== null) setStatus(done);
      await props.onChanged();
    } catch (error) {
      failed(error);
    }
    setBusy(false);
  }

  const invalid = (key: Field) => (fieldError === key ? { 'aria-invalid': true as const, 'aria-describedby': `${ids}-${key}-error` } : {});
  const errorFor = (key: Field) =>
    fieldError === key ? (
      <p className="field-error" role="alert" id={`${ids}-${key}-error`}>
        {ts.fieldErrors[key]}
      </p>
    ) : null;

  return (
    <form className="settings-section" aria-label={t.settings.sectionNames.schedules} onSubmit={(event) => void submit(event)}>
      <div className="settings-bar">
        <h2>{schedule?.name ?? ts.newSchedule}</h2>
        <button type="button" className="quiet" onClick={props.onClose}>
          {ts.back}
        </button>
      </div>
      {schedule !== null && (
        <div className="editor-actions schedule-actions">
          <span className="field-hint">{schedule.createdBy === 'bot' ? ts.madeByBot : ts.madeByPerson}</span>
          <button type="button" className="push" disabled={busy} onClick={() => void act(() => api.runSchedule(schedule.id), ts.ran)}>
            {ts.runNow}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const next = await api.updateSchedule(schedule.id, { enabled: !enabled });
                setEnabled(next.enabled);
              }, null)
            }
          >
            {enabled ? ts.pause : ts.resume}
          </button>
          {confirming ? (
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await api.deleteSchedule(schedule.id);
                  props.onClose();
                }, null)
              }
            >
              {ts.confirmRemove}
            </button>
          ) : (
            <button type="button" className="danger" disabled={busy} onClick={() => setConfirming(true)}>
              {ts.remove}
            </button>
          )}
        </div>
      )}

      <div className="settings-card padded">
        <label htmlFor={`${ids}-name`}>{ts.name}</label>
        <input id={`${ids}-name`} type="text" value={draft.name} maxLength={80} {...invalid('name')} onChange={(event) => set({ name: event.target.value })} />
        {errorFor('name')}

        <div className="schedule-pair">
          <div>
            <label htmlFor={`${ids}-bot`}>{ts.bot}</label>
            <select id={`${ids}-bot`} value={draft.botId} {...invalid('botId')} onChange={(event) => set({ botId: event.target.value })}>
              {bots.map((bot) => (
                <option key={bot.id} value={bot.id}>
                  {bot.name}
                </option>
              ))}
            </select>
            {errorFor('botId')}
          </div>
          <div>
            <label htmlFor={`${ids}-thread`}>{ts.thread}</label>
            <select id={`${ids}-thread`} value={draft.threadId} {...invalid('threadId')} onChange={(event) => set({ threadId: event.target.value })}>
              {threadsFor(draft.botId).map((thread) => (
                <option key={thread.id} value={thread.id}>
                  {thread.label}
                </option>
              ))}
            </select>
            {errorFor('threadId')}
          </div>
        </div>

        <label htmlFor={`${ids}-prompt`}>{ts.prompt}</label>
        <textarea id={`${ids}-prompt`} value={draft.prompt} maxLength={PROMPT_MAX} {...invalid('prompt')} onChange={(event) => set({ prompt: event.target.value })} />
        <p className="field-hint">{ts.promptCount(draft.prompt.length, PROMPT_MAX)}</p>
        {errorFor('prompt')}

        <span className="schedule-label">{ts.when}</span>
        <div className="segmented" role="group" aria-label={ts.when}>
          {(['once', 'weekly', 'every'] as const).map((kind) => (
            <button key={kind} type="button" aria-pressed={draft.kind === kind} onClick={() => set({ kind })}>
              {ts.kinds[kind]}
            </button>
          ))}
        </div>
        {draft.kind === 'once' && (
          <>
            <label htmlFor={`${ids}-at`}>{ts.at}</label>
            <input id={`${ids}-at`} type="datetime-local" value={draft.at} {...invalid('when')} onChange={(event) => set({ at: event.target.value })} />
          </>
        )}
        {draft.kind === 'weekly' && (
          <>
            <span className="schedule-label">{ts.days}</span>
            <div className="schedule-days" role="group" aria-label={ts.days}>
              {ts.dayLetters.map((letter, day) => (
                <button
                  key={day}
                  type="button"
                  aria-label={ts.dayNames[day]}
                  aria-pressed={draft.days.includes(day)}
                  onClick={() => set({ days: draft.days.includes(day) ? draft.days.filter((d) => d !== day) : [...draft.days, day] })}
                >
                  {letter}
                </button>
              ))}
            </div>
            <label htmlFor={`${ids}-time`}>{ts.time}</label>
            <input id={`${ids}-time`} type="time" value={draft.time} {...invalid('when')} onChange={(event) => set({ time: event.target.value })} />
          </>
        )}
        {draft.kind === 'every' && (
          <div className="schedule-pair">
            <div>
              <label htmlFor={`${ids}-minutes`}>{ts.minutes}</label>
              <input id={`${ids}-minutes`} type="text" inputMode="numeric" maxLength={4} value={draft.minutes} {...invalid('when')} onChange={(event) => set({ minutes: event.target.value })} />
            </div>
            <div>
              <label htmlFor={`${ids}-from`}>{ts.from}</label>
              <input id={`${ids}-from`} type="datetime-local" value={draft.from} {...invalid('when')} onChange={(event) => set({ from: event.target.value })} />
            </div>
          </div>
        )}
        {errorFor('when')}
        {errorFor('body')}
      </div>

      {notice !== null && (
        <p className="composer-error" role="alert">
          {errorText(t, notice)}
        </p>
      )}
      {status !== null && (
        <p className="field-hint" role="status">
          {status}
        </p>
      )}
      <div className="editor-actions">
        <button type="submit" disabled={busy}>
          {ts.save}
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={props.onClose}>
          {ts.cancel}
        </button>
      </div>

      {schedule !== null && (
        <>
          <div className="settings-bar">
            <h2>{ts.history}</h2>
          </div>
          {schedule.runs.length === 0 ? (
            <p className="field-hint">{ts.noRuns}</p>
          ) : (
            <ul className="settings-card schedule-runs">
              {schedule.runs.map((run, index) => (
                <li key={`${run.at}-${index}`} className={`schedule-run outcome-${run.outcome}`}>
                  <span className="schedule-run-at">{props.format(run.at)}</span>
                  <span className="schedule-run-outcome">{ts.outcomes[run.outcome]}</span>
                  <span className="schedule-run-reason">
                    {[run.reason === undefined ? null : (ts.reasons[run.reason as keyof typeof ts.reasons] ?? run.reason), run.count === undefined || run.count < 2 ? null : ts.lostCount(run.count)]
                      .filter((part) => part !== null)
                      .join(' · ')}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </form>
  );
}
