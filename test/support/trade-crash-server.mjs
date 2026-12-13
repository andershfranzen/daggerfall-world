// Disposable child only. The test owns the directory, account sessions and sockets.
import { join } from 'node:path';
import { createAccounts } from '../../server/accounts.js';
import { openStore } from '../../server/db.js';
import { createGameServer } from '../../server/game.js';
import * as inventory from '../../server/rpg/inventory.js';
import * as social from '../../server/rpg/social.js';
import { FAST_SCRYPT } from './rpg-session.mjs';

const [dir, phase] = process.argv.slice(2);
if (!process.send || !dir) throw new Error('Run via the trade crash test');
process.once('disconnect', () => process.exit(1));

const store = openStore(join(dir, 'world.db'));
if (phase === 'mid-save') {
  // Kill during the second UPDATE, after SQLite has finished writing the first
  // character. A per-character commit would leave a detectable one-sided trade.
  let writes = 0;
  store.db.function('trade_write', () => {
    if (++writes === 2) process.kill(process.pid, 'SIGKILL');
    return 0;
  });
  store.db.exec(`
    CREATE TEMP TRIGGER crash_trade BEFORE UPDATE OF rpg ON players
    WHEN json_extract(OLD.rpg, '$.gold') <> json_extract(NEW.rpg, '$.gold')
    BEGIN SELECT trade_write(); END;
  `);
}

const accounts = createAccounts({ dbPath: join(dir, 'accounts.db'), scrypt: FAST_SCRYPT, secureCookies: false });
const server = createGameServer({
  host: '127.0.0.1', port: 0, accounts, store, features: [inventory, social],
  saveIntervalMs: 60_000,
});
const { port } = await server.start();
process.send({ port });
