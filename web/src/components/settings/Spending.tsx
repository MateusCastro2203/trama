import { useEffect, useId, useState } from 'react';
import { ApiError, type Api, type SpendingInfo } from '../../api.ts';
import type { BotConfig } from '../../../../src/harness/harness.ts';
import { errorText, useT } from '../../i18n/index.ts';

type Period = '1' | '7' | '30' | 'all';
type Row = SpendingInfo['total'];

/**
 * What each bot used, by period. The unit is tokens, and tokens weighed by the
 * model table's cost weight: a subscription has no price per token to show.
 */
export function Spending(props: { api: Pick<Api, 'getSpending'>; bots: BotConfig[] }) {
  const { t, lang } = useT();
  const ts = t.settings.spending;
  const ids = useId();
  const { api } = props;
  const [period, setPeriod] = useState<Period>('30');
  const [info, setInfo] = useState<SpendingInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setInfo(null);
    setError(null);
    api.getSpending(period === 'all' ? null : Number(period)).then(
      (next) => current && setInfo(next),
      (failure: unknown) => current && setError(failure instanceof ApiError ? failure.code : 'generic'),
    );
    return () => {
      current = false;
    };
  }, [api, period]);

  const locale = lang === 'pt' ? 'pt-BR' : 'en-US';
  const whole = (value: number) => value.toLocaleString(locale);
  // No turn of the row could be weighed: a zero would read as "cost nothing".
  const weighed = (row: Row) => (row.turns > 0 && row.unmeasured === row.turns ? '—' : row.weightedTokens.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
  const nameOf = (botId: string) => props.bots.find((bot) => bot.id === botId)?.name ?? `${botId} ${ts.deleted}`;
  const numbers = (row: Row) => (
    <>
      <td>{whole(row.turns)}</td>
      <td>{whole(row.inputTokens + row.outputTokens)}</td>
      <td>{weighed(row)}</td>
    </>
  );
  const head = (first: string) => (
    <thead>
      <tr>
        <th scope="col">{first}</th>
        <th scope="col">{ts.turns}</th>
        <th scope="col">{ts.tokens}</th>
        <th scope="col">{ts.weighed}</th>
      </tr>
    </thead>
  );

  return (
    <section className="settings-section" aria-label={t.settings.sectionNames.spending}>
      <p className="settings-lead">{ts.lead}</p>

      <div className="settings-bar">
        <h2>{ts.byBot}</h2>
        <span className="settings-period">
          <label htmlFor={`${ids}-period`}>{ts.period}</label>
          <select id={`${ids}-period`} value={period} onChange={(event) => setPeriod(event.target.value as Period)}>
            <option value="1">{ts.periods.day}</option>
            <option value="7">{ts.periods.week}</option>
            <option value="30">{ts.periods.month}</option>
            <option value="all">{ts.periods.all}</option>
          </select>
        </span>
      </div>

      {error !== null && (
        <p className="composer-error" role="alert">
          {errorText(t, error)}
        </p>
      )}
      {info === null && error === null && <p className="field-hint">{ts.loading}</p>}
      {info !== null && info.total.turns === 0 && <p className="field-hint">{ts.nothing}</p>}

      {info !== null && info.total.turns > 0 && (
        <>
          <div className="settings-card">
            <table className="settings-table" aria-label={ts.byBot}>
              {head(ts.bot)}
              <tbody>
                {info.byBot.map((row) => (
                  <tr key={row.botId}>
                    <th scope="row">{nameOf(row.botId)}</th>
                    {numbers(row)}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">{ts.total}</th>
                  {numbers(info.total)}
                </tr>
              </tfoot>
            </table>
          </div>
          {info.total.unmeasured > 0 && <p className="field-hint">{ts.unmeasured(info.total.unmeasured)}</p>}

          <div className="settings-bar">
            <h2>{ts.byModel}</h2>
          </div>
          <div className="settings-card">
            <table className="settings-table" aria-label={ts.byModel}>
              {head(ts.model)}
              <tbody>
                {info.byModel.map((row) => (
                  <tr key={row.model}>
                    <th scope="row">
                      <code>{row.model}</code>
                    </th>
                    {numbers(row)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <p className="field-hint">{ts.notMoney}</p>
    </section>
  );
}
