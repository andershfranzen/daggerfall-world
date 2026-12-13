// A citation proves only that a runner exists. Reconcile the installed runner's
// TAP results by quest ID, keeping the startup sweep separate from objectives.
export function questResults(rows, tap) {
  const sweeps = new Set(), objectives = new Set();
  for (const [, id, label] of tap.matchAll(/^ok \d+ - ([A-Z0-9]{8})(.*)$/gm)) {
    if (/^: (ordinary|clan) route through production actions$/.test(label)) sweeps.add(id);
    if (/^ (?:scripted route|clan objective) and restart$/.test(label) ||
        /^: \w+ route to success, paid once$/.test(label)) objectives.add(id);
  }
  const accepted = rows.filter(r => r.accepted).map(r => r.id);
  return {
    offers: accepted.filter(id => sweeps.has(id)).length,
    objectives: accepted.filter(id => objectives.has(id)).length,
    missingOffers: accepted.filter(id => !sweeps.has(id)),
    missingObjectives: accepted.filter(id => !objectives.has(id)),
  };
}
