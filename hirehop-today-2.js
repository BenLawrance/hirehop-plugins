/* HireHop "Today" list, v0.2 (untested against a live account). Read-only. No API token. */
(function () {
  'use strict';
  if (window.top !== window.self) return;              // skip iframes

  var CHASE_DAYS = 7, MAX_PAGES = 10, MAX_ADDRESS_CHECKS = 15;
  var SEEN = 'hhToday.seen';

  var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var day = function (offset) {
    var d = new Date(); d.setDate(d.getDate() + offset);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };
  var dayOf = function (v) { return String(v || '').slice(0, 10); };

  async function get(url) {
    var res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error('HireHop returned ' + res.status);
    var data = await res.json();
    if (data && data.error) throw new Error('HireHop error ' + data.error);
    return data;
  }

  // The exact row layout is unconfirmed, so accept the likely shapes.
  function toJob(row) {
    var c = row.cell || row.cells || row.data || row;
    var id = String(c.ID || c.NUMBER || row.id || '').replace(/\D/g, '');
    if (!id || c.STATUS === undefined) return null;
    return {
      id: id,
      name: c.JOB_NAME || c.COMPANY || c.NAME || 'Unnamed job',
      status: Math.floor(Number(c.STATUS)),
      out: c.OUT_DATE || c.JOB_DATE,
      start: c.JOB_DATE || c.OUT_DATE,
      back: c.RETURN_DATE || c.JOB_END
    };
  }

  async function loadJobs() {
    var jobs = [], truncated = false;
    for (var page = 1; page <= MAX_PAGES; page++) {
      var data = await get('/php_functions/search_list.php?jobs=1&status=0,1,2,3,4,5,6&rows=100&page=' + page);
      var rows = data.rows || [];
      var found = rows.map(toJob).filter(Boolean);
      if (rows.length && !found.length) {
        console.log('[Today] Unrecognised search result:', data);
        throw new Error('Job data is in an unexpected format (see console)');
      }
      jobs = jobs.concat(found);
      if (rows.length < 100) break;
      if (page === MAX_PAGES) truncated = true;
      await wait(1100);                                 // stay under the rate limit
    }
    return { jobs: jobs, truncated: truncated };
  }

  function sections(jobs) {
    var today = day(0), tomorrow = day(1), limit = day(CHASE_DAYS);
    var soon = function (j) { var d = dayOf(j.start); return d >= today && d < limit; };
    var isOut = function (j) { return j.status >= 4 && j.status <= 6; };
    var pick = function (fn) { return jobs.filter(fn); };
    return [
      ['Overdue returns', pick(function (j) { return isOut(j) && dayOf(j.back) && dayOf(j.back) < today; })],
      ['Going out today', pick(function (j) { return j.status >= 2 && j.status <= 4 && dayOf(j.out) === today; })],
      ['Coming back today', pick(function (j) { return isOut(j) && dayOf(j.back) === today; })],
      ['Prep for tomorrow', pick(function (j) { return j.status === 2 && dayOf(j.out) === tomorrow; })],
      ['Chase: still an enquiry', pick(function (j) { return j.status === 0 && soon(j); })],
      ['Unconfirmed (provisional)', pick(function (j) { return j.status === 1 && soon(j); })]
    ];
  }

  async function missingAddresses(jobs) {
    var today = day(0), limit = day(CHASE_DAYS), missing = [];
    var upcoming = jobs.filter(function (j) {
      return j.status >= 1 && j.status <= 3 && dayOf(j.out) >= today && dayOf(j.out) < limit;
    }).sort(function (a, b) { return String(a.out).localeCompare(String(b.out)); });
    for (var i = 0; i < Math.min(upcoming.length, MAX_ADDRESS_CHECKS); i++) {
      await wait(1100);
      var d = await get('/php_functions/job_refresh.php?job=' + upcoming[i].id);
      var weDeliver = Number(d.COLLECT) === 1 || Number(d.COLLECT) === 2;
      if (weDeliver && !String(d.VENUE_ADDRESS || '').trim()) missing.push(upcoming[i]);
    }
    return { jobs: missing, unchecked: Math.max(0, upcoming.length - MAX_ADDRESS_CHECKS) };
  }

  function el(tag, text, css) {
    var e = document.createElement(tag);
    if (text) e.textContent = text;
    if (css) e.style.cssText = css;
    return e;
  }

  function addSection(box, title, jobs) {
    box.appendChild(el('h3', title + ' (' + jobs.length + ')', 'margin:14px 0 4px;font-size:15px'));
    jobs.forEach(function (j) {
      var a = el('a', '#' + j.id + '  ' + j.name + (title === 'Going out today' && j.status < 3 ? '  – NOT PREPPED' : ''),
        'display:block;padding:2px 0;color:#0645ad');
      a.href = '/job.php?id=' + j.id;
      box.appendChild(a);
    });
  }

  async function show() {
    var old = document.getElementById('hh-today');
    if (old) old.remove();
    var box = el('div', '', 'position:fixed;top:60px;right:20px;width:380px;max-height:75vh;overflow:auto;z-index:99999;' +
      'background:#fff;color:#222;border:1px solid #888;border-radius:8px;padding:14px;box-shadow:0 6px 24px rgba(0,0,0,.3);text-align:left');
    box.id = 'hh-today';
    var close = el('button', 'Close', 'float:right');
    close.type = 'button';
    close.onclick = function () { box.remove(); };
    box.appendChild(close);
    box.appendChild(el('h2', 'Today, ' + new Date().toLocaleDateString('en-GB'), 'margin:0;font-size:18px'));
    var status = el('p', 'Loading…');
    box.appendChild(status);
    document.body.appendChild(box);

    try {
      var result = await loadJobs();
      sections(result.jobs).forEach(function (s) { addSection(box, s[0], s[1]); });
      status.textContent = 'Checking delivery addresses…';
      var addr = await missingAddresses(result.jobs);
      addSection(box, 'Missing delivery address', addr.jobs);
      status.textContent = (result.truncated ? 'Warning: job list was cut off. ' : '') +
        (addr.unchecked ? addr.unchecked + ' jobs not address-checked. ' : '');
      box.appendChild(el('p', 'Not yet included: repairs, PAT tests, stock checks. Check these separately.', 'margin-top:14px;font-style:italic'));
      try { sessionStorage.setItem(SEEN, day(0)); } catch (e) {}
    } catch (err) {
      status.textContent = 'Could not load the full list: ' + err.message + '. Do not rely on it.';
      console.error('[Today]', err);
    }
  }

  function start() {
    var button = el('button', 'Today', 'position:fixed;bottom:16px;right:16px;z-index:99998;padding:8px 14px');
    button.type = 'button';
    button.onclick = show;
    document.body.appendChild(button);

    var seen = null;
    try { seen = sessionStorage.getItem(SEEN); } catch (e) {}
    if (seen !== day(0)) show();
  }

  // Plugins can run before the page body exists, so wait for it.
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start);
})();
