# GTDC MK-I — Club Portal (Supabase) Setup

The site runs fully local with no server. Connect a free Supabase project to upgrade:

| Feature | Local mode (now) | Cloud mode (after setup) |
|---|---|---|
| Accounts | One browser, hashed locally | Real accounts, work on any device |
| Lab RSVPs | Per member, this device | Per member + live capacity counts |
| Announcements | Clearly-marked samples | Officer posts, visible to all members |
| Build logs & photos | Uploads stay on this device | Club-wide via Supabase Storage |
| Password reset | Not available (local) | Email reset link |
| Admin role | — | Officers can post announcements |

## 1. Create the project (free)

1. Go to [supabase.com](https://supabase.com) → **New project** (free tier is enough for a club).
2. Pick a name (`gtdc-portal`), a region near Chennai (Mumbai/Singapore), and set a **database password** (save it).

## 2. Run the schema

Open **SQL Editor** in the Supabase dashboard, paste all of this, and **Run**:

```sql
-- Profiles: one row per member, auto-created on signup
create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  userid text unique not null,
  name text not null default '',
  division text not null default '1',
  avatar text not null default '#ff5b35',
  is_admin boolean not null default false,
  joined timestamptz not null default now()
);

-- RSVPs: one per member per event, capacity enforced in the app
create table public.rsvps (
  id uuid primary key default gen_random_uuid(),
  event_id text not null,
  member_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (event_id, member_id)
);

-- Announcements: posted by admins, readable by everyone
create table public.announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text not null,
  author uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

-- Shared uploads: build logs & photos from members
create table public.shared_files (
  id uuid primary key default gen_random_uuid(),
  path text not null,
  name text not null,
  mime text not null,
  size bigint not null,
  title text,
  uploader uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.shared_files enable row level security;
create policy "shared files are public" on public.shared_files for select using (true);
create policy "upload own files" on public.shared_files for insert with check (auth.uid() = uploader);
create policy "delete own files" on public.shared_files for delete using (auth.uid() = uploader);

alter table public.profiles enable row level security;
alter table public.rsvps enable row level security;
alter table public.announcements enable row level security;

-- Profiles: anyone can read the leaderboard; users edit only their own row
create policy "profiles are public" on public.profiles for select using (true);
create policy "insert own profile" on public.profiles for insert with check (auth.uid() = id);
create policy "update own profile" on public.profiles for update using (auth.uid() = id);

-- RSVPs: signed-in members see counts and manage their own
create policy "rsvps are public" on public.rsvps for select using (true);
create policy "insert own rsvp" on public.rsvps for insert with check (auth.uid() = member_id);
create policy "delete own rsvp" on public.rsvps for delete using (auth.uid() = member_id);

-- Announcements: everyone reads, only admins write
create policy "announcements are public" on public.announcements for select using (true);
create policy "admins post announcements" on public.announcements for insert
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin));

-- Auto-create a profile whenever someone signs up
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, userid, name, division)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'userid', split_part(new.email, '@', 1)),
    coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1)),
    coalesce(new.raw_user_meta_data->>'division', '1')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Storage bucket for member uploads (build logs & photos)
insert into storage.buckets (id, name, public) values ('shared', 'shared', true)
on conflict (id) do nothing;

create policy "public read shared files" on storage.objects for select
  using (bucket_id = 'shared');
create policy "members upload to own folder" on storage.objects for insert
  with check (bucket_id = 'shared' and auth.role() = 'authenticated'
    and (storage.foldername(name))[1] = auth.uid()::text);
create policy "members delete own uploads" on storage.objects for delete
  using (bucket_id = 'shared' and auth.role() = 'authenticated'
    and (storage.foldername(name))[1] = auth.uid()::text);
```

## 3. Paste the keys

In Supabase → **Settings → API**, copy the **Project URL** and the **anon public** key
(the anon key is safe to ship in a static site — Row Level Security protects the data).

Open `index.html`, find this block near the top of `<head>`, and fill it in:

```html
window.GTDC_CONFIG = {
  supabaseUrl: 'https://YOUR-PROJECT.supabase.co',
  supabaseAnonKey: 'eyJ...your-anon-key...'
};
```

Rebuild the single-file version afterwards:

```bash
python3 build-standalone.py
```

## 4. Promote an officer to admin

After they have signed up once:

```sql
update public.profiles set is_admin = true where userid = 'officer_userid';
```

They get a "Post announcement" form in the members dashboard.

## Notes

- **Recommended: turn off "Confirm email"** — Authentication → Sign In / Providers → Email → toggle **Confirm email** off → Save. New members then get signed in instantly. With it on, the free tier only sends ~2 confirmation emails per hour and signups will hit "email rate limit exceeded".
- Supabase blocks fake domains like `example.com` at signup (`email_address_invalid`) — use a real-looking club domain for test accounts.
- Cloud sign-up asks for **email + user ID + password**; local mode stays user ID + password.
- The email field and "Forgot password" appear automatically only when the cloud is connected.
- If the CDN or the project is unreachable, the site silently falls back to local mode and tells you in the login dialog.
- Cloud RSVPs count every member, so capacity (24 / 16 / 24 seats) is enforced club-wide, not per browser.