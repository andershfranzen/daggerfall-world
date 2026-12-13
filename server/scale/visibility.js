// One short-lived index per snapshot. Movement and appearance share the same viewers,
// scene boundaries, priority peers and projected coordinates. No scene survives a frame.
import { SpatialGrid, SnapshotIndex } from './spatial-grid.js';

export function visibilityFrame(players, sceneOf, services, config) {
  const { aoiThreshold = 64, aoiRadius = 128, maxVisiblePeers = 64 } = config;
  const scenes = new Map();
  const membership = new Map();
  const views = new Map();
  for (const p of players.values()) {
    const id = sceneOf(p);
    let group = scenes.get(id);
    if (!group) scenes.set(id, group = { all: [], visible: [], grid: null });
    group.all.push(p);
    if (!p.arriving) group.visible.push(p);
    membership.set(p, group);
  }

  function view(p) {
    if (views.has(p)) return views.get(p);
    const group = membership.get(p);
    const visible = group?.visible ?? [];
    let nearby = visible;
    const culled = aoiThreshold > 0 && visible.length > aoiThreshold;
    if (culled) {
      if (!group.grid) {
        group.grid = Number.isInteger(maxVisiblePeers) && maxVisiblePeers > 0 &&
          Number.isFinite(aoiRadius) && aoiRadius >= 0 && visible.every(p => Number.isFinite(p.id))
          ? new SnapshotIndex(visible, aoiRadius, maxVisiblePeers)
          : new SpatialGrid({ viewRadius: aoiRadius, maxVisiblePeers }).rebuild(visible);
      }
      const priorityIds = new Set(services.partyOf?.(p)?.memberIds);
      const partner = services.tradePartnerOf?.(p);
      if (partner != null) priorityIds.add(partner);
      // A distance reorder alone must not trigger a new appearance snapshot.
      if (group.grid instanceof SnapshotIndex) nearby = group.grid.query(p, priorityIds);
      else nearby = group.grid.query(p, { priorityIds, unordered: true }).sort((a, b) => a.id - b.id);
    }
    const across = services.peerView?.across(p) ?? [];
    const result = { nearby, across, culled };
    views.set(p, result);
    return result;
  }

  return { scenes, view };
}
