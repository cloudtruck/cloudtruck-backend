# Migration: User identity becomes (phone, role)

Replaces unique `users.phone_1` and `users.email_1` with unique `{phone, role}` and `{email, role}` (partial filter: field is a string and `isDeleted:false`), so one phone can hold customer, driver and supplier accounts.

1. **Back up the database first.**
2. Schedule a **maintenance window** (indexes are dropped and rebuilt; deploy the new backend code in the same window).
3. Dry run (default, read-only): `npm run migrate:user-phone-role-index -- --dry-run`
   It reports duplicate `(phone, role)` / `(email, role)` groups among non-deleted users and the indexes it would drop/create.
4. Resolve any reported duplicates (soft-delete or merge).
5. Apply: `npm run migrate:user-phone-role-index -- --apply` (aborts if duplicates remain; idempotent).

The old unique indexes may never have been created (they used `$ne: null`, unsupported in partial indexes), so existing data can already contain duplicates; the duplicate pre-check (counts and `_id`s) is authoritative and `--apply` refuses to run while any exist.
