export function staffAllowed(user, raw, now = Date.now()) {
  const ids = raw.split(',').map(x => x.trim());
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!ids.length || ids.length > 5 || !ids.every(x => uuid.test(x))) return false;
  const age = now - Date.parse(user?.last_sign_in_at ?? '');
  return !!user?.email_confirmed_at && user.app_metadata?.dpw_role === 'staff'
    && ids.includes(user.id) && age >= 0 && age < 600000;
}
