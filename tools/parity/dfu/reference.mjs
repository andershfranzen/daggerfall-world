// The reference side never imports the game's implementations.
import { referenceRows } from './compile.mjs';
import { requests } from './cases.mjs';

export function compiledRows(inputs, arena2, fetch = false) {
  const { output, weather, starting } = referenceRows(requests(inputs), arena2, fetch);
  const rows = Object.create(null);
  for (const line of output.trimEnd().split(/\r?\n/)) {
    const [group, values] = line.split('|');
    if (!values) throw new Error('Invalid reference output for ' + group);
    (rows[group] ??= []).push(values);
  }
  const types = ['Sunny', 'Cloudy', 'Overcast', 'Fog', 'Rain', 'Thunder', 'Snow'];
  rows.weather = Object.entries(weather).flatMap(([group, seasons]) =>
    Object.entries(seasons).map(([season, weights]) => [
      group === 'Jungle' ? 'Rainforest' : group, season, ...types.map(t => weights[t] ?? 0),
    ].join(','))).sort();
  rows.starting = starting.map(c => [c.CareerName, ...c.SpellsList.map(s => s.SpellID)].join(',')).sort();
  return rows;
}
