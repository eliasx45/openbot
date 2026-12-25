# Plan 020 — Shard the hosts database

**TODO · 2026-12-24 · Base `07fce2ba5d6`**

`openbot-hosts` (`HOST_DB`) has one primary. Its peak hour was 2,476 primary queries a minute. The
gate is 11,500, so the gate is at 4.6x and the plateau of about 23,000 is at 9.3x.
This plan compares fewer queries with more databases. It changes no code. The developer must answer
the [open questions](#questions-for-the-developer) before the steps that name them.

Each number is **M** (measured, with the source) or **E** (estimated). The sources are:

- **M1**: `d1/q24.json` of the audit of 2026-12-24, 24 hours from 2026-12-23 15:00Z. The first 3 hours
  are before #38357, which cut the primary load. All per-minute numbers are 24-hour averages.
- **M2**: `queue.md` and `hosts-d1-10x-proposal.md` of the 100x operator notes. Hour or window values.
- **M3**: `d1-size-projection.md` of the same notes, 2026-12-20.
- **CF**: Cloudflare documentation, read on 2026-12-24.

## Recommendation

| Goal | Path | Hosts primary at the target, peak | Result |
| --- | --- | ---: | --- |
| 10x | Fewer queries: the objects answer, D1 is a copy or a store for writes. No shard. | ~11,400/min (E) | Passes the gate of 11,500 with no margin |
| 10x with margin | Also move the hosting fleet tables to their own D1 | ~8,100/min (E) | Passes with 30% margin |
| 100x | The two paths above, then shard by host with a directory D1 | ~81,000/min over 16 shards = ~5,000 each (E) | The shards pass. The fleet D1 and the directory need [more cuts](#fleet-and-directory-at-100x) |

Do not start with shards. With today's queries, 100x is ~248,000 primary queries a minute (E), which
is 22 databases for the primary gate alone. The audit names about 45. That derivation was not in
the audit folders or in the 100x notes. A count of all roles (~9,000/min at the peak x 100, against
22,000 for each database) gives ~41 (E). Shards before the cuts also make each user query a fan-out.

## Load today

| Measure | Value | Source |
| --- | ---: | --- |
| Primary, 24-hour average | 1,600/min | M1 |
| Replica, 24-hour average | 3,913/min | M1 |
| Rows written | 988/min | M1 |
| Primary, peak hour 2026-12-23 14:00Z, before #38357 | 2,476/min | M2 |
| Primary, 18:05-18:31Z, after #38357 | 1,644/min | M2 |
| SQL busy time at the peak, primary | 2.0% | M2 |
| Size, growth | 434 MB, 13 MB a day | M3 |
| Other primaries at their peak: main, billing, apps, sign-in | 927, 740, 658, 127/min | M2 |

No peak hour after #38357 was measured. This plan uses the old peak: peak / average = 1.55 (E). For
10x, the average must be 743/min or less, so **857/min must go**. The gate comes from a plateau on the
main D1 on 2026-11-27, not from CPU. Cloudflare does not document that limit, and the real limit
of this database is not known. The developer refused a limit load test on Cloudflare.

About 620/min (39%) of the primary count are reads that a replica could answer (E, from the per-query
primary and replica split in M1). `first-unconstrained` has no option to refuse the primary.

## Which primary queries stay necessary

Paths without a folder are in [`apps/auth-api/src/server/`](../apps/auth-api/src/server/).

| Group | Primary/min (M1) | Who can answer after the objects | Stays |
| --- | ---: | --- | ---: |
| Split state, `d1-split-route.ts`, `host-d1.ts` | 189 | A longer settled cache (step 1), or nothing after the close | ~0-50 |
| Host list with transfers, `remote-control-plane.ts:508` | 183 | `AccountLive` list copy on all paths | ~0 |
| Credits access list, `credit-service.ts:197` | 98 | The same list in `AccountLive` | ~0 |
| Reads by host: members `:2977`, homes `:841`, `:7281`, owner `credit-grants.ts:17`, credits `credit-media-service.ts:485`, live members `host-live.ts:17`, reachable `d1-auth-repository.ts:1747`, payer `billing-entitlement.ts:58`, small checks | 362 | `HostState`, with the added columns below | ~0 |
| Registration read and read-back, `:945`, `:970` | 67 | `HostState` for a registration that changes nothing (46 of 82/min, M2) | ~32 |
| Truth snapshot of a host batch, `host-truth.ts:127` | 68 | Nothing: it fills the object from D1 | 68 |
| Fleet: activity `hosted-server-service.ts:1474`, `hosted-server-service.ts:1560`, pool machines `hosted-server-service.ts:1816`, `hosted-server-service.ts:1832`, server rows | 212 | Nothing. Its own D1 | 212 |
| Routes: Slack `:5354`, webhook `:5364`, Telegram, their lists | 76 | Nothing. A directory D1 at 100x | 76 |
| Invites list `:2938` | 33 | Nothing | 33 |
| Signal home and ingress writes `:7648` | 61 | Nothing: D1 is the store | 61 |
| Session copy `host-truth-outbox.ts` and events `host_auth_events` | ~61 | Nothing | 61 |
| All other rows (each below 17/min) | ~190 | Not examined one by one | ~190 |

In the table, `:line` alone means `remote-control-plane.ts`.

- The four object groups, with the no-change registration, are ~867/min. ~733/min stay on average and
  ~1,136/min at the peak (E). The target is 1,150.
- With the fleet tables out: ~521/min on average and ~807/min at the peak (E).
- The cuts are upper bounds. A cold object, a stale mark or a failed sync still reads D1.

**What `HostState` does not have.** `truth_host`, `truth_membership` and `truth_session`
([`host-truth-object.ts:181`](../apps/auth-api/src/server/host-truth-object.ts)) have the owner, the
credential, `signal_home`, roles and sessions. They do not have `ingress_signal_home`,
`signal_home_failed`, `signal_home_failed_at`, the member `created_at`, or the hosting summary (plan, owner,
desired state) that the payer read needs. Step 2 adds them to the snapshot and to the sync.

**What `AccountLive` does not have.** The [list copy](../docs/architecture/account-live.md#host-list-copy)
is in memory for at most 120 s. The browser HTTP list and the socket `hosts-request`
(`account-live-object.ts`, `#hostsReply`) do not use it. The credits list does not use it.
[Session truth](../docs/architecture/session-truth.md) and
[HostState](../docs/architecture/host-state-durable-object.md) own these changes.
A read must not write to object storage ([`apps/auth-api/AGENTS.md`](../apps/auth-api/AGENTS.md)).

**D1 stays the source for writes.** `acceptInvite`, `joinByCompanySignIn`, `changeMembership` and
`registerHost` decide in one D1 batch with conditional SQL. Do not move those decisions to objects here.

### Cost of the two paths

| | Fewer queries | 16 shards today |
| --- | --- | --- |
| D1 rows | Less | The same rows, plus the directory rows |
| Object requests | About +870/min = 1.25M a day, about $6 a month (E, $0.15 a million) | None at first |
| Object duration | Not known. `HostState` went from 142,000 to 1,014,000 GB-s a day on 2026-12-23 (M, `trend.txt`). Another item owns the cause. Close that first | None |
| Database fee | None: 100,000 databases are included (CF) | None |
| Work | 4 PRs on existing engines | About 12 PRs, a new router and a new operator path |
| Rollback | One entry in `TRUTH_ADD_BACK_CUTS` for each cut | Reverse copy for each shard |

## Design for 100x

Four kinds of store. `HostState` and `AccountLive` stay as they are.

1. **Host shards** `openbot-hosts-00` to `-15`: all rows of one host.
2. **Directory** `openbot-host-directory`: small lookup rows and the global unique keys.
3. **Fleet** `openbot-hosting`: machines, offers, hosted servers, deliveries.
4. **`AccountLive`**: the user index, rebuilt from the directory.

**Placement.** The shard key is `host_id`. A host ID can come from a client
(`/^[A-Za-z0-9:_-]{1,128}$/`), so do not use its characters. Use 256 logical buckets:
`bucket = first byte of SHA-256(host_id)`. A map gives the database of each bucket. A shard move moves
buckets, and no host changes its bucket. SQLite has no hash function, so each shard has a table
`host_placement(host_id PRIMARY KEY, bucket)`. The copy, fence and verify SQL joins it.

**Count.** 16 shards (E). Queries need 8. Size needs more: the stock at 100x is ~43 GB and the growth
is 1.3 GB a day (E, M3 x 100). 16 shards hold 2.7 GB each and grow 81 MB a day, so they reach 6 GB in
~40 days. Thus find and prune the table that grows before a shard (step 5). `auth-data-retention.ts:56`
already prunes ended sessions; the growing table was not identified.

### Fleet and directory at 100x

These two are not sharded, so each must pass the gate alone. Today's fleet load x 100 is ~33,000/min at the
peak and the route lookups are ~12,000/min (E). Both fail. Before 100x:

- Fleet: 95 of the 212/min are activity and `seen_at` updates (M1). `HostState` can keep them and copy
  them in batches, as it does for sessions. The rest needs a replica, or 2-3 databases by `server_id`.
- Directory: a short cache for each data center in front of the route and user lookups. A route change
  must then wait for the cache time. The load of the user index is not known: step 9 measures it.

### Shard key for each table

| Table | Home | Key |
| --- | --- | --- |
| `remote_hosts`, `remote_memberships`, `remote_invites`, `remote_owner_transfers`, `remote_host_key_handovers` | Host shard | `host_id` |
| `remote_sessions`, `mobile_connect_links` | Host shard | `host_id` |
| `company_sign_in_connections`, `company_sign_in_users` | Host shard | `host_id` |
| `server_member_limits` | Host shard | `server_id` = host ID |
| `host_auth_events`, `host_apps_changes` | Host shard | `host_id`: they are in the same batch as the host rows |
| `host_truth_sweep`, `host_account_revoke_sweep`, `host_d1_*` | One in each shard | — |
| `company_sign_in_domains` | Directory | `domain` |
| `slack_workspace_routes`, `discord_guild_routes`, `telegram_chat_routes`, `telegram_link_codes`, `webhook_routes` | Directory | team, guild, bot and chat, code, route |
| `hosted_servers`, `operator_hosts`, `custom_server_offers`, `hosting_webhook_deliveries`, `hosted_server_archives`, `hosted_pool_refill_lease` | Fleet | `server_id`, `host_id`; not sharded |

New directory rows: `host_owner(host_id, owner_user_id)`, `user_host(user_id, host_id, role)`,
`host_token(kind, hash, host_id, expires_at)`, `pending_transfer(to_email, transfer_id, host_id)` and
`session_host(session_id, host_id)` only if the session ID cannot carry its host.

**Unique keys.** A shard cannot enforce a key over all shards. The directory does it, and the row is
reserved there before the shard batch: machine token hash, invite token hash, SCIM token hash, domain, team,
guild, bot and chat, route ID. The fleet D1 enforces claim hash, delivery host, operator host, owner and
idempotency key, and subscription ID. A random ID (`transfer_id`, `membership_id`) needs no check.

**Two databases, no common transaction.** Write order: reserve in the directory (`pending`), commit the
shard batch, confirm in the directory. A cron deletes a `pending` row with no shard row. For a removal,
the shard goes first. A directory row is only a pointer: the shard always decides access. A lost
pointer hides a host until the repair; an old pointer gives no access. An outbox in the shard
(the pattern of `host_apps_changes`) repairs both.

### Queries that cross shards

These statements have no `host_id` in the request. "User index" is `user_host` in the directory, with
`AccountLive` in front of it. Files are in `apps/auth-api/src/server/`.

| Query | File and line | How it works with shards |
| --- | --- | --- |
| Host list, credits list, member hosts | `remote-control-plane.ts:508`, `:1100`; `credit-service.ts:70`, `:197` | User index gives host IDs and buckets. One batch for each shard, at most 6 at a time (CF: 6 connections). A shard that fails gives a partial list error, never a short list |
| Transfers by email | `remote-control-plane.ts:282`, `:318`, `:364`, `:3771` | `pending_transfer`, then the shard |
| Seats over all hosts of an owner | `remote-control-plane.ts:443`, `:4956` | Counter row for the owner in the directory; the limit check and reservation are there. This check is about money: see step 9 |
| End all sessions of a user | `remote-control-plane.ts:4434`, `:8396` | User index, then one write for each shard through the outbox |
| Session with user, session candidates | `remote-control-plane.ts:249`, `:4713` | New session IDs carry the bucket. Old IDs: user index, then fan-out until they expire |
| Signal homes of many hosts | `remote-control-plane.ts:4640` | Group by bucket, or `HostState` |
| Invite by token | `remote-control-plane.ts:3122`, `:3197` | `host_token` |
| Transfer by ID | `remote-control-plane.ts:3812` | `pending_transfer` |
| Slack, Discord, Telegram, webhook | `remote-control-plane.ts:5354`-`:5366`, `:5393`-`:5527`, `:5633`-`:5910`, `:6376`-`:6412`; `slack-app.ts:189`; `discord-app.ts:170` | Directory tables. The owner check of `:5364` and `:5393` needs `host_owner` |
| Company domain, SCIM token | `company-sign-in.ts:272`, `:449`, `:571`, `:806`, `:968` | Directory, then the shard |
| Mobile links | `d1-auth-repository.ts:1371`, `:1440`, `:1529`, `:1589`, `:1647` | `host_token` for a hash; user index for the user queries |
| Links by desktop session | `auth-data-retention.ts:177` | Fan-out in the hourly cron |
| User lookups at sign-out and deletion | `d1-auth-repository.ts:1472`, `:1494`, `:1568`, `:1931`, `:1951`; `account-deletion.ts:24`; `account-deletion-runtime.ts:20` | User index. Deletion must also fan out to all shards once, so that a lost index row cannot leave data |
| Licenses, credits | `license-service.ts:1190`, `:1195`; `credit-activity.ts:51`; `credit-spending.ts:166`, `:312` | `host_owner` |
| Billing and offers | `billing-entitlement.ts:188`, `:285`; `billing-service.ts:207`, `:225`, `:1334`, `:1371`, `:1662`, `:1859`, `:1914`; `custom-server-offers.ts:131`; `custom-server-ready-email.ts:59` | Fleet D1 for hosting rows; `host_owner` for the owner |
| Push and activity | `auth-event-push.ts:142`, `:160`, `:173`; `account-activity.ts:42` | User index |
| Hosted servers of an owner, claim | `hosted-server-service.ts:634`, `:719`, `:1583` | Fleet D1 only |
| Fleet cron and pool scripts | `hosted-server-service.ts:2038`; `contabo-pool-refill.ts:38`; `hosted-pool-snapshot.ts:82`; `scripts/hosting/leaseweb-pool.ts:176` | Fleet D1 only |
| Truth sweep | `host-truth.ts:150` | One cursor in each shard |
| Session copy of many hosts | `host-truth-outbox.ts` | The sink groups its batch by shard |

**Joins that the fleet move cuts.** The host list reads plan, machine, configuration and storage tier of
`hosted_servers` (`remote-control-plane.ts:1032`-`:1038`, offers at `:1099`). Registration joins the
reserved server (`:950`). `BILLED_SERVER_SQL` (`:273`) is a condition inside deciding writes.
`server-usage.ts:75`, `hosted-site-server.ts:66`, `:311` and `billing-entitlement.ts:61`, `:344` also
join it. Thus the host row needs a summary (`hosting_plan`, `hosting_state`, `hosting_machine`,
`hosting_configuration`, `hosting_tier`, `billed`). The fleet D1 writes it through an outbox. The
`billed` guard must be set before a payment starts, because an old value could permit a deletion or
transfer of a paid server.

## Move of live data

The engine exists: [`d1-split-copy.ts`](../apps/auth-api/src/server/d1-split-copy.ts),
[`d1-split-route.ts`](../apps/auth-api/src/server/d1-split-route.ts),
[`d1-split-verify.ts`](../apps/auth-api/src/server/d1-split-verify.ts) and
[host-d1.md](../docs/architecture/host-d1.md). It did the move from main on 2026-12-20. It has one
source, one target and whole tables. A shard move needs 4 additions:

1. A row filter (`bucket IN (…)`) in the copy, wipe, compare and verify. The wipe must never touch a
   bucket that is not in the move.
2. A fence for each bucket. Today `closed` closes a whole table.
3. A router that gets the host ID from the caller. Today `routedD1Split` sends the whole statement to
   one of two databases, and the SQL text does not name the host. A call with no host ID must fail in a
   test, not go to a default shard.
4. State for each move, not one row `id = 1`.

| Step of one move | Data safety check | Way back |
| --- | --- | --- |
| Copy: triggers capture row keys, backfill by page (400-2,000 rows a minute, M2) | The source stays the truth. An overflow above 250,000 changes stops the capture and starts again | Set the mode to `off`; the target is a copy |
| Verify: count, total row length and sums for each table and bucket | 0 differences in 24 h of compare. The report must show samples > 0: the first compares in the last split read 0 | Same |
| Switch: fence the bucket, drain to 0, verify, flip the map under the lease, open the target | Writes to that bucket retry on `host_d1_moved`. Limit 60 s, then the source opens again and the move holds | Automatic on each failure |
| After the switch: the target writes the reverse list | The reverse list has only keys. The source is stale until a rollback | Drain the list to the source, wait for the cached map, fence, verify, flip back |
| Delete the source rows | **Not reversible after 30 days.** Needs a named developer decision for each table group | Time Travel for 30 days |

Move 1 bucket first, then 15, then 240. First rehearse on the test database with a copy that has
production size and synthetic rows. The incident on 2026-12-20 gave the rules: the cutover must finish in
one cron run or open the source; parents and unique-blocking rows must be in the reverse batch (#35394).

Released clients send one opaque header, `X-OpenBot-Host-D1-Bookmark`. Put the shard name in its value.
A value with no name, or with another shard, must use the primary. A list over many shards must not return
one bookmark as if it covers all. The clients do not change. `truth_source` in `HostState` must name the shard.

## Limits, CI and operations

| Item | Fact (CF, unless another source is named) | Effect |
| --- | --- | --- |
| Bindings | About 5,000 for one Worker (1 MB of metadata) | 16 or 45 D1 bindings fit |
| Variables | 128 text variables and secrets, 5 KB each. A D1 binding does not count | The "128" of the audit is only for variables. Production uses 122-128 (M, operator note). Use one variable for all shards, never one mode for each |
| Databases | 100,000 included for an account, then $0.10 each a month | No limit here |
| Size | 10 GB for one database, cannot be raised; 1 TB for an account | Alarm at 6 GB, move buckets at 7 GB |
| Batch | 30 s for a full batch; 6 connections at a time for one invocation | Fan-out in groups of 6 |
| Time Travel | 30 days. Restore is in place, cancels queries, 10 restores in 10 minutes | One shard can go back alone |

**Restore of one shard.** The other shards, the directory and the objects are then newer. Close the
fences of the shard, restore it, mark its hosts stale in `HostState`, run the truth sweep, run the
directory repair, compare, then open. Ended sessions can come back: end all sessions of these hosts, and
apply the account revokes since the target again. [The runbook](../docs/runbooks/truth-object-restore.md)
has sections for billing, apps and sign-in. Step 0 adds the hosts section.

**Migrations.** CI applies each database in its own step before the Worker deploy
([`ci.yml:1212`](../.github/workflows/ci.yml)). For shards, use one script that reads the shard list,
applies `migrations-hosts` to each, can run again, and stops the deploy at the first failure. The old
Worker then works with a mix of schemas, so each migration must be additive. A released migration does not
change. Each shard also needs a binding in the 3 blocks of
[`wrangler.jsonc`](../apps/auth-api/wrangler.jsonc) and in the objects Worker.

**Schema parity.** No check compares the account databases today (searched `apps/auth-api`, `scripts`
and `docs/development-checks.md`). Add one: the same `d1_migrations` list and the same hash of
`sqlite_master` in each shard, after the migrations and before the deploy.

**Operator queries and analytics.** A read-only script sends one indexed `SELECT` to each shard, one at a
time, and adds the results. It replaces direct `wrangler d1 execute openbot-hosts` in the pool scripts.
Cloudflare analytics are for each database ID: the dashboards and alarms must read the shard list. The admin
pages with global counts use the directory or a daily rollup, not a fan-out for each page view.

## Closing the old splits

Billing, apps and hosts can still switch back to main. Close means: remove the reverse triggers, the
fences, the state reads and the stale tables in main. The developer decided on 2026-12-24 to wait: the
splits stay reversible for now.

| | Effect |
| --- | --- |
| Saves | On hosts: the state read (189 primary and 851 replica a minute, M1) and the writes of the reverse list. On main: the stale host, billing and apps tables. Main is 1,665 MB and would be 16.7 GB at 10x, above the 10 GB limit (M3, E) |
| Money | The notes estimate $7,000-9,000 a month at 100x for the host reverse copy. That is from before #38467, which cut those writes. Not confirmed after it |
| Removes | The switch back to main, and later the capture and fence code for these 3 splits. The engine stays for shard moves |
| Risk | After the close, there is no switch back to main |
| Risk of no close | The way back gets worse each day. Main has no host writes since 2026-12-20; the reverse list holds only keys and grows. The billing notes say a rollback after some weeks takes hours. Its size is not measured |

When the splits are closed, use two steps. **A:** stop the reverse list and the state read, keep the tables in main
for 30 days. **B:** drop the tables with a migration. Step A already ends the rollback without data loss,
because new writes are not listed. A later return then needs a full copy to main. Step B cannot be undone after Time Travel ends.

## Steps

One Worker deploy in 30 minutes. Each gate uses the same hours before and after. "Cut" means one new entry
in `TRUTH_ADD_BACK_CUTS`; the rollback is to remove it and deploy.

### Part 1: 10x, no shard

| Step | Content | Effort | Risk | Gate | Rollback |
| --- | --- | --- | --- | --- | --- |
| 0 | Measure the peak hour after #38357. Add the hosts section to the restore runbook and drill it on test | S | Low | Peak and ratio in this plan; drill report | None needed |
| 1 | Settled state cache 60 s to 240 s in `host-d1.ts` and `d1-split-route.ts`. The lease of 5 minutes in `d1-split-copy.ts` must grow, because a rollback waits for this time | S | Medium: a rollback takes 3 minutes more | State read -50% or more (E, up to -75%); `test:host-d1-fence`, `test:host-d1-dual-write` pass | Revert |
| 2a | `HostState`: add the missing columns to the snapshot, schema and sync. No reader | M | Low | Compare 24 h: 0 differences | Revert; extra columns stay |
| 2b | By-host reads from `HostState`, one cut for each group: homes, members, owner and payer, credits | M | Medium: access and money reads. No answer: the primary, as today | -300/min primary (E); 5xx and 401 rates do not change; object GB-s +10% at most | Remove the cut |
| 3 | `AccountLive` list for the browser list, the socket list and the credits list | M | Medium: an old list for at most 120 s, only for display. A spend still checks the owner | -240/min primary (E); `test:host-list-copy`, `test:account-live` pass | Remove the cut |
| 4 | A registration that changes nothing answers from `HostState` | M | Medium: credential path. Each difference goes to D1 | -30/min (E); 201 and 409 counts do not change | Remove the cut |
| 5 | Find the table that grows 13 MB a day; add retention for bookkeeping rows only | S | Low, if it has no user data. Else ask | Growth below 5 MB a day | Revert; deleted rows only from Time Travel |

**Stop here if the peak is below 900/min.** That is 10x with 20% margin. Steps 1-4 can give ~1,136, so
part 2 is probably necessary.

### Part 2: margin, fleet D1

| Step | Content | Effort | Risk | Gate | Rollback |
| --- | --- | --- | --- | --- | --- |
| 6 | Hosting summary on the host row, with an outbox. Move the joins to it | L | High: money and server deletion | Compare 7 days, 0 differences in `billed` | Read the joins again |
| 7 | `openbot-hosting` with the 6 fleet tables, by the current engine (whole tables, one source, one target) | L | High: about 127 references in `hosted-server-service.ts` | Hosts primary peak below 900/min; create, claim, restart and end pass on a `pool-test` machine | Reverse copy to `HOST_DB` |

The engine keeps one capture on a source table. Hosts already has the reverse triggers to main on the same
tables. So the fleet move needs the close of the hosts split first, or a second, independent set of triggers.

### Part 3: shards

| Step | Content | Effort | Risk | Gate | Rollback |
| --- | --- | --- | --- | --- | --- |
| 8 | Router with a required host ID, still with 1 shard. Lint or test that finds a statement with no host | L | Medium | Same queries and errors as before | Revert |
| 9 | Directory D1 in shadow: user index, tokens, routes, owner seats | L | High: seats and invites | 7 days, 0 differences; repair finds 0 lost rows | Stop the shadow writes |
| 10 | Read the directory for each query of the cross-shard table, one cut for each row | L | High | 5xx does not change; list p95 +20 ms at most | Remove the cut |
| 11 | Global unique keys go to the directory | M | High: two hosts could claim one domain | Race test with 2 writers | Keep the old index until the first move |
| 12 | Bucket filter, bucket fence and move state in the engine | L | High: user data | New cases in `test:host-d1-fence`: failure at each stage, no lost row | Revert, no move started |
| 13 | CI script for all shards, parity check, operator script, alarms | M | Low | Test environment with 2 shards | Revert |
| 14 | Restore drill of one shard on test | M | Low | Written time and result | None needed |
| 15 | Move 1 bucket, wait 7 days, then 15, then the rest to 2, 4, 8 and 16 databases | L | High | 0 differences; each primary below 5,750/min (50% of the gate) | Reverse copy of the bucket |
| 16 | Delete the moved source rows | M | **Not reversible** | A named developer decision and a tested restore | Time Travel, 30 days |

### What starts each part

| Part | Start when one is true |
| --- | --- |
| 1 | Now. The peak is above 1,150/min, so 10x fails |
| 2 | After part 1 the peak is above 900/min, or hosts primary passes 5,750/min on 3 days |
| 3, build (8-14) | Hosts primary passes 5,750/min at the peak after parts 1 and 2 (about 7x today's load, E), or the size passes 4 GB |
| 3, move (15) | The peak passes 8,000/min on 3 days, or the size passes 6 GB, or D1 error 7429 is above 0 with a normal SQL time |

Part 3 needs about 2-3 months of calendar time with the compare windows (E). At a growth of more than 2x in
that time, start the build at 4,000/min.

## Questions for the developer

1. **Close the splits of billing, apps and hosts?** Decided on 2026-12-24: wait. To close them saves the state
   reads and is the clean base for the fleet move, but it ends the switch back to main. Ask again before part 2.
2. **Fleet D1** (part 2): start after part 1, or accept 10x with almost no margin?
3. **Deletion of source rows** (step 16) and of main tables (step B): a separate decision for each.

## Not confirmed

- The derivation of "about 45 databases". Looked in the audit folders and the 100x notes.
- The primary limit of one D1. The number comes from one plateau on the main D1.
- The peak after #38357, the size of the reverse list, and the table that causes the growth.
- The object duration after steps 2-4.
- The per-row query groups come from one 24-hour window. The ~190/min of small rows were not traced.
- The cross-shard table comes from a search for host tables in `apps/auth-api/src/server`. Step 8 must
  find the rest: the router refuses a statement with no host ID.
