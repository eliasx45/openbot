# Account deletion

A user deletes their account in Settings > Profile, on the desktop app and the web client
(`AccountDeletionRow` in `packages/ui/src/features/settings/`). The mobile app does not have it yet.

## Rules

- The user cannot schedule a deletion while the account pays for something: an open plan
  subscription, an open license, a hosted server that is not deleted, or a paid custom server offer
  on a server that the user owns (`ACCOUNT_DELETION_PAID_PLANS_SQL`). The user ends the plan in
  Billing and waits for the paid period to end.
- The user cannot schedule a deletion while they own a server that has other active members
  (`ACCOUNT_DELETION_SHARED_SERVERS_SQL`). The user removes the members or deletes the server first.
- A deletion is never immediate. Scheduling sets `users.deletion_scheduled_at` to 30 days later
  (`ACCOUNT_DELETION_DELAY_DAYS`). The user can cancel it until the job starts to delete the
  account. While the job holds the lease, a cancel changes nothing.
- The dialog shows what OpenBot deletes and keeps. The user confirms with a 2 second hold.

## Routes

`/v1/me/deletion` (bearer) and `/api/browser/v1/me/deletion` (web session):

| Method | Action |
| --- | --- |
| `GET` | Status: `{ scheduledAt, blockers: { paidPlans, sharedServers } }` |
| `POST` | Schedule. With a blocker, nothing changes and `scheduledAt` stays `null`. |
| `DELETE` | Cancel. |

The desktop calls the bearer route from main (`CentralAuthManager.accountDeletion`, IPC
`auth:get-account-deletion`, `auth:schedule-account-deletion`, `auth:cancel-account-deletion`).

## Scheduled job

The 5 minute cron runs `tickAccountDeletion`. It takes at most 20 due accounts
(`users_deletion_scheduled` index) and leases each one for 10 minutes, so two runs do not delete the
same account. Each lease adds 1 to `users.deletion_attempts`. When a blocker appeared after
scheduling, it cancels the deletion. Otherwise it:

1. Removes each server that the user owns, as Remove server in the app does: the `remote_hosts` row
   stays with its name, and loses its members, invites, chat routes and machine token. Then it leaves
   each other server (`changeMembership` with `revoke`), which also revokes the open invites that the
   user made there.
2. Ends the user's Signal sessions.
3. Deletes the agent templates that the user shared (`AgentTemplates.removeAllOf`), also the
   unpublished ones: first the pictures in R2, then the rows, so their links stop working. One run
   deletes at most 25 templates. When more are left, the job frees the lease, gives the attempt back
   and continues in the next run. When an R2 delete fails, the attempt fails, the rows stay and the
   job tries again.
4. Deletes the avatar from R2. When the delete fails, the attempt fails and the job tries again.
5. Closes the account (`D1AuthRepository.closeAccount`): revokes sign-in, watch and mobile connect
   sessions, deletes the rows below, stops the pending billing analytics events and clears their
   profile reference (as the `users` delete triggers do), and makes the `users` row a tombstone. The
   rows that it deletes are the company sign-in identities and users, the activity days, the
   sign-up source (`account_attribution`), the invite code and the invite links in both directions
   (`referral_codes`, `referrals`), the daily feedback counts and the extension sign-in snooze.
   The `users` row stays, so `ON DELETE CASCADE` never runs: a new table with account data needs its
   own delete here (`DELETE_CLOSED_ACCOUNT_ROWS_SQL`). `company_sign_in_users` is in `HOST_DB`.

When a step fails, the job logs the attempt and the error code, and moves
`deletion_scheduled_at` later with exponential backoff and jitter (10 minutes doubled for each
attempt, at most 640 minutes, plus up to 10 minutes). After 8 attempts
(`ACCOUNT_DELETION_MAX_ATTEMPTS`) the job stops trying. The account stays scheduled, the user can
still cancel, and an operator must find the cause in the logs. A hosted server whose deletion has not
finished is one such cause: it blocks `removeOwnedHost` until the hosted server job removes it.

The tombstone keeps the user ID, so billing records, invoices and audit rows still point to it. The
email becomes `deleted-<id>@deleted.openbot.invalid` and the identity key `deleted:<id>`, so the
same email can make a new account. Name, picture, chat color and analytics answer are cleared, and
`deleted_at` is set.

## Not deleted

- Data on the user's computers and servers. It stays where it is.
- Billing records and invoices, with the credit purchases, ledger entries, holds, grants, code
  redemptions and audit records. The audit records end after 400 days, as for each account.
- The Gmail inbox of an account that got the welcome credits, with the account ID, in
  `credit_welcome_inboxes`. It stops a second grant to the same inbox.
- The invite credit records (`referral_credits`, `referral_reversals`). They are money records: a
  refund must find the credit that it takes back, and the other account keeps the credit it earned.
- The name of each server that the user owned, in its `remote_hosts` row.
- Marketplace items, hosted sites and webhook routes of the account.
- Invites that other users sent to the user's email.
