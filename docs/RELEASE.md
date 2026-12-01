# Super Lan-Cache 0.1.6

This maintenance update fixes inventory totals, shutdown races and built-in DNS error handling. Existing cache files, saved settings, optional passwords and Super Pi Hole pairing are retained when the existing storage mounts are preserved.

- Resident totals stay accurate when a cached file changes size and content group together. On the first startup from the affected older build, the manager repairs stored totals from its SQLite inventory; it does not walk or delete the cache files for this repair.
- Shutdown waits for an in-progress HTTPS log import, cleanup and telemetry refresh before closing the database.
- Built-in DNS serializes configuration changes, waits for startup during shutdown, reports malformed configuration visibly and recovers when valid configuration is restored. Port-conflict and error states keep a current heartbeat instead of appearing as an unavailable sidecar after 30 seconds.
- Invalid DNS configuration revisions are rejected. Built-in DNS remains optional and defaults to disabled; leave it disabled when Super Pi Hole or another resolver owns port 53.
- The regression suite now uses current HTTPS timestamps and workspace-local fixtures, with Windows-compatible canonical path validation.
- Repeatable management and file-function benchmarks are available through `npm run bench` and `npm run bench:files`. They use isolated local fixtures and do not touch configured production storage.
- **Settings → Bypass game cache** streams new HTTP game downloads from their publishers without reading or filling the cache. It takes effect through a graceful NGINX reload, persists across restarts, and leaves stored files available when caching resumes. Clients keep using their existing DNS configuration.

The release workflow runs the regression tests, fixture indexing/deletion, a complete container build and an isolated Docker smoke test. Container validation covers real HTTP MISS/HIT transfers, bypass for full and range requests, reuse of the cache after resuming, inventory, NGINX settings and restart persistence, verified cache deletion/refetch, and real dnsmasq exact/wildcard routing and independent forwarding over UDP and TCP. DNS test containers use a private CI network and do not bind the host's DNS port.

## Upgrade an existing installation

Download the attached `super-lan-cache-truenas.yaml`, retain the existing app name, server IP, cache/log/manager paths and settings, then apply it through the existing app's Edit screen. Both services must use the image digest from this release. The first startup may take longer while inventory totals are repaired. See the [in-place upgrade checklist](https://github.com/HDR-Performance/super-lan-cache/blob/main/docs/TRUENAS.md#upgrade-an-existing-super-lan-cache-app).

## Fresh install

Create the three datasets, set the LAN IP and storage paths in the attached YAML, then install it through TrueNAS Install via YAML. Open the app's Web UI; a fresh installation has no password. Choose built-in DNS, your existing resolver, or optional Super Pi Hole pairing under Services & DNS. See the [fresh-install guide](https://github.com/HDR-Performance/super-lan-cache/blob/main/docs/TRUENAS.md#fresh-truenas-install).

The installer pins the tested immutable container digest. `SHA256SUMS.txt` verifies the installer, image-digest file and both icon assets by their downloaded filenames. This is a testing prerelease for TrueNAS 25.10 x86-64 and Docker Compose. Local benchmarks do not establish NAS disk or 10 Gb/s network throughput. No Community catalog acceptance is claimed.
