# Moondog model gateway

This folder holds the service behind the model named **Moondog** in the app and the terminal.
It is a Cloudflare Worker at `https://moondog-api.audiofool.ai`.

A listener with an invite code can use the Moondog model without a key of their own.
The invite code is the key.
The gateway holds the upstream provider's key, picks the upstream model, and counts each code's tokens.

## What it does

- `POST /v1/chat/completions` takes an OpenAI Chat Completions request, with the invite code as the bearer key.
  It sends the request to the upstream model and names the model `moondog` in every reply.
  A request with an image goes to `UPSTREAM_VISION_MODEL` when it is set, and to the same model otherwise, so the upstream model must see images.
  A streamed request with the header `x-moondog-delivery: whole` gets the upstream's answer in one piece.
  The gateway asks the upstream without streaming, sends a comment line every 10 seconds while it waits, and then sends the answer as a few stream events.
  The app sends this header for work that nobody watches, such as rebuilding the reading and memory reflection.
  Apps from before the header get the same treatment when the request carries the tools of that work.
  A reasoning model streams one event per token, and relaying thousands of events can use up the Worker's CPU limit and cut the reply.
  The gateway drops `n`, `web_search_options` and any tool that is not a function, and holds `max_tokens` and `max_completion_tokens` to 8,192.
  The gateway sets the model and the streaming fields itself, and `UPSTREAM_EXTRA_BODY` can set or replace any other field.
  All other fields reach the upstream as they were sent.
- `POST /v1/web/search` takes `{ query, count }` and answers `{ results: [{ title, url, snippet, published_at }] }`.
- `POST /v1/web/read` takes `{ url }` and answers `{ status: "found", title, content }`, or `{ status: "unavailable" }` for a page it can't read.
  These two are the app's web search role. Each search or read counts as 20,000 tokens against the code's day and the day's total.
- `GET /v1/models` lists the one model.
- `GET /v1/invite` returns the code's name, its daily allowance and today's use.
- `/admin/invites` makes, lists, renames, notes, stops and restores codes, with the owner's key.
- `GET /admin` is the owner's page for the same work.

It refuses a request with an OpenAI-style error and one of these codes:

| Code | Status | Meaning |
| --- | --- | --- |
| `invite_invalid` | 401 | The code is not known. |
| `invite_revoked` | 401 | The owner stopped the code. |
| `beta_ended` | 403 | The test period, or this code's period, is over. |
| `daily_allowance_used` | 429 | The code used its tokens for today. |
| `beta_capacity_reached` | 429 | All testers together used today's tokens. |
| `rate_limited` | 429 | More than 20 requests in a minute. |
| `upstream_error` | 429 or 5xx | The upstream model failed; the upstream's own words are not passed on. |
| `web_unavailable` | 503 | This gateway has no web service. |
| `web_failed`, `web_unreachable` | 502 | The web service failed or did not answer. |

The allowance day turns at midnight, Beijing time.

The upstream's own token counts are what a request costs.
When a listener stops a reply, the upstream reports none, so the gateway estimates: about one token for each event it passed on, a third of the request's characters without image data, and 1,500 tokens for each image.
A request that the upstream refuses costs nothing, also when the refusal arrives with status 200.

## What it keeps

The gateway keeps the SHA-256 of each invite code, the name and note the owner gave it, and token and request counts for each code and day.
It does not keep or log any message, reply, tool call, search, or page address.
Cloudflare's invocation logs are off in `wrangler.toml`, because they hold the address of each request, and an invite link's address holds the code.
The setting covers stored logs only: `wrangler tail` and the dashboard's live log still show each address while they are open.
A request passes through to the upstream provider, which has its own retention terms.

## Settings

`wrangler.toml` holds the settings that are not secret.

| Name | Kind | Meaning |
| --- | --- | --- |
| `UPSTREAM_BASE_URL` | secret | The upstream's OpenAI-compatible base address, without `/chat/completions`. |
| `UPSTREAM_MODEL` | secret | The upstream model ID. |
| `UPSTREAM_VISION_MODEL` | secret, optional | A model for requests with an image, when the main one can't see. |
| `WEB_SEARCH_URL` | secret, optional | The search service's address; by default the upstream's `/web_search`. |
| `WEB_READ_URL` | secret, optional | The page reader's address; by default the upstream's `/reader`. |
| `WEB_API_KEY` | secret, optional | The web service's key; by default the upstream's key. |
| `WEB_SEARCH_ENGINE` | var, optional | The search engine the service is asked for; `search-prime` by default. |
| `WEB_SEARCH` | var, optional | `off` turns web search off; the app then falls back to the listener's own service. |
| `UPSTREAM_EXTRA_BODY` | var, optional | A JSON object merged into each upstream request. |
| `DAILY_TOKEN_LIMIT` | var | Tokens for one code in one day; 3,000,000 by default. |
| `GLOBAL_DAILY_TOKEN_LIMIT` | var | Tokens for all codes in one day; 40,000,000 by default. |
| `PER_MINUTE_LIMIT` | var | Requests for one code in one clock minute; 20 by default. |
| `BETA_ENDS_AT` | var, optional | An ISO date and time after which every code is refused. |
| `UPSTREAM_API_KEY` | secret | The upstream provider's key. |
| `ADMIN_TOKEN` | secret | The owner's key for `/admin/invites`. |

The upstream's address and model are secrets because this repository is public and the app never names the upstream.
To change the upstream model, run `wrangler secret put UPSTREAM_MODEL`.
The app needs no release.

The gateway counts the per-minute limit itself, in D1.
Cloudflare's rate limit binding let 37 requests through in 20 seconds against a limit of 20 when it was tried on 2026-11-14.

## Deploy

This sets up a new gateway. To put new code on the running one, see [Update](#update).

```sh
cd gateway
npx wrangler d1 create moondog-model          # put the database_id in wrangler.toml
npx wrangler d1 execute moondog-model --remote --file schema.sql
# A database made before 2026-11-21 needs the note column once:
#   npx wrangler d1 execute moondog-model --remote --command "ALTER TABLE invites ADD COLUMN note TEXT NOT NULL DEFAULT ''"
npx wrangler secret put UPSTREAM_BASE_URL
npx wrangler secret put UPSTREAM_MODEL
npx wrangler secret put UPSTREAM_API_KEY
npx wrangler secret put ADMIN_TOKEN
npx wrangler deploy
```

The route in `wrangler.toml` is the custom domain `moondog-api.audiofool.ai`.
`moondog.audiofool.ai` is the project page on GitHub Pages; the gateway does not use it.

Check a deployment before any code goes to a tester:

- `GET /` answers `{"service":"moondog-model","model":"moondog"}`.
- `GET /v1/invite` with a made-up code answers 401 with the code `invite_invalid`.
- A test code from `invite.mjs create` gets a streamed reply whose events name the model `moondog`, and `invite.mjs list` then shows its tokens for today.
- After `invite.mjs revoke`, the test code answers 401 with the code `invite_revoked`.
- From mainland China, the address answers in a usable time.

## Update

`wrangler deploy` replaces the code and the settings in `wrangler.toml` at once, for every tester.
It leaves the secrets and the data in D1 as they are.
It deletes any variable that was set only in the dashboard, such as `BETA_ENDS_AT` or `UPSTREAM_EXTRA_BODY`, so step 2 looks for those first.

1. From a clean checkout of `main`, run the tests and build without uploading:

   ```sh
   git switch main && git pull --ff-only && git status --short   # prints no changed files
   node --test gateway/tests/*.test.mjs
   cd gateway
   npx wrangler deploy --dry-run
   ```

2. Write down the version that is running, and compare its variables with `[vars]` in `wrangler.toml`:

   ```sh
   npx wrangler deployments status               # the version ID to go back to
   npx wrangler versions view <version-id>       # its variables and secret names
   ```

   Copy a variable that `wrangler.toml` lacks into `[vars]` before going on.

3. If `schema.sql` changed since that version, run its migration first. No change since 2026-11-21 needs one.

4. Deploy. Wrangler asks first when the last change came from the dashboard and the deploy would replace it. Answer no, and go back to step 2:

   ```sh
   npx wrangler deploy --message "<commit>"
   ```

5. Run the checks under [Deploy](#deploy), and one more: open an invite link with a made-up code, `/invite/md-000000000000000000000000`, wait a few minutes, and look for that address in the Worker's stored logs in the dashboard. It must not be there.

Invocation logs stored before `invocation_logs = false` was deployed stay until Cloudflare deletes them, after 7 days at most.

## Roll back

```sh
cd gateway
npx wrangler rollback <version-id> --message "<why>"
```

This puts the earlier code, variables and secrets back for every tester.
Wrangler asks first when a secret changed since that version, because the rollback brings the old value back.
Token counts and invite codes in D1 stay as they are, and every version since 2026-11-21 reads them.
The log setting belongs to the Worker and not to a version, so invocation logs stay off.
To go back, use `wrangler rollback` and not a deploy from an older checkout: before 2026-12-21, `wrangler.toml` had the invocation logs on.

## Invite codes

The owner's page is `https://moondog-api.audiofool.ai/admin`.
It asks for the `ADMIN_TOKEN` secret and keeps it in that browser until **Lock**.
It lists every code with today's use, and the owner can make codes, edit each name and note in place, and stop or restore a code.
The page itself holds no data; it reads `/admin/invites` with the key.
Keys: `/` finds a code, `n` starts new codes, `r` refreshes.

The same work runs from the terminal:

```sh
export MOONDOG_GATEWAY_ADMIN_TOKEN=...        # the ADMIN_TOKEN secret
node gateway/scripts/invite.mjs create "Name one" "Name two"
node gateway/scripts/invite.mjs list
node gateway/scripts/invite.mjs revoke 12
node gateway/scripts/invite.mjs rename 12 "New name"
node gateway/scripts/invite.mjs note 12 "Sent by WeChat on Nov 21"
```

`create` (and the page) shows each code once, with its invite link.
The gateway cannot show a code again.

## Tests

```sh
node --test gateway/tests/*.test.mjs
```
