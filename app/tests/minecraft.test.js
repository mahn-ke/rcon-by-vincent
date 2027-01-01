import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createMinecraft, lookUpPlayer } from '../minecraft.js';

const STEVE = { name: 'MHF_Steve', uuid: 'c06f8906-4c8a-4911-9c29-ea1dbd1aab82' };

// Answers like the real server: LuckPerms' reply only gets through now and then
async function fakeServer(t, overrides = {}) {
  const commands = [];
  let asked = 0;
  const answer = (command) => {
    commands.push(command);
    for (const [prefix, reply] of Object.entries(overrides)) if (command.startsWith(prefix)) return reply;
    if (command.startsWith('whitelist add')) return 'Added MHF_Steve to the whitelist';
    if (command.endsWith('parent info')) {
      asked += 1;
      if (asked === 1) return "[LP] someone_else's Parents:  (page 1 of 1 - 2 entries)> default > member ";
      return asked % 3 === 0 ? "[LP] mhf_steve's Parents:  (page 1 of 1 - 2 entries)> default > member " : '';
    }
    if (command.startsWith('lp user')) return '';
    if (command.startsWith('scoreboard')) return 'Set [approved] for MHF_Steve to 1';
    return 'No player was found';
  };
  const packet = (id, type, body) => {
    const buffer = Buffer.alloc(14 + Buffer.byteLength(body));
    buffer.writeInt32LE(buffer.length - 4, 0); buffer.writeInt32LE(id, 4); buffer.writeInt32LE(type, 8); buffer.write(body, 12);
    return buffer;
  };
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.on('data', (data) => {
      const [id, type, body] = [data.readInt32LE(4), data.readInt32LE(8), data.toString('utf8', 12, data.length - 2)];
      if (type === 3) socket.write(packet(body === 'pw' ? id : -1, 2, ''));
      else socket.write(packet(id, 0, answer(body)));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { commands, connect: (password = 'pw') => createMinecraft({ server: `127.0.0.1:${server.address().port}`, password, confirmDelayMs: 1 }) };
}

test('approves a player and waits for LuckPerms', async (t) => {
  const { commands, connect } = await fakeServer(t);
  await connect().approve(STEVE);
  assert.deepEqual(commands, [
    'whitelist add MHF_Steve',
    `lp user ${STEVE.uuid} parent add member`,
    ...Array(3).fill(`lp user ${STEVE.uuid} parent info`),
    'scoreboard players set MHF_Steve approved 1',
    'gamemode survival @a[name=MHF_Steve,gamemode=spectator]'
  ]);
});

test('reports what the server did not accept', async (t) => {
  await assert.rejects((await fakeServer(t, { whitelist: 'That player does not exist' })).connect().approve(STEVE), /did not accept/);
  await assert.rejects((await fakeServer(t, { lp: '' })).connect().approve(STEVE), /LuckPerms/);
  await assert.rejects((await fakeServer(t, { scoreboard: "Unknown scoreboard objective 'approved'" })).connect().approve(STEVE), /did not record/);
  await assert.rejects((await fakeServer(t)).connect('wrong').approve(STEVE), /authenticate/);
});

test('a failed approval does not block the next one', async (t) => {
  const { connect } = await fakeServer(t);
  const minecraft = connect();
  const results = await Promise.allSettled([minecraft.approve({ name: 'MHF_Alex', uuid: 'x' }), minecraft.approve(STEVE)]);
  assert.equal(results[0].status, 'rejected');
  assert.equal(results[1].status, 'fulfilled');
});

test('looks up accounts', async () => {
  const answer = (status, body) => async () => new Response(body && JSON.stringify(body), { status });
  assert.deepEqual(await lookUpPlayer('mhf_steve', answer(200, { id: 'c06f89064c8a49119c29ea1dbd1aab82', name: 'MHF_Steve' })), STEVE);
  assert.equal(await lookUpPlayer('nobody', answer(404)), null);
  await assert.rejects(lookUpPlayer('x', answer(429)), /429/);
});
