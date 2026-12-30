# Publishing Space Racers

[The game](https://hardbyte.github.io/spaceracers/) and [Agent League](https://hardbyte.github.io/spaceracers/league/) use static HTML, local artwork, JavaScript and the release WebAssembly build. The public room directory and WebSockets run in a separate [Hardbyte Worker](https://spaceracers.hardbyte.workers.dev/health).

## Play over a network

| Host | How to join | What runs the simulation | What happens when the host leaves |
| --- | --- | --- | --- |
| Local build or standalone bundle | Public lobby or room code on the host’s origin | Native Rust server | Another connected pilot takes over |
| Published site | Public lobby or room code | The same Rust rooms compiled to Wasm in a Cloudflare Durable Object | Another connected pilot takes over |
| Browser hosting | Direct invite link or room code in browser hosting mode | The host tab runs the Wasm rooms in a dedicated worker | The room closes |

Use **Multiplayer → Use browser hosting** to choose a peer room. The invite link also selects the matching transport. This mode uses PeerJS Cloud for connection setup and WebRTC to exchange game messages. Network addresses and connection metadata can be visible to peers and connection services. Only use it with people you trust. Some networks need a relay or block connections. Switching to **Use game server** avoids that dependency. The site loads the PeerJS client from its own pinned build and contacts the signaling service only when creating or joining a browser room.

## Publish the static site

The [CI workflow](../.github/workflows/ci.yaml) tests pushes to `astra-redo` and `main`. After a successful build it uploads a Linux server bundle and the Pages artifact. Only the deployment job has Pages and OIDC write permissions. Pull requests run the checks without deploying. No generated branch is needed. The Pages environment must allow the source branch. [GitHub's Pages workflow guide](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages) describes the deployment permissions.

To build a static copy yourself, run `npm ci`, `npm run build` and one of these commands.

```sh
# Invite-only browser rooms
node scripts/site.mjs

# Shared game server plus the browser hosting option
ROOM_SERVER=https://spaceracers.hardbyte.workers.dev node scripts/site.mjs
```

Serve the printed output directory. The server URL is set in the HTML at build time. Invitation links only supply a room code and transport choice. Restrict browser access at the Worker to the site origin in `SITE_URL`. On a different domain, configure your own matching Worker or use the peer-only build. Each Pages release includes `revision.json` with its Git commit.

## Deploy or update the room service

Build and test locally before deploying.

```sh
npm ci
npm run build
npm run test:worker
npx wrangler deploy --dry-run
```

The [configuration](../wrangler.jsonc) names the Worker, its Durable Object binding and the approved site. Deploy from a Wrangler session signed into the intended account. If you have multiple accounts, select the correct profile and set `CLOUDFLARE_ACCOUNT_ID` explicitly. Use `npx wrangler deploy` to publish the service. This is a separate release from GitHub Pages. No service or model credentials are needed in the Pages build.

Redeploy the Worker when changing the room protocol, physics or server transport. Keep the client and backend compatible during rollout. A redeploy can interrupt in-flight matches. The Worker uses one shared room directory with a placement hint for Oceania, admission limits of 128 rooms and 512 connections, and a game clock that runs during countdowns and races. Actual player capacity depends on workload.

The Worker keeps game state in memory. Profiles, designs, control packets and scores are not written to Durable Object storage. WebSockets use the [standard WebSocket API](https://developers.cloudflare.com/durable-objects/best-practices/websockets/) so the in-memory match stays live while connected. Connected rooms consume provider resources. Check [Durable Object pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) before opening a large tournament.

## Verify a release

1. Compare the deployed [revision](https://hardbyte.github.io/spaceracers/revision.json) with the pushed commit. Load the game, one Classic map and a league replay after a hard reload.
2. Check `GET /health` and `GET /rooms`. From the site, create an unlisted room, join with a second browser, start and compare the final score. Open a rematch, leave as host, then leave as the final pilot.
3. Try a Salvage target order on a map with moving walls and check that both clients see the same delivery. A closed room should reject fresh joins.
4. For a self-hosted fallback, extract the Linux build artifact and launch `./spacerace-server` from the extracted directory. See the [hosting instructions](../README.md#host-a-game) for LAN access.
