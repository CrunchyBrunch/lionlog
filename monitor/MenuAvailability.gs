// Runs under dryRunPoll's lock. No GitHub headers, provider requests or redirects.
function lionLogMenuStatus(now, day) {
  const time = minuteOf(now);
  if (time < '06:30' || time >= '23:00') return 'outside-hours';
  const root = 'https://crunchybrunch.github.io/lionlog/';
  function read(path) {
    const r = UrlFetchApp.fetch(root + path, { muteHttpExceptions: true, followRedirects: false });
    const status = r.getResponseCode();
    if (status === 200) return r.getContentText();
    if (status === 404 || status === 410 || status >= 500) return '';
    throw Error('Probe inconclusive');
  }
  function json(path) {
    const text = read('menu-data/v2/' + path);
    try { return JSON.parse(text); } catch { return null; }
  }
  try {
    if (!read('').includes('data-lionlog-shell')) return 'site unavailable';
    const catalog = json('catalog.json');
    if (catalog?.publication?.serviceDate !== day || !Array.isArray(catalog.snapshots)) {
      return 'current menu list unavailable';
    }
    const n = catalog.snapshots.length;
    if (n > 0 && catalog.publication.recognizedEmptySnapshotCount === n
      && catalog.publication.expectedSnapshotCount === n && catalog.publication.publishedSnapshotCount === n
      && catalog.snapshots.every(s => s?.serviceDate === day && s.sourceObservationCount === 0
        && s.publishedObservationCount === 0 && Date.parse(s.freshUntil) > now)) return 'inconclusive';
    const menus = catalog.snapshots.filter(s => s?.serviceDate === day
      && s.publishedObservationCount > 0 && Date.parse(s.freshUntil) > now
      && /^\.\/snapshots\/\d{4}-\d\d-\d\d\/\d+\/[a-z-]+\.json$/.test(s.snapshotUrl));
    if (!menus.length) return 'no current menu items';
    for (const s of menus) {
      const menu = json(s.snapshotUrl.slice(2));
      if (menu?.schemaVersion !== 'lionlog.psu-menu.v2' || menu.query?.serviceDate !== day
        || !s.snapshotId || menu.snapshotId !== s.snapshotId || menu.query.hallId !== s.hallId
        || menu.query.mealPeriodId !== s.mealPeriodId || !(Date.parse(menu.freshUntil) > now)
        || !Array.isArray(menu.stations) || !menu.stations.every(t => Array.isArray(t?.items))) continue;
      const items = menu.stations.flatMap(t => t.items);
      if (items.length === s.publishedObservationCount && items.every(item =>
        typeof item?.name === 'string' && item.name.trim() && typeof item.observationId === 'string'
        && item.observationId.trim())) return 'available';
    }
    return 'menu files unavailable';
  } catch { return 'inconclusive'; }
}

function lionLogMenuNotice(props, now, day, recipient) {
  const key = 'production-menu-health';
  const last = JSON.parse(props.getProperty(key) || '{}');
  const status = lionLogMenuStatus(now, day);
  const consecutive = last.day === day && now > last.at && now - last.at <= 12 * 60000;
  const healthy = status === 'available';
  const failed = !healthy && status !== 'outside-hours' && status !== 'inconclusive';
  const count = failed ? (consecutive && last.count || 0) + 1 : 0;
  const since = count > 1 ? last.since : now;
  const open = !!last.open && !(healthy && consecutive && last.status === 'available');
  const notify = !open && count >= 3 && now - since >= 9 * 60000;
  const state = { day, at: now, status, count, since, open: open || notify };
  if (notify) {
    const pending = 'production-mail-pending';
    requireEvidence(!props.getProperty(pending), 'Prior email outcome requires investigation');
    props.setProperty(pending, JSON.stringify({ day, status, time: now }));
    MailApp.sendEmail(recipient, 'LionLog ' + day + ' - menus down',
      'LionLog failed repeated public menu checks (' + status + ').\nhttps://crunchybrunch.github.io/lionlog/\nhttps://github.com/CrunchyBrunch/lionlog/actions/workflows/daily-publication.yml');
    props.setProperty(key, JSON.stringify(state));
    props.deleteProperty(pending);
  } else {
    props.setProperty(key, JSON.stringify(state));
  }
}
