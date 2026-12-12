// Run only inside the existing tracker with its shared lock and reference normalizer.
// Nothing opens a workbook here. Only inject an explicitly bound All donations tab.
function registerWriter({ tab, lock, canonical, writeRaw, live }) {
  const headers = [
    'Gift date & time (CT)',
    'Full name',
    'Receipt email',
    'Phone number',
    'Street address',
    'City',
    'State / Province',
    'ZIP / Postal code',
    'Country',
    'Gift amount',
    'Currency',
    'Frequency',
    'Payment method',
    'Payment reference',
    'Payment status',
  ];
  return {
    live,
    tab: tab.getName(),
    appendOnce({ reference, aliases, values }) {
      if (
        tab.getName() !== 'All donations' ||
        values.length !== 15 ||
        values[13] !== reference ||
        !reference ||
        values[14] !== 'Paid'
      )
        throw Error('Invalid register');
      lock.waitLock(15000);
      try {
        const rows = tab.getDataRange().getValues();
        const head = rows.findIndex((row) => headers.every((v, i) => row[i] === v));
        if (head < 0) throw Error('Unexpected columns');
        const keys = new Set([reference, ...aliases].map(canonical));
        if (keys.has('') || keys.has(undefined) || keys.has(null)) throw Error('Unknown reference');
        const matches = rows.slice(head + 1).filter((r) => r[13] && keys.has(canonical(r[13])));
        if (matches.length) {
          if (matches.length !== 1 || Number(matches[0][9]) !== values[9] || matches[0][10] !== values[10])
            throw Error('Review existing payment');
          return 'existing';
        }
        writeRaw(tab, values);
        return 'recorded';
      } finally {
        lock.releaseLock();
      }
    },
  };
}
if (typeof module !== 'undefined') module.exports = registerWriter;
