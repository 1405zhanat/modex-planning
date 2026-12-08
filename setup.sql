-- ОБД Модекс · Планирование — настройка базы Supabase.
-- Запуск: Supabase → SQL Editor → New query → вставить весь текст → Run.
-- Скрипт можно запускать повторно: он ничего не удаляет.

-- 1. Пользователи сайта и их роли: viewer (только просмотр, по умолчанию), editor (ввод данных), admin
create table if not exists public.app_users (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  name text,
  role text not null default 'viewer' check (role in ('viewer','editor','admin')),
  created_at timestamptz default now()
);

-- новый пользователь из Authentication → Users получает запись с ролью viewer (только просмотр);
-- права на ввод выдаются вручную: update public.app_users set role = 'editor' where email = '...';
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.app_users(id, email, name, role)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'name', split_part(new.email,'@',1)), 'viewer')
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();
insert into public.app_users(id, email, name)
  select id, email, split_part(email,'@',1) from auth.users on conflict (id) do nothing;

create or replace function public.can_write() returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from public.app_users where id = auth.uid() and role in ('editor','admin'));
$$;

-- 2. Документы сайта (факт по суткам, импорт, задачи, справочник, краны, отгрузка, домики…)
create table if not exists public.docs (
  path text primary key,
  col text not null,
  id text not null,
  data jsonb not null,
  updated_by uuid,
  updated_at timestamptz default now()
);
create index if not exists docs_col on public.docs(col);
alter table public.docs replica identity full;

-- 3. Права: читать могут все (сайт открыт для просмотра без входа), менять — editor и admin
alter table public.app_users enable row level security;
alter table public.docs enable row level security;
drop policy if exists users_read on public.app_users;
create policy users_read on public.app_users for select to anon, authenticated using (true);
drop policy if exists docs_read on public.docs;
create policy docs_read on public.docs for select to anon, authenticated using (true);
drop policy if exists docs_ins on public.docs;
create policy docs_ins on public.docs for insert to authenticated with check (public.can_write());
drop policy if exists docs_upd on public.docs;
create policy docs_upd on public.docs for update to authenticated using (public.can_write()) with check (public.can_write());
drop policy if exists docs_del on public.docs;
create policy docs_del on public.docs for delete to authenticated using (public.can_write());

-- 4. Обновления в реальном времени (у всех сразу видно, что ввели другие)
do $$ begin
  alter publication supabase_realtime add table public.docs;
exception when duplicate_object then null; end $$;

-- 5. Хранилище файлов данных (data.json, houses.json, journal.json) — читать могут все, загружать — через панель Supabase
insert into storage.buckets(id, name, public) values ('files','files',false) on conflict (id) do nothing;
drop policy if exists files_read on storage.objects;
create policy files_read on storage.objects for select to anon, authenticated using (bucket_id = 'files');

-- 6. Доступ к таблицам через API (на случай, если при создании проекта не отмечено «предоставлять доступ к новым таблицам»)
grant usage on schema public to anon, authenticated;
grant select on public.docs to anon;
-- почты сотрудников не видны через сайт: только id, имя и роль (почты — в панели Supabase)
revoke select on public.app_users from anon, authenticated;
grant select (id, name) on public.app_users to anon;
grant select (id, name, role) on public.app_users to authenticated;
grant select, insert, update, delete on public.docs to authenticated;
grant execute on function public.can_write() to authenticated;

-- 7. История изменений: прежняя версия каждой записи сохраняется при изменении и удалении.
--    Хранится 180 дней. Читать может только admin (кнопка «Копия базы» на сайте и SQL Editor).
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from public.app_users where id = auth.uid() and role = 'admin');
$$;
grant execute on function public.is_admin() to authenticated;

create table if not exists public.docs_history (
  hid bigserial primary key,
  path text not null,
  col text not null,
  id text not null,
  data jsonb,
  op text not null,              -- UPDATE или DELETE
  was_updated_by uuid,           -- кто записал прежнюю версию
  was_updated_at timestamptz,    -- когда она была записана
  changed_by uuid,               -- кто изменил или удалил
  changed_at timestamptz default now()
);
create index if not exists docs_history_path on public.docs_history(path, changed_at desc);
create index if not exists docs_history_at on public.docs_history(changed_at);

create or replace function public.docs_keep_history() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and old.data is not distinct from new.data then return null; end if;
  insert into public.docs_history(path, col, id, data, op, was_updated_by, was_updated_at, changed_by)
  values (old.path, old.col, old.id, old.data, tg_op, old.updated_by, old.updated_at, auth.uid());
  if random() < 0.01 then
    delete from public.docs_history where changed_at < now() - interval '180 days';
  end if;
  return null;
end $$;
drop trigger if exists docs_history_trg on public.docs;
create trigger docs_history_trg after update or delete on public.docs
  for each row execute function public.docs_keep_history();

alter table public.docs_history enable row level security;
drop policy if exists history_read on public.docs_history;
create policy history_read on public.docs_history for select to authenticated using (public.is_admin());
revoke all on public.docs_history from anon, authenticated;
grant select on public.docs_history to authenticated;

-- Как вернуть запись из истории (SQL Editor):
--   select hid, op, changed_at, changed_by from public.docs_history where path = 'imports/2026-11' order by changed_at desc;
--   insert into public.docs(path, col, id, data, updated_at)
--     select path, col, id, data, now() from public.docs_history where hid = <номер>
--   on conflict (path) do update set data = excluded.data, updated_at = excluded.updated_at;
