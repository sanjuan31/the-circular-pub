revoke all privileges on all tables in schema public from anon, public;
alter default privileges for role postgres in schema public
  revoke all on tables from anon, public;
alter default privileges for role postgres in schema public
  revoke all on functions from anon, public;
alter default privileges for role postgres in schema public
  revoke usage, select on sequences from anon, public;
