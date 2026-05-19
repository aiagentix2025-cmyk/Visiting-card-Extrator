# Supabase Setup

Run `schema.sql` in the Supabase SQL editor.

What this schema creates:

- Multi-client tables for clients, users, batches, uploaded card files, leads, duplicate candidates, audit events, and export jobs.
- Private Storage buckets for original card files and exports.
- Row-level security scoped by `profiles.client_id`.
- Generated normalized fields and indexes for duplicate detection.
- Production defaults: email magic-link auth, isolated clients, server-side OCR jobs, owner/admin/reviewer/viewer roles, approved-only exports, and delete-originals-after-export.

Do not put the Supabase service-role key in browser code. Use it only in a server-side worker or edge function for OCR jobs, signed URL generation, and privileged maintenance.

Recommended decisions for this product:

- Auth: Supabase email magic link first. Add password or Google SSO later if clients ask for it.
- Tenant isolation: every table is scoped by `client_id`; RLS reads `profiles.client_id`.
- File storage: originals go to private `card-images/{client_id}/{batch_id}/...` and should be deleted after a successful export job when `delete_originals_after_export = true`.
- OCR execution: run OCR/AI in a server-side worker or Supabase Edge Function. The browser should upload files and review results, not hold provider secrets or process bulk OCR.
- Roles: `owner`, `admin`, `reviewer`, `viewer`. Reviewers can correct leads; only owner/admin should manage users, settings, deletion, and exports for sensitive clients.
- Export policy: export approved leads only. Rows with `pending`, `needs_correction`, `duplicate`, or `rejected` stay out of normal exports.

Initial bootstrap needed after running the schema:

1. Create at least one Auth user.
2. Insert one row into `clients`.
3. Insert a matching row into `profiles` with the Auth user `id` and `client_id`.

Example:

```sql
insert into public.clients (name, slug)
values ('Default Client', 'default-client')
returning id;

insert into public.profiles (id, client_id, full_name, role)
values ('AUTH_USER_UUID_HERE', 'CLIENT_UUID_HERE', 'Your Name', 'owner');
```
