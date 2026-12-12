# Bank transaction sync (Enable Banking)

Imports **Bank Norwegian** transactions into Headroom's `dailyTransactions`
ledger via the [Enable Banking](https://enablebanking.com) PSD2 API (free
own-accounts tier). Fully in-app: link, re-link, and sync from **Settings**.

The engine is `server/bank.js` (self-contained CommonJS, ships in the Docker
image). It exposes:

| Route | Purpose |
|-------|---------|
| `GET /api/bank/status` | linked? key installed/encrypted? consent days left? |
| `POST /api/bank/key` | upload the app's private key (write-only, validated + verified) |
| `POST /api/bank/link` | start BankID → returns the redirect url |
| `GET /api/bank/callback` | BankID lands here → saves session → back to Settings |
| `POST /api/bank/sync` | fetch new transactions, merge into the blob |

Mapping + dedup-merge are unit-tested in `src/lib/bank.test.ts`.

## Setup — all in the app, no env vars required

1. **Enable Banking app** (Production, Active) with your account linked.
2. **Register the HTTPS callback** on that app:
   `https://<your-host>/api/bank/callback` (e.g. `https://headroom.local.bigd.no/api/bank/callback`).
3. In **Settings → Bank sync**:
   - Paste that same **Callback URL** (prefilled with your origin) and **Save**.
   - **Upload** the private key (`.pem`). It's validated, verified against Enable
     Banking, stored `chmod 600`, and **encrypted at rest** — never readable back
     out via the API.
   - **Connect Bank Norwegian** → BankID.

### Headroom on plain http (Docker on localhost)

Enable Banking and Headroom both need an `https://` callback, but a default
Docker install serves `http://localhost:8080`. Register
`https://localhost:8080/api/bank/callback` anyway. After BankID the browser goes
to that https address and shows an error page, because Headroom does not answer
on https. That is expected: the bank's answer (`code` and `state`) is in the
address bar. Copy the full address, open **Settings → Bank sync**, paste it into
**Finish linking** and click **Finish**. Headroom passes it to
`/api/bank/callback` on the http origin and completes the link. The box shows
for one hour after a link is started. The code is useless without the app's
private key, which never leaves the server.

### Desktop app

Register `https://mortennordbye.github.io/headroom/bank-return.html` (Settings fills it in). After BankID that
page opens the app over `headroom://`, whatever port the app runs on. See
[`desktop/README.md`](../../desktop/README.md#bank-linking).

### Key encryption

The stored key is always AES-256-GCM encrypted. By default the app manages its
own key (`$DATA_DIR/eb-master.key`, `chmod 600`) — zero config, but since it sits
in the same volume it guards against the key file leaking *in isolation*, not a
full-volume breach. For stronger protection set **`EB_KEY_SECRET`** (env / mounted
secret, kept *outside* the data) — then a leaked volume is useless without it.
Losing that secret means re-uploading the key.

### Env configuration

- `EB_APP_ID` — application id (register your own app on enablebanking.com;
  there is no code default). Overrides the in-app Settings value when present.
- `EB_REDIRECT` — callback URL; overrides the in-app setting when present.
- `EB_KEY_SECRET` — at-rest encryption secret (see above).
- `EB_KEY_PATH` — where the key is stored (default `$DATA_DIR/eb-key.pem`).

## Use

- **Settings → Bank sync** → **Connect Bank Norwegian** → BankID → you're back
  on Settings, linked.
- **Sync now** pulls new transactions immediately.
- Consent lasts ~90 days; when it lapses the card shows **Re-link** — one click.

## Daily automatic sync (cron)

Hit the sync endpoint on a schedule (server holds the session; no BankID needed
until consent expires). The request must send an `X-Headroom-Source` header,
which stops other web pages from starting a sync:

```cron
0 3 * * *  curl -fsS -X POST -H 'X-Headroom-Source: cron' http://localhost:8080/api/bank/sync >> /var/log/eb-sync.log 2>&1
```

## Notes

- Imported rows have ids prefixed `eb-`; manual rows are never touched.
- `POST /api/data` re-adds any `eb-` rows a stale client tab drops (anti-clobber,
  `server/index.js`).
- `out/` here is a leftover dump from the earlier CLI prototype (gitignored, real
  data) — safe to delete.
