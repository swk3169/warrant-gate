-- ============================================================================
-- Warrant — local_harness.sql  (LOCAL / TEST ONLY — never deploy this)
--
-- AWS Amplify Gen 3 provides the roles "anon" / "authenticated" and auth.uid().
-- To run schema.sql, seed.sql and test_gate.sql on a plain local PostgreSQL
-- (or PGlite) we emulate just enough of that environment:
--   * roles anon, authenticated
--   * schema auth + auth.uid() -> value of the session setting
--     "request.jwt.claim.sub" (NULL when it is empty, like an anonymous visitor)
-- ============================================================================

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
end
$$;

create schema if not exists auth;

create or replace function auth.uid() returns text
language sql
stable
as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')
$$;

grant usage on schema auth to public;
grant execute on function auth.uid() to public;
