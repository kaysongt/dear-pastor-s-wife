import { normalize, requireReview } from './portal.mjs';
export function address(value) {
  requireReview(
    typeof value === 'string' &&
      value.length <= 254 &&
      /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(value) &&
      !value.includes('..') &&
      !/^\.|\.@/.test(value),
  );
  return normalize(value);
}
export async function booking(data, insert) {
  const keys = ['date', 'email', 'event', 'message', 'name', 'organization'];
  requireReview(Object.keys(data).sort().join() === keys.join());
  for (const k of keys)
    requireReview(
      typeof data[k] === 'string' && data[k].trim() && data[k].length <= (k === 'message' ? 5000 : 254),
    );
  address(data.email);
  requireReview(
    /^\d{4}-\d\d-\d\d$/.test(data.date) && new Date(data.date).toISOString().slice(0, 10) === data.date,
  );
  const saved = await insert(data);
  requireReview(saved?.id && keys.every((k) => saved[k] === data[k]));
  return { kind: 'booking', accepted: true, reference: saved.id };
}
// The private bridge must query both the shared suppression list and Systeme.io.
// No implicit segments, resubscribe operations or success on queued/opaque writes.
export async function subscribe({ email, firstName, track }, systeme, suppressed, segments) {
  email = address(email);
  requireReview(
    typeof firstName === 'string' &&
      firstName.trim() &&
      firstName.length <= 100 &&
      ['partner', 'ministry'].includes(track),
  );
  requireReview(segments?.partner && segments.ministry && segments.partner !== segments.ministry);
  requireReview((await suppressed(email)) === false && (await systeme.unsubscribed(email)) === false);
  const tag = segments[track];
  const id = await systeme.optIn({ email, firstName, tag });
  requireReview(id);
  const contact = await systeme.read(id);
  requireReview(
    contact.email === email &&
      contact.tags.includes(tag) &&
      contact.subscribed === true &&
      (await suppressed(email)) === false &&
      (await systeme.unsubscribed(email)) === false,
  );
  return { accepted: true, kind: 'newsletter', reference: crypto.randomUUID(), track };
}
