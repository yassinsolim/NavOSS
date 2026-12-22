# Request limits and host hardening

## Per-network request limits

`apps/api/src/request-limits.ts` limits the public endpoints that cost money or capacity. A network
is an IPv4 /24 or an IPv6 /48 (`networkBucket`), so rotating addresses inside one allocation does
not help. Set a limit in `infra/compose/.env`; blank or unset keeps the default, and anything other
than a whole number from 1 to 9999999 stops the API from starting.

| Setting                              | Default | Applies to                                                       |
| ------------------------------------ | ------- | ---------------------------------------------------------------- |
| `SEARCHES_PER_NETWORK_PER_MINUTE`    | 300     | `POST /v1/search`                                                |
| `SEARCHES_CONCURRENT_PER_NETWORK`    | 16      | `POST /v1/search`                                                |
| `ROUTES_PER_NETWORK_PER_MINUTE`      | 240     | `POST /v1/routes` and `/v2/routes` together                      |
| `ROUTES_CONCURRENT_PER_NETWORK`      | 12      | `POST /v1/routes` and `/v2/routes` together                      |
| `GOOGLE_GRANTS_PER_NETWORK_PER_DAY`  | 80      | `POST /v1/google-place-query-grants`                             |
| `GOOGLE_GRANTS_PER_DAY`              | 250     | `POST /v1/google-place-query-grants`, all networks together      |
| `CONTRIBUTIONS_PER_NETWORK_PER_HOUR` | 20      | `POST /v1/contributions`, on top of 10 per address and 500 total |

- A refused request gets `429`, `code: "rate_limited"` and `retry-after`. It never reaches the search
  database, the router or the monthly Google counter.
- Counts live in the API process. They reset on a restart and are not shared, so running a second
  API process would double every limit.
- Requests that do not come through Cloudflare carry no client address and share one network: the
  proxy's. Keep that in mind when running checks from the host.
- The daily Google limit keeps one burst from using up the month (31 × 250 is below 8,000). The cost
  is that four or more abusive networks can switch Google details off for everyone for up to a day.
  Raise the limit if normal use reaches it.

### Google grants are not attested

No shipped app sends an App Attest assertion with a grant request, and no attested grant operation
exists in the contracts. A server switch that required one would refuse every app, so there is none.
Attesting grants needs a new contract operation and an app release first; the server can require it
only once older builds are gone.

## Containers

`infra/compose/compose.yaml` gives every service `no-new-privileges` and a `pids_limit`, and drops
capabilities. Two services start as root and keep some:

- `reports-db` keeps only what its entrypoint needs to own the data directory and switch user.
- `nominatim` drops only `MKNOD`, `NET_RAW` and `SETFCAP`; its start script manages users and a
  PostgreSQL service.

These limits have been checked with `docker compose config`, not in a running stack. On the first
deployment, recreate one service at a time, `reports-db` last and after a backup, and check that it
becomes healthy before continuing:

```sh
docker compose up -d --no-build --no-deps --wait nominatim
docker stats --no-stream --format '{{.Name}} {{.PIDs}}'
```

If a service does not start, remove its `cap_drop`, `cap_add` or `pids_limit` lines and recreate it.
None of them changes stored data.

## Host logs

`infra/host/{ufw,btmp,wtmp}.logrotate` keep firewall and login logs for seven days, like
`rsyslog.logrotate`. Install them over Ubuntu's files of the same name; a log listed in two files
makes logrotate fail:

```sh
for log in ufw btmp wtmp; do
  sudo install -m 0644 "infra/host/$log.logrotate" "/etc/logrotate.d/$log"
done
sudo logrotate --debug /etc/logrotate.conf
```
