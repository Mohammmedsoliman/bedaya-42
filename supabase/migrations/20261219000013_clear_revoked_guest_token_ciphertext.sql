create or replace function private.clear_revoked_guest_token_ciphertext()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.revoked_at is null and new.revoked_at is not null then
    new.token_ciphertext := null;
  end if;
  return new;
end;
$$;

revoke all on function private.clear_revoked_guest_token_ciphertext() from public, anon, authenticated;

create trigger guest_passes_clear_revoked_token_ciphertext
before update of revoked_at on public.guest_passes
for each row
execute function private.clear_revoked_guest_token_ciphertext();
