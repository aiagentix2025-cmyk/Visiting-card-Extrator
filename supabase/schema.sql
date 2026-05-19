-- Visiting Card Leads Extraction database schema for Supabase.
-- Run this in the Supabase SQL editor after enabling Auth for your project.
-- Do not use a service-role key in browser code.

create extension if not exists pgcrypto;
create extension if not exists pg_trgm;

create type public.batch_status as enum (
  'queued',
  'processing',
  'reviewing',
  'exported',
  'failed',
  'cancelled'
);

create type public.review_status as enum (
  'pending',
  'approved',
  'needs_correction',
  'duplicate',
  'rejected'
);

create table public.clients (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  settings jsonb not null default '{
    "auth_strategy": "email_magic_link",
    "delete_originals_after_export": true,
    "export_policy": "approved_only",
    "ocr_execution": "server_side_worker",
    "review_roles": ["owner", "admin", "reviewer"]
  }'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  client_id uuid references public.clients(id) on delete set null,
  full_name text,
  role text not null default 'reviewer' check (role in ('owner', 'admin', 'reviewer', 'viewer')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.batches (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  name text not null,
  status public.batch_status not null default 'queued',
  total_files integer not null default 0 check (total_files >= 0),
  processed_files integer not null default 0 check (processed_files >= 0),
  failed_files integer not null default 0 check (failed_files >= 0),
  low_confidence_count integer not null default 0 check (low_confidence_count >= 0),
  duplicate_count integer not null default 0 check (duplicate_count >= 0),
  extractor_provider text not null default 'mock',
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.card_files (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  batch_id uuid not null references public.batches(id) on delete cascade,
  parent_file_id uuid references public.card_files(id) on delete set null,
  uploaded_by uuid references auth.users(id) on delete set null,
  source_file_name text not null,
  storage_bucket text not null default 'card-images',
  storage_path text not null,
  source_image_url text not null default '',
  mime_type text,
  file_size_bytes bigint check (file_size_bytes is null or file_size_bytes >= 0),
  page_number integer,
  crop_index integer not null default 1 check (crop_index >= 1),
  crop_count integer not null default 1 check (crop_count >= 1),
  crop_bounds jsonb,
  is_cropped_card boolean not null default false,
  checksum_sha256 text,
  processing_status text not null default 'queued' check (processing_status in ('queued', 'processing', 'extracted', 'failed', 'skipped')),
  error_message text,
  delete_after_export boolean not null default true,
  deleted_from_storage_at timestamptz,
  created_at timestamptz not null default now(),
  unique (client_id, storage_path)
);

create table public.leads (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  source_batch_id uuid not null references public.batches(id) on delete cascade,
  source_file_id uuid references public.card_files(id) on delete set null,
  source_file_name text not null,
  source_image_url text not null default '',
  parent_image_url text not null default '',
  crop_index integer not null default 1 check (crop_index >= 1),
  crop_count integer not null default 1 check (crop_count >= 1),
  crop_bounds jsonb,
  full_name text not null default '',
  first_name text not null default '',
  last_name text not null default '',
  company_name text not null default '',
  designation text not null default '',
  department text not null default '',
  mobile_number text not null default '',
  mobile_number_normalized text generated always as (regexp_replace(mobile_number, '[^0-9+]', '', 'g')) stored,
  alternate_phone text not null default '',
  email text not null default '',
  email_normalized text generated always as (lower(trim(email))) stored,
  alternate_email text not null default '',
  website text not null default '',
  website_normalized text generated always as (
    regexp_replace(regexp_replace(lower(trim(website)), '^https?://', ''), '^www\.', '')
  ) stored,
  linkedin_url text not null default '',
  address_line_1 text not null default '',
  address_line_2 text not null default '',
  city text not null default '',
  state text not null default '',
  postal_code text not null default '',
  country text not null default '',
  industry text not null default '',
  notes text not null default '',
  raw_extracted_text text not null default '',
  extraction_confidence numeric(4,3) not null default 0 check (extraction_confidence >= 0 and extraction_confidence <= 1),
  field_confidence jsonb not null default '{}'::jsonb,
  extraction_payload jsonb not null default '{}'::jsonb,
  review_status public.review_status not null default 'pending',
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint leads_name_or_company_review check (
    review_status <> 'approved'
    or full_name <> ''
    or company_name <> ''
  )
);

create table public.duplicate_candidates (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  batch_id uuid references public.batches(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  possible_duplicate_lead_id uuid not null references public.leads(id) on delete cascade,
  score numeric(4,3) not null check (score >= 0 and score <= 1),
  reasons text[] not null default '{}',
  resolution text not null default 'unresolved' check (resolution in ('unresolved', 'merged', 'not_duplicate', 'kept_separate')),
  resolved_by uuid references auth.users(id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  check (lead_id <> possible_duplicate_lead_id),
  unique (lead_id, possible_duplicate_lead_id)
);

create table public.lead_audit_events (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  event_type text not null,
  field_name text,
  old_value text,
  new_value text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table public.export_jobs (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  batch_id uuid references public.batches(id) on delete set null,
  requested_by uuid references auth.users(id) on delete set null,
  format text not null check (format in ('csv', 'xlsx')),
  status text not null default 'queued' check (status in ('queued', 'running', 'ready', 'failed')),
  row_count integer not null default 0 check (row_count >= 0),
  approved_only boolean not null default true,
  delete_originals_after_export boolean not null default true,
  storage_bucket text not null default 'exports',
  storage_path text,
  error_message text,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create index batches_client_status_idx on public.batches (client_id, status, created_at desc);
create index card_files_batch_idx on public.card_files (batch_id, processing_status);
create index card_files_parent_idx on public.card_files (parent_file_id) where parent_file_id is not null;
create index leads_batch_status_idx on public.leads (source_batch_id, review_status);
create index leads_client_email_idx on public.leads (client_id, email_normalized) where email_normalized <> '';
create index leads_client_phone_idx on public.leads (client_id, mobile_number_normalized) where mobile_number_normalized <> '';
create index leads_client_website_idx on public.leads (client_id, website_normalized) where website_normalized <> '';
create index leads_company_trgm_idx on public.leads using gin (company_name gin_trgm_ops);
create index leads_name_trgm_idx on public.leads using gin (full_name gin_trgm_ops);
create index duplicate_candidates_lead_idx on public.duplicate_candidates (lead_id, resolution);
create index audit_lead_created_idx on public.lead_audit_events (lead_id, created_at desc);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger set_clients_updated_at
before update on public.clients
for each row execute function public.set_updated_at();

create trigger set_profiles_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

create trigger set_batches_updated_at
before update on public.batches
for each row execute function public.set_updated_at();

create trigger set_leads_updated_at
before update on public.leads
for each row execute function public.set_updated_at();

create or replace function public.current_client_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select client_id from public.profiles where id = auth.uid()
$$;

alter table public.clients enable row level security;
alter table public.profiles enable row level security;
alter table public.batches enable row level security;
alter table public.card_files enable row level security;
alter table public.leads enable row level security;
alter table public.duplicate_candidates enable row level security;
alter table public.lead_audit_events enable row level security;
alter table public.export_jobs enable row level security;

create policy "members can read own client"
on public.clients for select
to authenticated
using (id = public.current_client_id());

create policy "admins can update own client"
on public.clients for update
to authenticated
using (
  id = public.current_client_id()
  and exists (
    select 1 from public.profiles
    where profiles.id = auth.uid()
      and profiles.role in ('owner', 'admin')
  )
);

create policy "users can read profiles in own client"
on public.profiles for select
to authenticated
using (client_id = public.current_client_id() or id = auth.uid());

create policy "users can update own profile"
on public.profiles for update
to authenticated
using (id = auth.uid());

create policy "members can read own batches"
on public.batches for select
to authenticated
using (client_id = public.current_client_id());

create policy "members can create own batches"
on public.batches for insert
to authenticated
with check (client_id = public.current_client_id() and created_by = auth.uid());

create policy "reviewers can update own batches"
on public.batches for update
to authenticated
using (
  client_id = public.current_client_id()
  and exists (
    select 1 from public.profiles
    where profiles.id = auth.uid()
      and profiles.role in ('owner', 'admin', 'reviewer')
  )
);

create policy "members can read own card files"
on public.card_files for select
to authenticated
using (client_id = public.current_client_id());

create policy "members can create own card files"
on public.card_files for insert
to authenticated
with check (client_id = public.current_client_id() and uploaded_by = auth.uid());

create policy "members can update own card files"
on public.card_files for update
to authenticated
using (
  client_id = public.current_client_id()
  and exists (
    select 1 from public.profiles
    where profiles.id = auth.uid()
      and profiles.role in ('owner', 'admin', 'reviewer')
  )
);

create policy "members can read own leads"
on public.leads for select
to authenticated
using (client_id = public.current_client_id());

create policy "members can create own leads"
on public.leads for insert
to authenticated
with check (client_id = public.current_client_id());

create policy "reviewers can update own leads"
on public.leads for update
to authenticated
using (
  client_id = public.current_client_id()
  and exists (
    select 1 from public.profiles
    where profiles.id = auth.uid()
      and profiles.role in ('owner', 'admin', 'reviewer')
  )
);

create policy "members can read own duplicate candidates"
on public.duplicate_candidates for select
to authenticated
using (client_id = public.current_client_id());

create policy "members can manage own duplicate candidates"
on public.duplicate_candidates for all
to authenticated
using (
  client_id = public.current_client_id()
  and exists (
    select 1 from public.profiles
    where profiles.id = auth.uid()
      and profiles.role in ('owner', 'admin', 'reviewer')
  )
)
with check (
  client_id = public.current_client_id()
  and exists (
    select 1 from public.profiles
    where profiles.id = auth.uid()
      and profiles.role in ('owner', 'admin', 'reviewer')
  )
);

create policy "members can read own audit events"
on public.lead_audit_events for select
to authenticated
using (client_id = public.current_client_id());

create policy "members can create own audit events"
on public.lead_audit_events for insert
to authenticated
with check (client_id = public.current_client_id());

create policy "members can read own export jobs"
on public.export_jobs for select
to authenticated
using (client_id = public.current_client_id());

create policy "members can create own export jobs"
on public.export_jobs for insert
to authenticated
with check (client_id = public.current_client_id() and requested_by = auth.uid());

create policy "members can update own export jobs"
on public.export_jobs for update
to authenticated
using (client_id = public.current_client_id());

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'card-images',
  'card-images',
  false,
  26214400,
  array['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'application/zip']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'exports',
  'exports',
  false,
  52428800,
  array['text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create policy "members can read own card images"
on storage.objects for select
to authenticated
using (
  bucket_id = 'card-images'
  and (storage.foldername(name))[1] = public.current_client_id()::text
);

create policy "members can upload own card images"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'card-images'
  and (storage.foldername(name))[1] = public.current_client_id()::text
);

create policy "members can read own exports"
on storage.objects for select
to authenticated
using (
  bucket_id = 'exports'
  and (storage.foldername(name))[1] = public.current_client_id()::text
);

create policy "members can upload own exports"
on storage.objects for insert
to authenticated
with check (
  bucket_id = 'exports'
  and (storage.foldername(name))[1] = public.current_client_id()::text
);

create policy "reviewers can delete own card images"
on storage.objects for delete
to authenticated
using (
  bucket_id = 'card-images'
  and (storage.foldername(name))[1] = public.current_client_id()::text
  and exists (
    select 1 from public.profiles
    where profiles.id = auth.uid()
      and profiles.role in ('owner', 'admin')
  )
);

create or replace view public.final_lead_export_rows
with (security_invoker = true) as
select
  leads.id as lead_id,
  leads.client_id,
  leads.source_batch_id,
  leads.source_file_id,
  leads.source_file_name,
  leads.source_image_url,
  leads.parent_image_url,
  leads.crop_index,
  leads.crop_count,
  leads.crop_bounds,
  leads.full_name,
  leads.first_name,
  leads.last_name,
  leads.company_name,
  leads.designation,
  leads.department,
  leads.mobile_number,
  leads.alternate_phone,
  leads.email,
  leads.alternate_email,
  leads.website,
  leads.linkedin_url,
  leads.address_line_1,
  leads.address_line_2,
  leads.city,
  leads.state,
  leads.postal_code,
  leads.country,
  leads.industry,
  leads.notes,
  leads.raw_extracted_text,
  leads.extraction_confidence,
  leads.field_confidence,
  leads.extraction_payload,
  leads.review_status,
  leads.reviewed_by,
  leads.reviewed_at,
  leads.created_at,
  leads.updated_at
from public.leads
where leads.review_status = 'approved';
