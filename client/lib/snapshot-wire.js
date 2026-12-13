// Compact v1 is opt-in. The server stores only signed public revisions. The
// client stores detached public projections. Slot collisions cost a full row.
export const peerSlot = id => Number.isSafeInteger(id) && id >= 0 ? id % 256 : -1;

export function decodePeerRows(msg, slots) {
  const full = Array.isArray(msg.peers);
  const rows = full ? msg.peers : msg.peerDelta?.upsert;
  if (!Array.isArray(rows)) return;
  if (full) slots.length = 0;
  // Resolve every reference before writing slots. Two IDs in the same frame
  // can share a slot. Always store detached data, never a UI-owned object.
  const updates = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!Array.isArray(row)) {
      if (peerSlot(row?.id) >= 0) updates.push(structuredClone(row));
      continue;
    }
    const [id, x, z, yaw, moving] = row;
    const old = slots[peerSlot(id)];
    if (!old || old.id !== id || row.length !== 5 ||
        !Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(yaw) ||
        typeof moving !== 'boolean') throw Error('Invalid appearance reference');
    rows[i] = { ...structuredClone(old), x, z, yaw, moving };
    updates.push(old); // Positions always come from the row, never from this cache.
  }
  for (const peer of updates) slots[peerSlot(peer.id)] = peer;
}
