-- E-Mail-Bestätigung für Chefs und eigene Fahrer, Teil 1: Tabellen und Funktionen.
--
-- Nach dem Passwort bestätigt man auf einem neuen Gerät einen Code aus einer
-- E-Mail. Das Gerät gilt danach 6 Monate, auch nach Ab- und Anmelden. Fremde
-- Fahrer sind nicht betroffen, ihre Zugänge laufen ohnehin ab.
--
-- Warum nicht die MFA von Supabase: Die kann nur Authenticator-App und Telefon.
-- Die Anmeldeadressen der Konten sind außerdem künstlich (lib/username.ts).
--
-- Diese Migration ändert noch KEINE Rechte. Scharf schaltet erst
-- 20261229110000_enforce_mfa.sql, und die darf erst laufen, wenn Functions und
-- App eingespielt sind. Sonst kommt kein Chef und kein Fahrer mehr hinein.
--
-- Notfall: Der einzige Chef hat keinen Zugriff mehr auf sein Postfach. Dann im
-- SQL Editor ausführen, beim nächsten Login gibt er eine neue Adresse ein:
--
--   delete from public.mfa_emails  where user_id = (select id from auth.users where email = '<benutzername>@accounts.translogpro.internal');
--   delete from public.mfa_devices where user_id = (select id from auth.users where email = '<benutzername>@accounts.translogpro.internal');
--
-- Wie alle Migrationen dieses Projekts beliebig oft ausführbar.

-- --- 1. Tabellen --------------------------------------------------------------
-- RLS ohne eine einzige Policy: Kein Client liest oder schreibt hier direkt,
-- alles läuft über die Funktionen unten.

create table if not exists public.mfa_emails (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  verified_at timestamptz not null default now()
);

-- Höchstens ein offener Code je Konto. Die Zeile bleibt nach dem Einlösen
-- stehen, damit die Zähler für das Sendelimit nicht verloren gehen.
create table if not exists public.mfa_codes (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  code_hash text,
  expires_at timestamptz not null,
  attempts integer not null default 0,
  sent_at timestamptz not null default now(),
  window_start timestamptz not null default now(),
  window_sends integer not null default 1
);

create table if not exists public.mfa_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- Nur der Hash: Mit dem Inhalt dieser Tabelle lässt sich kein Gerät nachahmen.
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists mfa_devices_user_id_idx on public.mfa_devices (user_id);

-- Welche Anmeldung über welches Gerät bestätigt ist. session_id steht im JWT
-- und bleibt beim Erneuern des Tokens gleich. Fällt das Gerät weg, fallen
-- seine Sitzungen mit.
create table if not exists public.mfa_sessions (
  session_id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  device_id uuid not null references public.mfa_devices (id) on delete cascade
);
create index if not exists mfa_sessions_device_id_idx on public.mfa_sessions (device_id);
create index if not exists mfa_sessions_user_id_idx on public.mfa_sessions (user_id);

alter table public.mfa_emails enable row level security;
alter table public.mfa_codes enable row level security;
alter table public.mfa_devices enable row level security;
alter table public.mfa_sessions enable row level security;

revoke all on public.mfa_emails, public.mfa_codes, public.mfa_devices, public.mfa_sessions
  from anon, authenticated;

-- --- 2. Hilfsfunktionen ---------------------------------------------------------
create or replace function public.mfa_mask_email(p_email text)
returns text
language sql
immutable
set search_path = public
as $$
  select left(p_email, 1) || '***@' || split_part(p_email, '@', 2);
$$;

-- Ist die Sitzung aus dem JWT über ein noch gültiges Gerät bestätigt?
create or replace function public.mfa_session_ok()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.mfa_sessions s
      join public.mfa_devices d on d.id = s.device_id
     where s.session_id = nullif(auth.jwt() ->> 'session_id', '')::uuid
       and s.user_id = auth.uid()
       and d.user_id = auth.uid()
       and d.expires_at > now()
  );
$$;

-- --- 3. Für die App ---------------------------------------------------------------
-- Die Rolle kommt direkt aus profiles und nicht aus app_role(): Die liefert
-- ohne Bestätigung bald nichts mehr, und genau dann wird diese Auskunft gebraucht.
create or replace function public.mfa_status()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'required', coalesce(
      (select p.role in ('boss', 'driver') from public.profiles p where p.id = auth.uid()),
      false
    ),
    'verified', public.mfa_session_ok(),
    'masked_email', (
      select public.mfa_mask_email(e.email) from public.mfa_emails e where e.user_id = auth.uid()
    )
  );
$$;

-- Neue Anmeldung auf einem schon bestätigten Gerät. Das Token hat 256 Bit
-- Zufall, Durchprobieren ist aussichtslos und braucht keine eigene Bremse.
create or replace function public.mfa_use_device(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  v_device uuid;
begin
  select d.id into v_device
    from public.mfa_devices d
   where d.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
     and d.user_id = auth.uid()
     and d.expires_at > now();

  if v_device is not null and v_session is not null then
    insert into public.mfa_sessions (session_id, user_id, device_id)
    values (v_session, auth.uid(), v_device)
    on conflict (session_id) do update
      set user_id = excluded.user_id, device_id = excluded.device_id;
  end if;

  return public.mfa_status();
end;
$$;

-- --- 4. Für den Chef ----------------------------------------------------------------
-- Mit voller Adresse: Der Chef soll erkennen, wenn dort eine fremde steht.
create or replace function public.boss_list_mfa()
returns table (user_id uuid, email text)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if public.app_role() is distinct from 'boss' then
    raise exception 'Nur der Chef kann das sehen' using errcode = 'insufficient_privilege';
  end if;
  return query select e.user_id, e.email from public.mfa_emails e;
end;
$$;

create or replace function public.boss_reset_mfa(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.app_role() is distinct from 'boss' then
    raise exception 'Nur der Chef kann das zurücksetzen' using errcode = 'insufficient_privilege';
  end if;
  -- Sonst könnte jemand an einem unbeaufsichtigten Gerät die Adresse des
  -- angemeldeten Chefs gegen die eigene tauschen.
  if p_user_id = auth.uid() then
    raise exception 'CANNOT_RESET_SELF' using errcode = 'check_violation';
  end if;

  delete from public.mfa_emails e where e.user_id = p_user_id;
  -- Einen offenen Code entwerten, die Zähler für das Sendelimit aber behalten.
  update public.mfa_codes c set code_hash = null where c.user_id = p_user_id;
  -- Die bestätigten Sitzungen hängen per Cascade daran.
  delete from public.mfa_devices d where d.user_id = p_user_id;
end;
$$;

-- --- 5. Für die Edge Functions (nur service_role) -------------------------------------
-- Beide melden das Ergebnis als Rückgabewert und nicht als Fehler: Eine
-- Exception würde die Zähler wieder zurückrollen.

-- Neuen Code eintragen. Ist schon eine Adresse bestätigt, gilt nur sie: Wer nur
-- das Passwort kennt, darf den Code nicht zu sich umleiten.
create or replace function public.mfa_request_code(
  p_user_id uuid,
  p_email text,
  p_code_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text;
  v_row public.mfa_codes;
begin
  if not exists (
    select 1 from public.profiles p where p.id = p_user_id and p.role in ('boss', 'driver')
  ) then
    return jsonb_build_object('status', 'MFA_NOT_REQUIRED');
  end if;

  -- Zeilensperre auf das Profil: Auch der allererste Code, für den es noch
  -- keine Zeile in mfa_codes gibt, läuft damit nacheinander.
  perform 1 from public.profiles p where p.id = p_user_id for update;

  select e.email into v_email from public.mfa_emails e where e.user_id = p_user_id;
  v_email := coalesce(v_email, lower(btrim(p_email)));
  if v_email is null or v_email = '' then
    return jsonb_build_object('status', 'MFA_EMAIL_REQUIRED');
  end if;

  select c.* into v_row from public.mfa_codes c where c.user_id = p_user_id;
  if found then
    if v_row.sent_at > now() - interval '60 seconds' then
      return jsonb_build_object('status', 'MFA_WAIT');
    end if;
    if v_row.window_start > now() - interval '1 hour' and v_row.window_sends >= 5 then
      return jsonb_build_object('status', 'MFA_TOO_MANY');
    end if;
  end if;

  insert into public.mfa_codes as c (user_id, email, code_hash, expires_at)
  values (p_user_id, v_email, p_code_hash, now() + interval '10 minutes')
  on conflict (user_id) do update
    set email = excluded.email,
        code_hash = excluded.code_hash,
        expires_at = excluded.expires_at,
        attempts = 0,
        sent_at = now(),
        window_start = case when c.window_start > now() - interval '1 hour'
                            then c.window_start else now() end,
        window_sends = case when c.window_start > now() - interval '1 hour'
                            then c.window_sends + 1 else 1 end;

  return jsonb_build_object(
    'status', 'OK', 'email', v_email, 'masked_email', public.mfa_mask_email(v_email)
  );
end;
$$;

-- Code einlösen: Adresse als bestätigt speichern, Gerät für 6 Monate merken und
-- die laufende Sitzung freischalten.
create or replace function public.mfa_redeem_code(
  p_user_id uuid,
  p_session_id uuid,
  p_code_hash text,
  p_token_hash text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.mfa_codes;
  v_known text;
  v_device uuid;
begin
  -- for update: Parallele Versuche zählen einzeln, sonst wären mehr als 5 möglich.
  select c.* into v_row from public.mfa_codes c where c.user_id = p_user_id for update;

  if not found or v_row.code_hash is null or v_row.expires_at <= now() then
    return 'MFA_CODE_EXPIRED';
  end if;
  if v_row.attempts >= 5 then
    return 'MFA_TOO_MANY_ATTEMPTS';
  end if;
  if v_row.code_hash is distinct from p_code_hash then
    update public.mfa_codes c set attempts = c.attempts + 1 where c.user_id = p_user_id;
    return case when v_row.attempts + 1 >= 5 then 'MFA_TOO_MANY_ATTEMPTS' else 'MFA_CODE_WRONG' end;
  end if;

  select e.email into v_known from public.mfa_emails e where e.user_id = p_user_id;
  if v_known is not null and v_known <> v_row.email then
    return 'MFA_CODE_EXPIRED';
  end if;

  update public.mfa_codes c set code_hash = null where c.user_id = p_user_id;

  insert into public.mfa_emails (user_id, email)
  values (p_user_id, v_row.email)
  on conflict (user_id) do nothing;

  -- Abgelaufene Geräte dieses Kontos gleich mit aufräumen.
  delete from public.mfa_devices d where d.user_id = p_user_id and d.expires_at <= now();

  insert into public.mfa_devices (user_id, token_hash, expires_at)
  values (p_user_id, p_token_hash, now() + interval '6 months')
  returning id into v_device;

  insert into public.mfa_sessions (session_id, user_id, device_id)
  values (p_session_id, p_user_id, v_device)
  on conflict (session_id) do update
    set user_id = excluded.user_id, device_id = excluded.device_id;

  return 'OK';
end;
$$;

-- --- 6. Ausführungsrechte -----------------------------------------------------------
-- Supabase vergibt execute auf neue Funktionen von selbst an anon und
-- authenticated, deshalb beide ausdrücklich nennen.
revoke all on function public.mfa_mask_email(text) from public, anon, authenticated;
revoke all on function public.mfa_session_ok() from public, anon, authenticated;

revoke all on function public.mfa_status() from public, anon;
grant execute on function public.mfa_status() to authenticated;
revoke all on function public.mfa_use_device(text) from public, anon;
grant execute on function public.mfa_use_device(text) to authenticated;
revoke all on function public.boss_list_mfa() from public, anon;
grant execute on function public.boss_list_mfa() to authenticated;
revoke all on function public.boss_reset_mfa(uuid) from public, anon;
grant execute on function public.boss_reset_mfa(uuid) to authenticated;

revoke all on function public.mfa_request_code(uuid, text, text) from public, anon, authenticated;
grant execute on function public.mfa_request_code(uuid, text, text) to service_role;
revoke all on function public.mfa_redeem_code(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.mfa_redeem_code(uuid, uuid, text, text) to service_role;

notify pgrst, 'reload schema';
