# Deploying Swipeboxd on an Oracle VPS with Docker

The target shape: an **Oracle Cloud free-tier compute instance** (the Always Free
`A1.Flex` ARM shape is plenty — this app idles near zero) running one Docker
container behind **Caddy** for HTTPS, with Komodo managing deployment. Dev is a
separate, Tailscale-only Komodo Stack.

The pipeline:

```
dev push → GitHub CI → Tailscale → Komodo Build at tested SHA → DeployStack
release tag on main → validate → GitHub CI → publish to GHCR → Tailscale → DeployStack by digest
```

Tests, typecheck, lint, and the fixture-driven browser checks run on PRs and gate both deployment paths. The separate Docker smoke test runs on qualifying `main` pushes or on demand; it does not publish an image or deploy.

## 1. Create the instance

1. Oracle Cloud → Compute → **Create instance**.
2. Shape: **Ampere A1.Flex**, 2 OCPU / 12 GB (Always Free eligible). Image:
   **Ubuntu 24.04** (Canonical).
3. Networking: a public subnet, **assign a public IPv4**, and — if you have a
   domain — point an `A` record for e.g. `swipe.example.com` at it now.
4. Add your SSH public key at creation time. Download/save the private key.

> The Always Free AMD shape (`VM.Standard.E2.1.Micro`, 1/8 OCPU, 1 GB RAM) also
> works but is tight; prefer A1.

## 2. Open the ports — twice

Oracle closes ports in **two** places; miss either and you get connection
timeouts:

1. **VCN security list** (cloud console): VCN → Security Lists → Add ingress
   rule: source `0.0.0.0/0`, TCP, destination ports `80` and `443`.
2. **The Ubuntu firewall inside the instance** (Oracle's images ship a
   restrictive iptables set):

```bash
sudo apt-get update && sudo apt-get install -y iptables-persistent
sudo iptables -I INPUT 6 -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -p tcp --dport 443 -j ACCEPT
sudo netfilter-persistent save
```

(Insert position 6 puts them above the `REJECT` rule — check with
`sudo iptables -L INPUT --line-numbers`.)

## 3. Install Docker and the app

```bash
# docker engine + compose plugin
curl -fsSL https://get.docker.com | sudo sh
sudo useradd -m -s /bin/bash -G docker deploy || true

sudo mkdir -p /opt/swipeboxd && sudo chown deploy:deploy /opt/swipeboxd
```

As `deploy`, create `/opt/swipeboxd/compose.yaml` — start from
[`docker-compose.example.yml`](../docker-compose.example.yml) and set at least:

```yaml
services:
  messer-swipe:
    image: ghcr.io/giraycoskun/swipeboxd:latest
    container_name: messer-swipe
    restart: unless-stopped
    environment:
      - PROVIDER=jellyfin            # or PROVIDER=letterboxd + LETTERBOXD_WATCHLIST_URL
      - PROVIDER_LOCK=false          # let visitors pick a source at sign-in
      - APP_PUBLIC_URL=https://swipe.example.com
      - USE_SECURE_COOKIES=true
      - DATABASE_URL=file:/app/data/swiparr.db
    volumes:
      - ./data:/app/data             # the whole state of the app — back this up
    ports:
      - 127.0.0.1:4321:4321          # loopback only; Caddy fronts the internet
```

> **Private image?** GHCR packages start private. Either flip the package to
> public (GitHub → Packages → swipeboxd → Package settings → Change visibility)
> or `docker login ghcr.io` once on the VPS with a read-scoped PAT.

Start it and check health:

```bash
docker compose up -d
docker compose logs -f        # migrations run on boot
curl -fs http://localhost:4321/api/health
```

## 4. HTTPS with Caddy

Caddy gives automatic Let's Encrypt certificates:

```bash
sudo apt-get install -y caddy
```

`/etc/caddy/Caddyfile`:

```
swipe.example.com {
    reverse_proxy 127.0.0.1:4321
}
```

```bash
sudo systemctl reload caddy
```

Because `APP_PUBLIC_URL` is set to the HTTPS domain and `USE_SECURE_COOKIES=true`,
sessions and guest-lending cookies are marked secure automatically. Caddy passes
the `Host` header through by default, which is all the app needs.

**No domain?** Skip Caddy, publish the port directly (`- 4321:4321`), and open
port 4321 in both firewalls instead. The app works over plain HTTP; only
`USE_SECURE_COOKIES` must stay `false`.

## 5. Wire up the automatic deploy

Komodo runs both environments as Docker Compose Stacks. The GitHub Actions
workflow is `.github/workflows/deploy.yml`.

| Environment | Trigger | Compose file | Image |
| --- | --- | --- | --- |
| Development | Push to `dev` | `compose.dev.yaml` | Local Komodo build tagged with the commit hash and `-dev` |
| Production | Push `vX.Y.Z` from `main` history | `compose.prod.yaml` | Release tag on GHCR with the image digest pinned |

A dev push runs CI before joining the tailnet. The deployment job confirms the
tested commit is still at the tip of `dev`, pins the `swipeboxd-dev` Build to it
and waits for the build to finish. It checks the branch tip again before
deploying the `swipeboxd-dev` Stack.

For production, push a new version tag after merging the intended release
commit into `main`. GitHub validates the tag and ancestry, runs CI, and
publishes the image before connecting to Komodo. The deploy job pins
`swipeboxd-prod` to the tagged Compose commit and published image digest.
Both jobs wait for Komodo execution and Docker health checks, then record the
environment, commit, version and result in the workflow summary. The summary includes the exact image reference.

After the health check passes, Komodo adds `dev` or `prod`, `github`, and
`commit-<full SHA>` to the Stack. Production also gets `release-<tag>`.
The development Build gets the same dev tags. Each rollout replaces the
previous commit and release tags and preserves other resource tags.

Configure the dev Build and both Stacks in Komodo. Existing host assignments
determine placement. A local development image requires the Builder and dev
Stack to use the same Docker engine. Keep production registry pull access in
Komodo and disable Git webhooks, image polling and automatic updates for these
Stacks. Runtime env files and data live on their assigned hosts under
`/opt/stacks/swipeboxd-dev` and `/opt/stacks/swipeboxd`.

Set the Actions variable `KOMODO_URL` to the tailnet HTTPS endpoint.
The deploy jobs use `TS_OAUTH_CLIENT_ID` and `TS_AUDIENCE` with Tailscale
workload identity federation, and `KOMODO_API_KEY` and `KOMODO_API_SECRET` to
authenticate to Komodo. Allow the federated identity to join as `tag:ci` from
this repository's `dev` ref and release tag refs. If the identity checks
`job_workflow_ref`, allow `.github/workflows/deploy.yml`. Give the Komodo
service user Write on the Build and on both Stacks for the update and deploy
requests, with permission to inspect containers.

## 6. Day two

- **Backups**: everything lives in `/opt/swipeboxd/data` (SQLite + the auth
  secret + the agent token). `cp` or `rsync` it somewhere off the box; SQLite
  is hot-copy-safe while the app runs.
- **Logs**: `docker compose logs -f messer-swipe`; `docker exec messer-swipe messer-swipe status --human` for a health summary.
- **Updates**: after dev verification and an approved merge, push a new release tag on `main`. If only the Komodo job failed, fix its configuration before retrying the failed deploy job.
- **Oracle idle-reclaim**: Always Free A1 instances that idle under a tiny CPU
  threshold for 7 days *may* be reclaimed. This app is idle by design — if the
  instance matters, keep a small load or convert to Pay-As-You-Go (still free
  within the Always Free limits).
