-- GTDC Member Operations portal
-- Run this entire file once in Supabase Dashboard -> SQL Editor.
-- It extends the existing profiles table; it does not delete existing data.

begin;

-- Division leads use the same member account. Officers already use is_admin.
alter table public.profiles
  add column if not exists is_division_lead boolean not null default false;

-- IMPORTANT: the original "update own profile" policy otherwise allows a member
-- to update is_admin through the API. Keep self-service edits to safe columns.
revoke update on table public.profiles from authenticated;
grant update (name, avatar) on table public.profiles to authenticated;

-- Security-definer helpers read the caller's profile without recursive RLS.
create or replace function public.portal_is_officer()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and is_admin = true
  );
$$;

create or replace function public.portal_is_division_lead()
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and is_division_lead = true
  );
$$;

create or replace function public.portal_member_division()
returns text
language sql stable security definer
set search_path = public, pg_temp
as $$
  select division from public.profiles where id = auth.uid();
$$;

create or replace function public.portal_can_manage_division(target_division text)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select public.portal_is_officer()
    or (
      target_division is not null
      and public.portal_is_division_lead()
      and target_division = public.portal_member_division()
    );
$$;

revoke all on function public.portal_is_officer() from public;
revoke all on function public.portal_is_division_lead() from public;
revoke all on function public.portal_member_division() from public;
revoke all on function public.portal_can_manage_division(text) from public;
grant execute on function public.portal_is_officer() to authenticated;
grant execute on function public.portal_is_division_lead() to authenticated;
grant execute on function public.portal_member_division() to authenticated;
grant execute on function public.portal_can_manage_division(text) to authenticated;

create table if not exists public.assignments (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 2 and 140),
  description text not null default '' check (char_length(description) <= 4000),
  division text null,
  due_at timestamptz not null,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint assignments_division_valid check (
    division is null or division ~ '^(1[0-2]|[1-9])$'
  )
);

create table if not exists public.meetings (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 2 and 140),
  description text not null default '' check (char_length(description) <= 3000),
  division text null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  location text not null default '' check (char_length(location) <= 180),
  meeting_url text null check (meeting_url is null or meeting_url ~ '^https://'),
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint meetings_time_order check (ends_at > starts_at),
  constraint meetings_division_valid check (
    division is null or division ~ '^(1[0-2]|[1-9])$'
  )
);

create table if not exists public.portal_documents (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  division text not null check (division ~ '^(1[0-2]|[1-9])$'),
  category text not null check (category in ('assignment', 'meeting', 'general')),
  assignment_id uuid null references public.assignments(id) on delete set null,
  meeting_id uuid null references public.meetings(id) on delete set null,
  file_name text not null check (char_length(file_name) between 1 and 240),
  drive_file_id text not null unique,
  drive_url text not null,
  folder_path text not null default '',
  mime_type text not null default 'application/octet-stream',
  size_bytes bigint not null check (size_bytes >= 0 and size_bytes <= 12582912),
  created_at timestamptz not null default now(),
  constraint documents_category_relation check (
    (category = 'assignment' and assignment_id is not null and meeting_id is null)
    or (category = 'meeting' and meeting_id is not null and assignment_id is null)
    or (category = 'general' and meeting_id is null and assignment_id is null)
  )
);

create table if not exists public.assignment_submissions (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references public.assignments(id) on delete cascade,
  member_id uuid not null references public.profiles(id) on delete cascade,
  document_id uuid not null references public.portal_documents(id) on delete restrict,
  notes text not null default '' check (char_length(notes) <= 1200),
  submitted_at timestamptz not null default now(),
  unique (assignment_id, member_id)
);

create index if not exists assignments_due_idx on public.assignments(due_at);
create index if not exists assignments_division_idx on public.assignments(division);
create index if not exists meetings_start_idx on public.meetings(starts_at);
create index if not exists meetings_division_idx on public.meetings(division);
create index if not exists documents_owner_idx on public.portal_documents(owner_id, created_at desc);
create index if not exists documents_division_idx on public.portal_documents(division, created_at desc);
create index if not exists submissions_member_idx on public.assignment_submissions(member_id, submitted_at desc);

alter table public.assignments enable row level security;
alter table public.meetings enable row level security;
alter table public.portal_documents enable row level security;
alter table public.assignment_submissions enable row level security;

-- Assignments: members read club-wide + own division; publishers are scoped.
drop policy if exists "members read relevant assignments" on public.assignments;
create policy "members read relevant assignments" on public.assignments
for select to authenticated using (
  public.portal_is_officer()
  or division is null
  or division = public.portal_member_division()
);

drop policy if exists "leads create assignments" on public.assignments;
create policy "leads create assignments" on public.assignments
for insert to authenticated with check (
  created_by = auth.uid() and public.portal_can_manage_division(division)
);

drop policy if exists "leads update assignments" on public.assignments;
create policy "leads update assignments" on public.assignments
for update to authenticated
using (public.portal_can_manage_division(division))
with check (public.portal_can_manage_division(division));

drop policy if exists "leads delete assignments" on public.assignments;
create policy "leads delete assignments" on public.assignments
for delete to authenticated using (public.portal_can_manage_division(division));

-- Meetings use the same visibility and publishing boundary.
drop policy if exists "members read relevant meetings" on public.meetings;
create policy "members read relevant meetings" on public.meetings
for select to authenticated using (
  public.portal_is_officer()
  or division is null
  or division = public.portal_member_division()
);

drop policy if exists "leads create meetings" on public.meetings;
create policy "leads create meetings" on public.meetings
for insert to authenticated with check (
  created_by = auth.uid() and public.portal_can_manage_division(division)
);

drop policy if exists "leads update meetings" on public.meetings;
create policy "leads update meetings" on public.meetings
for update to authenticated
using (public.portal_can_manage_division(division))
with check (public.portal_can_manage_division(division));

drop policy if exists "leads delete meetings" on public.meetings;
create policy "leads delete meetings" on public.meetings
for delete to authenticated using (public.portal_can_manage_division(division));

-- Drive metadata is not a public file list. Assignment uploads are private to
-- the owner, officers and matching division leads. Meeting/general records are
-- readable by their target division (or the whole club when division is null).
drop policy if exists "members read permitted documents" on public.portal_documents;
create policy "members read permitted documents" on public.portal_documents
for select to authenticated using (
  owner_id = auth.uid()
  or public.portal_is_officer()
  or (
    public.portal_is_division_lead()
    and division = public.portal_member_division()
  )
  or (category = 'general' and division = public.portal_member_division())
  or (
    category = 'meeting'
    and exists (
      select 1 from public.meetings m
      where m.id = meeting_id
        and (m.division is null or m.division = public.portal_member_division())
    )
  )
);

drop policy if exists "members register drive documents" on public.portal_documents;
create policy "members register drive documents" on public.portal_documents
for insert to authenticated with check (
  owner_id = auth.uid()
  and division = public.portal_member_division()
  and (
    category = 'general'
    or (
      category = 'assignment'
      and exists (
        select 1 from public.assignments a
        where a.id = assignment_id
          and (a.division is null or a.division = public.portal_member_division())
      )
    )
    or (
      category = 'meeting'
      and public.portal_can_manage_division(division)
      and exists (
        select 1 from public.meetings m
        where m.id = meeting_id
          and (m.division is null or m.division = public.portal_member_division())
      )
    )
  )
);

-- One current submission per member/assignment; every uploaded version remains
-- in portal_documents for traceability. Upsert replaces only the current pointer.
drop policy if exists "members read permitted submissions" on public.assignment_submissions;
create policy "members read permitted submissions" on public.assignment_submissions
for select to authenticated using (
  member_id = auth.uid()
  or public.portal_is_officer()
  or exists (
    select 1 from public.assignments a
    where a.id = assignment_id
      and public.portal_is_division_lead()
      and a.division = public.portal_member_division()
  )
);

drop policy if exists "members submit own assignments" on public.assignment_submissions;
create policy "members submit own assignments" on public.assignment_submissions
for insert to authenticated with check (
  member_id = auth.uid()
  and exists (
    select 1 from public.assignments a
    where a.id = assignment_id
      and (a.division is null or a.division = public.portal_member_division())
  )
  and exists (
    select 1 from public.portal_documents d
    where d.id = document_id and d.owner_id = auth.uid()
      and d.category = 'assignment' and d.assignment_id = assignment_submissions.assignment_id
  )
);

drop policy if exists "members replace own submissions" on public.assignment_submissions;
create policy "members replace own submissions" on public.assignment_submissions
for update to authenticated
using (member_id = auth.uid())
with check (
  member_id = auth.uid()
  and exists (
    select 1 from public.portal_documents d
    where d.id = document_id and d.owner_id = auth.uid()
      and d.category = 'assignment' and d.assignment_id = assignment_submissions.assignment_id
  )
);

-- Explicit grants: nothing in the operations portal is available anonymously.
revoke all on public.assignments from anon;
revoke all on public.meetings from anon;
revoke all on public.portal_documents from anon;
revoke all on public.assignment_submissions from anon;

grant select, insert, update, delete on public.assignments to authenticated;
grant select, insert, update, delete on public.meetings to authenticated;
grant select, insert on public.portal_documents to authenticated;
grant select, insert, update on public.assignment_submissions to authenticated;

commit;

-- After signup, grant responsibilities manually from the SQL Editor:
-- update public.profiles set is_admin = true where userid = 'OFFICER_USERID';
-- update public.profiles set is_division_lead = true where userid = 'DIVISION_LEAD_USERID';
-- Verify a member's division before making them a division lead.

-- Multi-domain support, session tracks (testing/design/lab), and member RSVPs
alter table if exists public.meetings
  add column if not exists domains text[] not null default array['all']::text[],
  add column if not exists session_type text not null default 'general'
    check (session_type in ('general', 'testing', 'design', 'lab'));

create table if not exists public.meeting_rsvps (
  meeting_id uuid not null references public.meetings(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  member_name text not null default '',
  status text not null default 'going' check (status in ('going', 'maybe', 'declined')),
  updated_at timestamptz not null default now(),
  primary key (meeting_id, user_id)
);

alter table public.meeting_rsvps enable row level security;

drop policy if exists "members read meeting rsvps" on public.meeting_rsvps;
create policy "members read meeting rsvps" on public.meeting_rsvps
  for select to authenticated using (true);

drop policy if exists "members upsert own rsvp" on public.meeting_rsvps;
create policy "members upsert own rsvp" on public.meeting_rsvps
  for insert to authenticated with check (auth.uid() = user_id);

drop policy if exists "members update own rsvp" on public.meeting_rsvps;
create policy "members update own rsvp" on public.meeting_rsvps
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "members delete own rsvp" on public.meeting_rsvps;
create policy "members delete own rsvp" on public.meeting_rsvps
  for delete to authenticated using (auth.uid() = user_id);

grant select, insert, update, delete on public.meeting_rsvps to authenticated;

-- ============================================================================
# Domain task ownership, @mention owners, submission rules & lead approval
-- ============================================================================

-- Assignments: submission rule + tagged owners + lifecycle status + version
alter table if exists public.assignments
  add column if not exists submission_mode text not null default 'single'
    check (submission_mode in ('single', 'individual')),
  add column if not exists owner_handles text[] not null default '{}',
  add column if not exists owner_ids uuid[] not null default '{}',
  add column if not exists status text not null default 'open'
    check (status in ('open', 'submitted', 'closed')),
  add column if not exists version int not null default 0;

-- Assignment submissions: per-upload versioning + review status
alter table if exists public.assignment_submissions
  add column if not exists version int not null default 1,
  add column if not exists status text not null default 'submitted'
    check (status in ('submitted', 'approved', 'revision_requested'));

-- Indexes for owner lookups
create index if not exists assignments_owner_ids_idx on public.assignments using gin (owner_ids);
create index if not exists assignment_submissions_status_idx on public.assignment_submissions(status);

-- RLS: leads/admins can update submission_mode, owners, status, version on their division
drop policy if exists "leads manage assignment lifecycle" on public.assignments;
create policy "leads manage assignment lifecycle" on public.assignments
  for update to authenticated
  using (public.portal_can_manage_division(division))
  with check (public.portal_can_manage_division(division));

-- RLS: members can insert their own submission; leads/admins can update any submission on their division
drop policy if exists "members submit own assignments v2" on public.assignment_submissions;
create policy "members submit own assignments v2" on public.assignment_submissions
  for insert to authenticated
  with check (
    member_id = auth.uid()
    and exists (
      select 1 from public.assignments a
      where a.id = assignment_id
        and (a.division is null or a.division = public.portal_member_division())
    )
  );

drop policy if exists "leads manage submissions" on public.assignment_submissions;
create policy "leads manage submissions" on public.assignment_submissions
  for update to authenticated
  using (
    exists (
      select 1 from public.assignments a
      where a.id = assignment_id
        and public.portal_can_manage_division(a.division)
    )
  )
  with check (
    exists (
      select 1 from public.assignments a
      where a.id = assignment_id
        and public.portal_can_manage_division(a.division)
    )
  );

grant select, insert, update, delete on public.assignment_submissions to authenticated;
