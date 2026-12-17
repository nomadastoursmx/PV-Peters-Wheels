-- ═══════════════════════════════════════════════════════════════════
-- Peters Wheels — Fase 2: núcleo central (PostgreSQL / Supabase)
-- Ejecutar completo en: Supabase → SQL Editor → New query → Run
-- Es idempotente para el esquema inicial (IF NOT EXISTS / OR REPLACE).
-- ═══════════════════════════════════════════════════════════════════
-- ── Catálogos ────────────────────────────────────────────────────────
create table if not exists public.branches (
  id text primary key check (length(id) between 1 and 80),
  name text not null check (length(name) between 1 and 160),
  kind text not null default 'sucursal' check (kind in ('matriz','sucursal')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  full_name text not null default '',
  role text not null default 'usuario' check (role in ('admin','usuario')),
  branch_id text references public.branches(id) on delete set null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.products (
  branch_id text not null references public.branches(id) on delete cascade,
  kind text not null check (kind in ('llantas','rines')),
  codigo text not null check (length(codigo) between 1 and 160),
  descripcion text not null default '',
  attributes jsonb not null default '{}'::jsonb,
  costo numeric(14,4) not null default 0,
  precio numeric(14,4) not null default 0,
  updated_at timestamptz not null default now(),
  primary key (branch_id, kind, codigo)
);

-- Saldo materializado por sucursal + tipo + código. Lo mantiene SOLO el RPC de eventos.
create table if not exists public.inventory_balances (
  branch_id text not null references public.branches(id) on delete restrict,
  kind text not null check (kind in ('llantas','rines')),
  codigo text not null,
  qty numeric(14,4) not null default 0,
  updated_at timestamptz not null default now(),
  primary key (branch_id, kind, codigo)
);

-- Kardex central inmutable. event_id es el mismo id determinista de pw-engine.js.
create table if not exists public.inventory_events (
  event_id text primary key check (length(event_id) between 1 and 240),
  branch_id text not null references public.branches(id) on delete restrict,
  kind text not null check (kind in ('llantas','rines')),
  codigo text not null check (length(codigo) between 1 and 160),
  delta numeric(14,4) not null check (delta <> 0),
  event_type text not null default 'ajuste',
  fecha date not null,
  hora text not null default '00:00',
  occurred_at timestamp without time zone not null,
  payload jsonb not null default '{}'::jsonb,
  created_by uuid default auth.uid(),
  server_seq bigint generated always as identity,
  received_at timestamptz not null default now()
);
create index if not exists idx_pw_events_branch_seq on public.inventory_events(branch_id, server_seq);
create index if not exists idx_pw_events_branch_time on public.inventory_events(branch_id, occurred_at);
create unique index if not exists uq_pw_events_server_seq on public.inventory_events(server_seq);

-- Documentos de negocio (venta, gasto, apartado, corte). El payload conserva
-- el documento completo que ya usa la aplicación local. server_seq se reasigna
-- también al actualizar para que la sincronización incremental detecte cambios.
create table if not exists public.documents (
  uid text primary key check (length(uid) between 1 and 240),
  branch_id text not null references public.branches(id) on delete restrict,
  kind text not null check (kind in ('venta','gasto','apartado','corte','movimiento')),
  payload jsonb not null default '{}'::jsonb,
  deleted boolean not null default false,
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  server_seq bigserial not null unique
);
create index if not exists idx_pw_documents_branch_seq on public.documents(branch_id, server_seq);
create index if not exists idx_pw_documents_kind on public.documents(kind);

-- ── Helpers de autorización (SECURITY DEFINER para evitar recursión de RLS) ──
create or replace function public.pw_is_admin()
returns boolean
language sql stable security definer set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.active and p.role = 'admin'
  );
$$;

create or replace function public.pw_branch_id()
returns text
language sql stable security definer set search_path = public, pg_temp
as $$
  select p.branch_id from public.profiles p
  where p.id = auth.uid() and p.active
  limit 1;
$$;

-- ── Alta automática de perfil al registrarse ────────────────────────
create or replace function public.pw_handle_new_user()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  insert into public.profiles(id, email, full_name, role)
  values (
    new.id,
    new.email,
    coalesce(nullif(new.raw_user_meta_data->>'full_name',''), split_part(coalesce(new.email,''),'@',1)),
    'usuario'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_pw on auth.users;
create trigger on_auth_user_created_pw
  after insert on auth.users
  for each row execute function public.pw_handle_new_user();

-- Backfill idempotente: si el usuario ya existía antes de instalar el trigger
-- (o se creó mientras la migración aún no estaba), su perfil se crea aquí.
insert into public.profiles(id, email, full_name, role)
select u.id, u.email,
       coalesce(nullif(u.raw_user_meta_data->>'full_name',''), split_part(coalesce(u.email,''),'@',1)),
       'usuario'
  from auth.users u
on conflict (id) do nothing;

-- ── RLS ──────────────────────────────────────────────────────────────
alter table public.branches enable row level security;
alter table public.profiles enable row level security;
alter table public.products enable row level security;
alter table public.inventory_balances enable row level security;
alter table public.inventory_events enable row level security;
alter table public.documents enable row level security;

drop policy if exists pw_branches_select on public.branches;
create policy pw_branches_select on public.branches
  for select to authenticated using (true);

drop policy if exists pw_profiles_select on public.profiles;
create policy pw_profiles_select on public.profiles
  for select to authenticated using (id = auth.uid() or public.pw_is_admin());

drop policy if exists pw_products_select on public.products;
create policy pw_products_select on public.products
  for select to authenticated using (public.pw_is_admin() or branch_id = public.pw_branch_id());

drop policy if exists pw_balances_select on public.inventory_balances;
create policy pw_balances_select on public.inventory_balances
  for select to authenticated using (public.pw_is_admin() or branch_id = public.pw_branch_id());

drop policy if exists pw_events_select on public.inventory_events;
create policy pw_events_select on public.inventory_events
  for select to authenticated using (public.pw_is_admin() or branch_id = public.pw_branch_id());

drop policy if exists pw_documents_select on public.documents;
create policy pw_documents_select on public.documents
  for select to authenticated using (public.pw_is_admin() or branch_id = public.pw_branch_id());

-- ── Permisos: el cliente solo lee; toda escritura pasa por RPC auditadas ──
revoke all on public.branches, public.profiles, public.products,
  public.inventory_balances, public.inventory_events, public.documents from anon, authenticated;
grant select on public.branches, public.profiles, public.products,
  public.inventory_balances, public.inventory_events, public.documents to authenticated;
revoke all on sequence public.inventory_events_server_seq_seq from anon, authenticated;
revoke all on sequence public.documents_server_seq_seq from anon, authenticated;

-- ── RPC: empujar eventos de inventario (idempotente) ────────────────
create or replace function public.pw_push_events(p_events jsonb)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_role text;
  v_branch text;
  v_active boolean;
  v_item jsonb;
  v_event_id text;
  v_ev_branch text;
  v_kind text;
  v_code text;
  v_delta numeric;
  v_type text;
  v_fecha date;
  v_hora text;
  v_occurred timestamp without time zone;
  v_inserted_id text;
  v_total integer := 0;
  v_inserted integer := 0;
  v_duplicates integer := 0;
  v_product jsonb;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  select p.role, p.branch_id, p.active into v_role, v_branch, v_active
    from public.profiles p where p.id = v_uid;
  if not found or coalesce(v_active, false) = false then
    raise exception 'profile_missing_or_inactive' using errcode = '28000';
  end if;
  if p_events is null or jsonb_typeof(p_events) <> 'array' then
    raise exception 'p_events debe ser un arreglo JSON';
  end if;
  if jsonb_array_length(p_events) > 5000 then
    raise exception 'lote demasiado grande (máximo 5000 eventos)';
  end if;

  for v_item in select value from jsonb_array_elements(p_events) loop
    v_total := v_total + 1;
    v_event_id := nullif(btrim(coalesce(v_item->>'id','')), '');
    v_ev_branch := nullif(btrim(coalesce(v_item->>'sucursal', v_item->>'sucursalId','')), '');
    v_code := btrim(coalesce(v_item->>'codigo',''));
    v_kind := case when lower(coalesce(v_item->>'tipoProducto', v_item->>'tipo_producto', 'llantas')) in ('rines','rin') then 'rines' else 'llantas' end;
    if v_event_id is null or length(v_event_id) > 240 or v_ev_branch is null or v_code = '' or length(v_code) > 160 then
      raise exception 'evento inválido (id/sucursal/codigo)';
    end if;
    if v_role <> 'admin' and v_ev_branch is distinct from v_branch then
      raise exception 'forbidden_branch: % no puede escribir en %', v_ev_branch, v_role using errcode = '42501';
    end if;
    begin
      v_delta := (v_item->>'delta')::numeric;
    exception when others then
      raise exception 'delta inválido en evento %', v_event_id;
    end;
    if v_delta is null or v_delta = 0 or v_delta::text in ('NaN','Infinity','-Infinity') then
      raise exception 'delta inválido en evento %', v_event_id;
    end if;
    v_type := coalesce(nullif(btrim(coalesce(v_item->>'tipo','')), ''), 'ajuste');
    begin
      v_fecha := coalesce(nullif(v_item->>'fecha','')::date, current_date);
    exception when others then
      v_fecha := current_date;
    end;
    v_hora := left(coalesce(v_item->>'hora','00:00'), 5);
    if v_hora !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then v_hora := '00:00'; end if;
    v_occurred := v_fecha + v_hora::time;
    v_product := case when jsonb_typeof(v_item->'producto') = 'object' then v_item->'producto' else '{}'::jsonb end;

    insert into public.inventory_events(event_id, branch_id, kind, codigo, delta, event_type, fecha, hora, occurred_at, payload, created_by)
    values (v_event_id, v_ev_branch, v_kind, v_code, v_delta, v_type, v_fecha, v_hora, v_occurred, v_item, v_uid)
    on conflict (event_id) do nothing
    returning event_id into v_inserted_id;

    if v_inserted_id is not null then
      v_inserted := v_inserted + 1;
      insert into public.inventory_balances(branch_id, kind, codigo, qty)
      values (v_ev_branch, v_kind, v_code, v_delta)
      on conflict (branch_id, kind, codigo) do update
        set qty = public.inventory_balances.qty + excluded.qty,
            updated_at = now();
      -- Catálogo mínimo para que reportes puedan describir el producto aunque
      -- el evento haya llegado antes que la sincronización de catálogo.
      insert into public.products(branch_id, kind, codigo, descripcion, attributes, costo, precio)
      values (
        v_ev_branch, v_kind, v_code,
        coalesce(nullif(v_product->>'descripcion',''), nullif(v_product->>'marca',''), v_code),
        v_product, 0, 0
      )
      on conflict (branch_id, kind, codigo) do nothing;
      v_inserted_id := null;
    else
      v_duplicates := v_duplicates + 1;
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'received', v_total, 'inserted', v_inserted, 'duplicates', v_duplicates);
end;
$$;

-- ── RPC: empujar documentos de negocio (altas/actualizaciones) ──────
create or replace function public.pw_push_documents(p_docs jsonb)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_role text;
  v_branch text;
  v_active boolean;
  v_item jsonb;
  v_doc_uid text;
  v_doc_branch text;
  v_kind text;
  v_payload jsonb;
  v_deleted boolean;
  v_old_branch text;
  v_existing text;
  v_total integer := 0;
  v_written integer := 0;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select p.role, p.branch_id, p.active into v_role, v_branch, v_active
    from public.profiles p where p.id = v_uid;
  if not found or coalesce(v_active,false) = false then
    raise exception 'profile_missing_or_inactive' using errcode = '28000';
  end if;
  if p_docs is null or jsonb_typeof(p_docs) <> 'array' then raise exception 'p_docs debe ser un arreglo JSON'; end if;
  if jsonb_array_length(p_docs) > 2000 then raise exception 'lote demasiado grande (máximo 2000 documentos)'; end if;

  for v_item in select value from jsonb_array_elements(p_docs) loop
    v_total := v_total + 1;
    v_doc_uid := nullif(btrim(coalesce(v_item->>'uid','')), '');
    v_doc_branch := nullif(btrim(coalesce(v_item->>'branch_id', v_item->>'sucursal','')), '');
    v_kind := lower(btrim(coalesce(v_item->>'kind','')));
    v_payload := coalesce(v_item->'payload', '{}'::jsonb);
    v_deleted := coalesce((v_item->>'deleted')::boolean, false);
    if v_doc_uid is null or length(v_doc_uid) > 240 or v_doc_branch is null or v_kind not in ('venta','gasto','apartado','corte','movimiento') then
      raise exception 'documento inválido (uid/branch_id/kind)';
    end if;
    if jsonb_typeof(v_payload) <> 'object' then raise exception 'payload inválido en documento %', v_doc_uid; end if;
    if v_role <> 'admin' and v_doc_branch is distinct from v_branch then
      raise exception 'forbidden_branch en documento %', v_doc_uid using errcode = '42501';
    end if;
    select d.branch_id into v_old_branch from public.documents d where d.uid = v_doc_uid;
    if found and v_role <> 'admin' and v_old_branch is distinct from v_branch then
      raise exception 'forbidden_branch (documento existente) %', v_doc_uid using errcode = '42501';
    end if;
    if exists (select 1 from public.documents d where d.uid = v_doc_uid) then
      update public.documents d
         set branch_id = v_doc_branch, kind = v_kind, payload = v_payload, deleted = v_deleted,
             updated_by = v_uid, updated_at = now(),
             server_seq = nextval(pg_get_serial_sequence('public.documents','server_seq'))
       where d.uid = v_doc_uid;
    else
      insert into public.documents(uid, branch_id, kind, payload, deleted, updated_by)
      values (v_doc_uid, v_doc_branch, v_kind, v_payload, v_deleted, v_uid);
    end if;
    v_written := v_written + 1;
  end loop;

  return jsonb_build_object('ok', true, 'received', v_total, 'written', v_written);
end;
$$;

-- ── RPC: catálogo de sucursales y productos (solo admin/matriz) ─────
create or replace function public.pw_push_catalog(p_branches jsonb, p_products jsonb)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_item jsonb;
  v_branches integer := 0;
  v_products integer := 0;
  v_attrs jsonb;
  v_b text;
  v_k text;
  v_c text;
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.pw_is_admin() then raise exception 'solo_admin' using errcode = '42501'; end if;

  if p_branches is not null and jsonb_typeof(p_branches) = 'array' then
    for v_item in select value from jsonb_array_elements(p_branches) loop
      if nullif(btrim(coalesce(v_item->>'id','')),'') is not null and nullif(btrim(coalesce(v_item->>'nombre', v_item->>'name','')),'') is not null then
        insert into public.branches(id, name, kind, active, updated_at)
        values (btrim(v_item->>'id'), btrim(coalesce(v_item->>'nombre', v_item->>'name')), coalesce(nullif(v_item->>'kind',''),'sucursal'), coalesce((v_item->>'active')::boolean,true), now())
        on conflict (id) do update set name = excluded.name,
          kind = coalesce(nullif(v_item->>'kind',''), public.branches.kind),
          active = excluded.active, updated_at = now();
        v_branches := v_branches + 1;
      end if;
    end loop;
  end if;

  if p_products is not null and jsonb_typeof(p_products) = 'array' then
    for v_item in select value from jsonb_array_elements(p_products) loop
      v_b := btrim(coalesce(v_item->>'branch_id', v_item->>'sucursal',''));
      v_k := lower(coalesce(v_item->>'kind', v_item->>'tipoProducto', 'llantas'));
      if v_k in ('rin','rines') then v_k := 'rines'; else v_k := 'llantas'; end if;
      v_c := btrim(coalesce(v_item->>'codigo',''));
      if v_b <> '' and v_c <> '' and exists(select 1 from public.branches b where b.id = v_b) then
        v_attrs := case when jsonb_typeof(v_item->'attributes') = 'object' then v_item->'attributes'
                        when jsonb_typeof(v_item->'atributos') = 'object' then v_item->'atributos'
                        else '{}'::jsonb end;
        insert into public.products(branch_id, kind, codigo, descripcion, attributes, costo, precio, updated_at)
        values (v_b, v_k, v_c, coalesce(v_item->>'descripcion', v_item->>'descripcion_larga', v_c), v_attrs,
                coalesce(nullif(v_item->>'costo','')::numeric, 0), coalesce(nullif(v_item->>'precio','')::numeric, 0), now())
        on conflict (branch_id, kind, codigo) do update
          set descripcion = excluded.descripcion, attributes = excluded.attributes,
              costo = excluded.costo, precio = excluded.precio, updated_at = now();
        v_products := v_products + 1;
      end if;
    end loop;
  end if;
  return jsonb_build_object('ok', true, 'branches', v_branches, 'products', v_products);
end;
$$;

-- ── RPC: administración de perfiles (solo admin) ────────────────────
-- Fija saldos absolutos de arranque. Se usa UNA sola vez al sembrar la nube
-- desde la matriz (después los saldos solo cambian con eventos idempotentes).
create or replace function public.pw_set_balances(p_balances jsonb)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_item jsonb;
  v_b text;
  v_k text;
  v_c text;
  v_q numeric;
  v_n integer := 0;
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.pw_is_admin() then raise exception 'solo_admin' using errcode = '42501'; end if;
  if p_balances is null or jsonb_typeof(p_balances) <> 'array' then raise exception 'p_balances debe ser un arreglo JSON'; end if;
  if jsonb_array_length(p_balances) > 20000 then raise exception 'demasiados saldos'; end if;
  for v_item in select value from jsonb_array_elements(p_balances) loop
    v_b := btrim(coalesce(v_item->>'branch_id',''));
    v_c := btrim(coalesce(v_item->>'codigo',''));
    v_k := lower(coalesce(v_item->>'kind','llantas'));
    if v_k in ('rin','rines') then v_k := 'rines'; else v_k := 'llantas'; end if;
    begin v_q := coalesce(nullif(v_item->>'qty','')::numeric, 0); exception when others then raise exception 'qty inválido'; end;
    if v_b = '' or v_c = '' or not exists (select 1 from public.branches b where b.id = v_b) then
      raise exception 'saldo inválido en % / %', v_b, v_c;
    end if;
    insert into public.inventory_balances(branch_id, kind, codigo, qty, updated_at)
    values (v_b, v_k, v_c, v_q, now())
    on conflict (branch_id, kind, codigo) do update set qty = excluded.qty, updated_at = now();
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'balances', v_n);
end;
$$;

-- ── RPC: administración de perfiles (solo admin) ────────────────────
create or replace function public.pw_admin_set_profile(
  p_user uuid, p_role text default null, p_branch text default null,
  p_full_name text default null, p_active boolean default null
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_profile public.profiles%rowtype;
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.pw_is_admin() then raise exception 'solo_admin' using errcode = '42501'; end if;
  if p_role is not null and p_role not in ('admin','usuario') then raise exception 'rol inválido'; end if;
  if p_branch is not null and not exists(select 1 from public.branches b where b.id = p_branch) then raise exception 'sucursal inexistente'; end if;
  update public.profiles p
     set role = coalesce(p_role, p.role),
         branch_id = case when p_branch is not null then p_branch else p.branch_id end,
         full_name = coalesce(p_full_name, p.full_name),
         active = coalesce(p_active, p.active),
         updated_at = now()
   where p.id = p_user
   returning * into v_profile;
  if not found then raise exception 'perfil inexistente'; end if;
  return jsonb_build_object('ok', true, 'id', v_profile.id, 'role', v_profile.role, 'branch_id', v_profile.branch_id, 'active', v_profile.active);
end;
$$;

-- ── Permisos de ejecución de RPC/helpers ────────────────────────────
revoke all on function public.pw_is_admin() from public, anon;
revoke all on function public.pw_branch_id() from public, anon;
revoke all on function public.pw_push_events(jsonb) from public, anon;
revoke all on function public.pw_push_documents(jsonb) from public, anon;
revoke all on function public.pw_push_catalog(jsonb, jsonb) from public, anon;
revoke all on function public.pw_set_balances(jsonb) from public, anon;
revoke all on function public.pw_admin_set_profile(uuid, text, text, text, boolean) from public, anon;
revoke all on function public.pw_handle_new_user() from public, anon, authenticated;
grant execute on function public.pw_is_admin() to authenticated;
grant execute on function public.pw_branch_id() to authenticated;
grant execute on function public.pw_push_events(jsonb) to authenticated;
grant execute on function public.pw_push_documents(jsonb) to authenticated;
grant execute on function public.pw_push_catalog(jsonb, jsonb) to authenticated;
grant execute on function public.pw_set_balances(jsonb) to authenticated;
grant execute on function public.pw_admin_set_profile(uuid, text, text, text, boolean) to authenticated;
