import { type AntennaGoal, type StockToleranceReport, vswr } from '@smithonline/core';
import type { Design } from '../lib/design';
import { partText, slotName } from '../lib/antennaBench';
import { bandName } from '../lib/antennaWorkflow';
import { fmtFrequency, fmtNum } from '../lib/format';
import { percent, stockCase } from '../lib/antenna';
import './antenna-stock-tolerance.css';

export function StockToleranceResult({
  report,
  goal,
  elements,
  preview,
  select,
}: {
  report: StockToleranceReport;
  goal: AntennaGoal;
  elements: Design['elements'];
  preview: number;
  select: (i: number) => void;
}) {
  const { nominalWinner, worst, cases, bands } = report;
  const metric = (cost: number) => (goal === 'vswr' ? fmtNum(vswr(cost), 3) : percent(1 - cost));
  const score = goal === 'vswr' ? 'Peak VSWR' : 'Min. power';
  const hasGain = worst < nominalWinner.worst - 1e-12;
  const active = bands[preview];
  return (
    <section className="stock-report" aria-label="Tolerance comparison">
      <b>
        {hasGain
          ? goal === 'vswr'
            ? 'Lower worst-case VSWR'
            : 'Higher minimum port power'
          : 'No further gain over the nominal winner'}
      </b>
      <table>
        <thead>
          <tr>
            <th>{score}</th>
            <th>Nominal</th>
            <th>Worst tested</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Nominal best</td>
            <td>{metric(nominalWinner.cost)}</td>
            <td>{metric(nominalWinner.worst)}</td>
          </tr>
          <tr>
            <td>Robust pick</td>
            <td>{metric(report.nominal)}</td>
            <td>
              <b>{metric(worst)}</b>
            </td>
          </tr>
        </tbody>
      </table>
      <small>
        {cases} cases per network across all selected bands and enabled loads. These samples do not
        guarantee yield or bound values between samples.
      </small>
      <details>
        <summary>Parts in the nominal winner</summary>
        {nominalWinner.elements
          .map((el, i) => (
            <div key={i} className="antenna-line">
              <span>{slotName(el, i)}</span>
              <b>{partText(el)}</b>
            </div>
          ))
          .reverse()}
      </details>
      {bands.map((row) => {
        const parts = stockCase(elements, row);
        return (
          <details key={row.band.start}>
            <summary>
              {bandName(row.band)} · {score} {metric(row.cost)}
            </summary>
            <small>
              {row.condition} at {fmtFrequency(row.frequency)}
            </small>
            {row.values.map(({ index }) => (
              <div key={index} className="antenna-line">
                <span>{slotName(parts[index]!, index)}</span>
                <b>{partText(parts[index]!)}</b>
              </div>
            ))}
          </details>
        );
      })}
      <label className="aw-choice">
        Plot the proposed network
        <select
          aria-label="Tolerance preview"
          value={preview}
          onChange={(e) => select(Number(e.target.value))}
        >
          <option value="-1">Nominal values</option>
          {bands.map(({ band }, i) => (
            <option key={band.start} value={i}>
              Worst tested · {bandName(band)}
            </option>
          ))}
        </select>
      </label>
      <small>
        {active
          ? 'All plots below use the same limiting part values across every band. '
          : 'Plots show nominal values. '}
        Build network always applies the nominal values of the robust pick.
      </small>
    </section>
  );
}
