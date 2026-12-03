# Deploying Swipeboxd on an Oracle VPS with Docker

The target shape: an **Oracle Cloud free-tier compute instance** (the Always Free
`A1.Flex` ARM shape is plenty — this app idles near zero) running one Docker
container behind **Caddy** for HTTPS, with Komodo managing deployment. Dev is a
separate, Tailscale-only Komodo deployment.

The pipeline:

```
dev push → GitHub CI passes → Tailscale → Komodo RunBuild → Redeploy on Build
main push → CI only
release tag on main → CI and tag validation → GitHub builds amd64+arm64 and publishes to GHCR
                                            → Tailscale → Komodo DeployStack pulls :latest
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
    image: ghcr.io/giraycoskun/swipeboxd:latest   # Komodo pulls this tag on every production deploy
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

1. In Komodo, use the existing resources:
   - **Dev Build `swipeboxd-dev`**: builds the `dev` branch on the configured builder. Its linked Deployment `swipeboxd-dev` must already be running with **Redeploy on Build** enabled. Keep dev reachable over Tailscale only, with separate app data from production.
   - **Production Stack `swipeboxd`**: use `ghcr.io/giraycoskun/swipeboxd:latest`, enable **Auto Pull**, and leave **Run Build** and **Auto Update** off. Auto Pull fetches the image during the explicit `DeployStack` request; Auto Update would deploy independently of GitHub. If GHCR is private, give the stack pull access.
2. In GitHub **Settings → Secrets and variables → Actions**, set `KOMODO_URL` to the tailnet-reachable Komodo Core HTTPS URL. Set `KOMODO_API_KEY`, `KOMODO_API_SECRET`, `TS_OAUTH_CLIENT_ID`, and `TS_AUDIENCE` as secrets. Give the Komodo service user **Execute** on the dev Build, **Write** on the dev Build and Deployment and on the production Stack (for the version tags), and access to read their updates. It does not need global admin.
3. Allow Tailscale `tag:ci` to reach only the Komodo Core port it needs. The GitHub federated credential must trust `repo:giraycoskun/swipeboxd:ref:refs/heads/dev` and the release tag refs (`repo:giraycoskun/swipeboxd:ref:refs/tags/<tag>` with the default GitHub OIDC subject). If it restricts `job_workflow_ref`, allow `.github/workflows/komodo-smoke.yml` on those refs. The manual check also needs trust on the branch you select, normally `main`.
4. Protect `main` with a required PR, review, and CI. Test dev before merging. To release, create and push a new `v*-swipeboxd.*` version tag on the intended commit **after** it is merged into `main`. The tag must point to a commit that contains this release workflow: GitHub loads workflows from the tagged commit.

The tag run publishes the version tag and `:latest` from the same multi-arch manifest. It only calls `DeployStack` if publication succeeds. There is no SSH deployment job. Keep duplicate Komodo push, webhook, or image triggers off if GitHub should be the sole production trigger.

### Test a Komodo-managed deployment

In **Test Komodo deployment**, select `dev` or `production` to check connectivity, authentication, and resource access without changing anything. The automated jobs poll `GetUpdate` until `RunBuild` or `DeployStack` finishes successfully and log the update ID. After success, they set the running-version tag on the target resources — `prod-<release tag>` on the production Stack, `dev-<package version>` on the dev Build and Deployment — replacing only the previous version badge and preserving other tags. For dev, confirm the separate automatic Deploy update in Komodo and test the Tailscale-only app; build success alone does not prove redeploy success. For production, inspect **Compose Pull** and **Compose Up**, then check `/api/version` on the production host for the release tag without the leading `v`.

## 6. Day two

- **Backups**: everything lives in `/opt/swipeboxd/data` (SQLite + the auth
  secret + the agent token). `cp` or `rsync` it somewhere off the box; SQLite
  is hot-copy-safe while the app runs.
- **Logs**: `docker compose logs -f messer-swipe`; `docker exec messer-swipe messer-swipe status --human` for a health summary.
- **Updates**: after dev verification and an approved merge, push a new release tag on `main`. If only the Komodo job failed, fix its configuration before retrying and confirm no newer release has moved `:latest`.
- **Oracle idle-reclaim**: Always Free A1 instances that idle under a tiny CPU
  threshold for 7 days *may* be reclaimed. This app is idle by design — if the
  instance matters, keep a small load or convert to Pay-As-You-Go (still free
  within the Always Free limits).
