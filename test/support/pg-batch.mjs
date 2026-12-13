// Shared SQL adapter for the game-store and WebSocket PostgreSQL fixtures.
export function executeBatch(state, sql, params) {
  if (sql.startsWith('UPDATE players AS p SET')) {
    const full = sql.includes('rpg = b.rpg::jsonb');
    const [ids, ...columns] = params;
    const [xs, zs, yaws] = columns.slice(full ? 1 : 0);
    let rowCount = 0;
    ids.forEach((id, i) => {
      const p = state.players.get(Number(id));
      if (!p) return;
      if (full) {
        p.name = columns[0][i];
        p.rpg = JSON.parse(columns[4][i]);
      }
      Object.assign(p, { x: xs[i], z: zs[i], yaw: yaws[i], last_seen: String(columns.at(-1)) });
      rowCount++;
    });
    return { rows: [], rowCount };
  }

  // ---- world_state ----
  if (sql.startsWith('INSERT INTO world_state (key, value, updated_at)')) {
    const [keys, values, updated_at] = Array.isArray(params[0]) ? params : [[params[0]], [params[1]], params[2]];
    keys.forEach((key, i) => state.worldState.set(key, {
      key, value: JSON.parse(values[i]), updated_at: String(updated_at),
    }));
    return { rows: [], rowCount: keys.length };
  }

  if (sql === 'DELETE FROM world_state WHERE key = ANY($1::text[])') {
    return { rows: [], rowCount: params[0].filter(key => state.worldState.delete(key)).length };
  }
}
