// Inputs are independent of project output. Only these lines go to the
// reference process. Each argument is an integer (multipliers use hundredths).
function* grid(...axes) {
  if (!axes.length) { yield []; return; }
  const [values, ...rest] = axes;
  for (const value of values) for (const tail of grid(...rest)) yield [value, ...tail];
}
const range = n => Array.from({ length: n }, (_, i) => i);

export function cases(installed = false) {
  const stat = [0, 1, 10, 49, 50, 51, 95, 99, 100];
  const qualities = [1, 5, 9, 10, 11, 15, 20];
  const amounts = [0, 1, 9, 10, 99, 100, 101, 501, 9999, 50000];
  const date = new Set([0, 523530, 518400, 518399, 518401]);
  for (const day of range(360)) {
    for (const min of [0, 359, 360, 1079, 1080, 1439]) date.add(1440 * day + min);
  }
  // Same pixel, adjacent, axial, diagonal, opposite directions and long crossings.
  const routes = [[200, 200, 200, 200], [200, 200, 201, 200], [200, 200, 200, 201],
    [80, 80, 365, 365], [765, 45, 122, 372], [122, 372, 765, 45],
    [1, 200, 998, 200], [400, 498, 400, 1], [70, 315, 145, 55], [580, 150, 450, 450]];
  const flag = [0, 1];
  const travel = installed ? [...grid(routes, flag, flag, flag, [0, 1, 2], flag, flag)].map(row => row.flat()) : [];
  return {
    attributes: [...grid(range(101))],
    magicka: [...grid(range(101), [50, 100, 150, 175, 200, 300])],
    skills: [...grid(range(35))],
    advancement: [...grid(stat, range(35), [30, 75, 100, 123, 150, 200, 300], [1, 5, 10, 20, 30])],
    level: [...grid(range(400))],
    recovery: [...grid([1, 7, 8, 9, 55, 80, 101, 225, 399], stat, [0, 20, 100], [0, 1], [0, 1])],
    calendar: [...grid([...date].sort((a, b) => a - b))],
    prices: [...grid(amounts, qualities, [750, 999, 1000, 1001, 1250])],
    trade: [...grid(amounts, qualities, stat, stat)],
    repairs: [...grid([100, 999, 1000, 1001, 1501, 4000], [0, 1, 25, 99])],
    law: [...grid(stat, qualities, [1, 2, 5, 9, 10, 15, 20])],
    ...(installed ? { travel } : {}),
  };
}

export function requests(inputs) {
  return Object.entries(inputs).flatMap(([name, rows]) =>
    rows.map(args => name + ' ' + args.join(' '))).join('\n') + '\n';
}
