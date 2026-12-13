import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import * as inventory from '../server/rpg/inventory.js';
import * as social from '../server/rpg/social.js';
import { accountSession, LiveClient, readPersisted, startLiveWorld, tempDir } from './support/rpg-session.mjs';

async function connect(port, { cookie }) {
  const client = new LiveClient(port, { cookie });
  await client.opened;
  client.send({ type: 'join' });
  const welcome = await client.next(m => m.type === 'welcome', 'welcome');
  await client.stateWhere(m => m.selfId === welcome.id);
  return client;
}

async function act(client, verb, args) {
  const result = await client.act(verb, args);
  assert.equal(result.ok, true, result.error);
}

function holdings({ gold, inventory }) {
  const arrows = inventory.filter(item => item.template === 'arrow').reduce((n, item) => n + item.quantity, 0);
  return { gold, arrows };
}

for (const phase of ['mid-save', 'acknowledged']) {
  const committed = phase === 'acknowledged';
  const scenario = committed ? 'after acknowledgement preserves both sides' : 'between character writes rolls back both sides';
  test(`SQLite trade: SIGKILL ${scenario}`, { timeout: 20_000 }, async t => {
    const tmp = tempDir('dfw-trade-crash-');
    const child = fork(new URL('./support/trade-crash-server.mjs', import.meta.url), [tmp.dir, phase]);
    const exited = once(child, 'exit');
    let reopened;
    t.after(async () => {
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await exited;
        await reopened?.close();
      } finally {
        tmp.remove();
      }
    });
    const [{ port }] = await Promise.race([
      once(child, 'message'),
      exited.then(([code, signal]) => { throw new Error(`server exited before startup: ${signal ?? code}`); }),
    ]);
    const base = `http://127.0.0.1:${port}`;
    const sessions = await Promise.all(['aldora', 'brannoc'].map(name => accountSession(base, name)));
    for (const session of sessions) assert.equal(session.status, 201);
    const [buyer, seller] = await Promise.all(sessions.map(session => connect(port, session)));
    const ids = [buyer.state.selfId, seller.state.selfId];
    assert.notEqual(ids[0], ids[1]);
    const dbPath = join(tmp.dir, 'world.db');
    const persisted = () => ids.map(id => holdings(readPersisted(dbPath, id).rpg));
    const before = [buyer, seller].map(c => holdings(c.state.character));
    assert.deepEqual(persisted(), before);

    const price = 17;
    const quantity = 5;
    const stack = seller.state.character.inventory.find(item => item.template === 'arrow');
    await act(buyer, 'trade.request', { targetId: ids[1] });
    const request = await seller.next(m => m.event?.social?.trade?.state === 'pending', 'trade request');
    const tradeId = request.event.social.trade.id;
    await act(seller, 'trade.accept', { tradeId });
    await act(buyer, 'trade.offer', { tradeId, gold: price });
    await act(seller, 'trade.offer', { tradeId, items: [{ id: stack.id, quantity }] });
    const offer = await buyer.next(m => m.event?.social?.trade?.theirs.items[0]?.quantity === quantity, 'final offer');
    const confirm = { tradeId, revision: offer.event.social.trade.revision };
    await act(buyer, 'trade.confirm', confirm);
    if (committed) {
      await act(seller, 'trade.confirm', confirm);
      child.kill('SIGKILL');
    } else {
      await assert.rejects(seller.act('trade.confirm', confirm), /socket closed/);
    }
    const [, signal] = await exited;
    assert.equal(signal, 'SIGKILL');

    const expected = committed ? [
      { gold: before[0].gold - price, arrows: before[0].arrows + quantity },
      { gold: before[1].gold + price, arrows: before[1].arrows - quantity },
    ] : before;
    // Inspect disk before a reconnect can rewrite either character.
    assert.deepEqual(persisted(), expected);
    reopened = await startLiveWorld({ dir: tmp.dir, features: [inventory, social] });
    const clients = await Promise.all(sessions.map(session => connect(reopened.port, session)));
    assert.deepEqual(clients.map(c => c.state.selfId), ids);
    assert.deepEqual(clients.map(c => holdings(c.state.character)), expected);
    const replay = await clients[1].act('trade.confirm', confirm);
    assert.equal(replay.ok, false);
    assert.match(replay.error, /no longer open/);
    assert.deepEqual(persisted(), expected);
  });
}
