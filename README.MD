# Minecraft Allowlisting

Lets people add themselves to the [Minecraft server](https://github.com/mahn-ke/minecraft-by-vincent) with their username and a secret key.

- `/` asks for a Minecraft username and a secret key. With a valid key the player joins the whitelist and the LuckPerms group `member`, and the server moves them from spectator to survival. This also works before they have joined for the first time.
- `/admin` signs in through Keycloak. Accounts without the admin role are sent back to `/`. Admins add and remove secret keys there, each with a display name for the person it is for, and see the audit log.

Admins choose the keys themselves (at least 8 characters). Keys can be used any number of times and cannot be shown again, because the database only keeps a hash. The audit log records which key added which player, and who added or removed keys. It stays when a key is removed. Removing a key does not remove the players it added.

## Configuration

| Variable | Meaning |
|---|---|
| `RCON_SERVER` | `host:port` of the Minecraft server's RCON |
| `RCON_PASSWORD` | Its password; a repository secret written by [mahn-ke/repos](https://github.com/mahn-ke/repos) (`rcon_clients`) |
| `OAUTH_URL`, `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET` | Keycloak client, also from mahn-ke/repos (`oauth_clients`). Without them `/admin` answers 503 and `/` keeps working |
| `APP_BASE_URL` | Public address, used for the login's return address |
| `DATA_DIR` | Where the SQLite database lives; a named volume in `docker-compose.yml`, included in the nightly backup |
| `ADMIN_ROLE_CLIENT`, `ADMIN_ROLE` | Optional; the client role admins need (default `realm-management` / `manage-users`) |

## Development

In `app`: `npm ci`, `npm test`, `npm start`.
