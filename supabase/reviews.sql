-- Player reviews: anyone can read, a logged-in player can write/update only their own one review.
-- Run once in Supabase → SQL Editor.
create table if not exists public.reviews (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  callsign text not null check (char_length(callsign) between 1 and 16),
  rating int not null check (rating between 1 and 5),
  body text not null default '' check (char_length(body) <= 300),
  created_at timestamptz not null default now()
);
alter table public.reviews enable row level security;
create policy "reviews are public" on public.reviews for select using (true);
create policy "write own review" on public.reviews for insert to authenticated with check (auth.uid() = user_id);
create policy "edit own review" on public.reviews for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
