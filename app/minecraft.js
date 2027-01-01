// Approves players on the Minecraft server (mahn-ke/minecraft-by-vincent) over RCON.
import RconModule from 'rcon-srcds';
const Rcon = RconModule.default ?? RconModule;

const TIMEOUT_MS = 10000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function parseRconServer(server) {
  const [host, port] = (server || '').split(':');
  if (!host || !/^\d+$/.test(port || '')) throw new Error('RCON_SERVER must be in format host:port');
  return { host, port: Number(port) };
}

// The account's UUID and exact spelling, or null if there is no such account.
export async function lookUpPlayer(username, fetchImpl = fetch) {
  const response = await fetchImpl(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(username)}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (response.status === 404 || response.status === 204) return null;
  if (!response.ok) throw new Error(`Mojang answered ${response.status}`);
  const { id, name } = await response.json();
  if (!/^[0-9a-f]{32}$/.test(id) || !/^[a-zA-Z0-9_]{1,16}$/.test(name)) throw new Error('Mojang sent an unexpected profile');
  return { name, uuid: id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') };
}

export function createMinecraft({ server, password, confirmDelayMs = 300 }) {
  // The server collects replies in one buffer, so only one approval runs at a time
  let queue = Promise.resolve();

  const session = async (fn) => {
    if (!password) throw new Error('RCON_PASSWORD not configured');
    const rcon = new Rcon(parseRconServer(server));
    let timer;
    try {
      // The library never gives up on its own
      return await Promise.race([
        (async () => {
          await rcon.authenticate(password);
          // Later socket errors would otherwise end the process
          rcon.connection.on('error', () => {});
          return fn((command) => rcon.execute(command));
        })(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('RCON timed out')), TIMEOUT_MS); })
      ]);
    } finally {
      clearTimeout(timer);
      rcon.connection?.destroy();
    }
  };

  // Works for players who are offline or have never joined: the server's datapack
  // moves everyone with the score "approved" from spectator to survival once.
  const approve = ({ name, uuid }) => session(async (run) => {
    const listed = await run(`whitelist add ${name}`);
    if (!/Added .+ to the whitelist|already whitelisted/.test(listed)) throw new Error('the server did not accept the player');

    // LuckPerms works in the background and the server drops replies that come late, so
    // ask for the groups until an answer about this player gets through (usually 10-20 tries)
    await run(`lp user ${uuid} parent add member`);
    const confirmed = new RegExp(`(${uuid}|${name})'s Parents:[^[]*> member\\b`, 'i');
    for (let attempt = 1; !confirmed.test(await run(`lp user ${uuid} parent info`)); attempt += 1) {
      if (attempt === 200) throw new Error('LuckPerms did not confirm the group');
      if (attempt % 40 === 0) await wait(confirmDelayMs);
    }

    const scored = await run(`scoreboard players set ${name} approved 1`);
    if (!/Set \[approved\]/.test(scored)) throw new Error('the server did not record the approval');
    // For players who were approved before and became spectators again
    await run(`gamemode survival @a[name=${name},gamemode=spectator]`);
  });

  return {
    approve(player) {
      const result = queue.then(() => approve(player));
      queue = result.catch(() => {});
      return result;
    }
  };
}
