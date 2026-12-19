// @vitest-environment jsdom
import { WIFI_24, readRawAntenna, type AntennaBand } from '@smithonline/core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it } from 'vitest';
import { AntennaBands, AntennaSurvey } from '../src/components/AntennaBands';

afterEach(cleanup);

const file = readRawAntenna(
  'survey.s1p',
  [
    '# MHz S RI R 50',
    '2000 1.2 0',
    '2300 0.8 0',
    '2350 0.7 0',
    '2400 0.5 0',
    '2450 0.1 0',
    '2480 0 0.1',
    '2500 0.5 0',
    '3000 1 0',
  ].join('\n'),
);

function Editor() {
  const [bands, setBands] = useState<AntennaBand[]>([WIFI_24]);
  return <AntennaBands condition={file} bands={bands} onChange={setBands} />;
}

it('preserves the raw sweep including out-of-band suspect rows and uneven sampling', () => {
  render(<AntennaSurvey condition={file} bands={[WIFI_24]} />);
  screen.getByText(/8 pts · uneven spacing/);
  screen.getByText('2 pts ≥ 0 dB');
  screen.getByText(/Sweep min -20.00 dB/);
  const plot = screen.getByRole('img', { name: /2 GHz to 3 GHz/ });
  const points = plot.querySelector('polyline')!.getAttribute('points')!.split(' ');
  expect(points).toHaveLength(8);
  expect(parseFloat(points[1]!)).toEqual(30);
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('limits drawing coordinates at a perfect match but preserves the physical S11 readout', () => {
  const match = readRawAntenna('match.s1p', '# MHz S RI R 50\n1 0 0\n2 0 0\n3 0 0');
  render(<AntennaSurvey condition={match} bands={[]} />);
  screen.getByText(/Sweep min -∞ dB/);
  screen.getByText(/1 MHz step/);
  expect(screen.getByRole('img').querySelector('polyline')!.getAttribute('points')).not.toMatch(
    /Infinity|NaN/,
  );
});

it('edits MHz band edges, reapplies a suggestion and adds an independent passive band', () => {
  render(<Editor />);
  const field = () => screen.getByLabelText<HTMLInputElement>('Band 1 stop in MHz');
  expect(field().value).toEqual('2483.5');
  fireEvent.change(field(), { target: { value: '2479.25' } });
  fireEvent.blur(field());
  expect(field().value).toEqual('2479.25');
  fireEvent.click(screen.getByRole('button', { name: 'Wi-Fi 2.4 GHz' }));
  expect(field().value).toEqual('2483.5');
  expect(screen.queryByLabelText('Band 2 stop in MHz')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Add band' }));
  expect(screen.getByLabelText<HTMLInputElement>('Band 2 start in MHz').value).toEqual('2300');
  expect(screen.getByLabelText<HTMLInputElement>('Band 2 stop in MHz').value).toEqual('2350');
  fireEvent.click(screen.getByRole('button', { name: 'Remove band 2' }));
  expect(screen.queryByLabelText('Band 2 start in MHz')).toBeNull();
  expect(field().value).toEqual('2483.5');
});
