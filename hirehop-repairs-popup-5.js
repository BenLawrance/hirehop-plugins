/* HireHop plugin: "Items in repair" pop-up, shown after login.
 * Host on https and add the URL in Settings > Company Settings > Plugins.
 * Add ?repair_popup=1 to any HireHop page address to open it on demand.
 */
(function () {
  "use strict";
  var log = function (m) { console.log("[repairs popup] " + m); };
  log("file loaded (v5)");
  if (/login/i.test(location.pathname)) return log("login page, waiting until you are in");

  // HireHop may not have finished loading when plugins run, so wait up to 15s.
  var tries = 0;
  (function wait() {
    var $ = window.jQuery;
    if ($ && $.fn && $.fn.dialog) return start($);
    if (++tries < 60) return setTimeout(wait, 250);
    log("stopped: " + ($ ? "jQuery UI dialog" : "jQuery") + " not found on this page");
  })();

  function start($) {
  var me = typeof user !== "undefined" && user ? (user.ID || user.id) : null;

  var CFG = {
    currency: "£",
    amberDays: 14,   // 14 to 28 days = amber
    redDays: 28      // over 28 days = red
  };
  // Possible names for "who booked it in". Technician names (USER_NAMES) are
  // deliberately left out: they are not necessarily the person who booked it.
  var USER_KEYS = ["CREATE_USER_NAME", "CREATED_BY_NAME", "CREATED_BY", "CREATOR_NAME", "USER_NAME"];
  var seen = {};     // field names returned by HireHop, for troubleshooting

  // ---- show once per login ----
  var COOKIE = "hh_repair_popup_" + (me || "me");
  var forced = /[?&]repair_popup=1/.test(location.search);
  var fromLogin = /login/i.test(document.referrer);
  var alreadyShown = document.cookie.indexOf(COOKIE + "=1") !== -1;
  if (!forced && !fromLogin && alreadyShown) return log("already shown this browser session; add ?repair_popup=1 to reopen");
  // Clicking a logout link resets it, so the next login shows it again.
  $(document).on("click", "a[href*='logout'], [onclick*='logout']", function () {
    document.cookie = COOKIE + "=; max-age=0; path=/";
  });

  function get(url, data) {
    return $.ajax({ url: url, data: data, dataType: "json" }).then(function (res) {
      if (res && res.error) return $.Deferred().reject("HireHop error " + res.error);
      return res;
    });
  }
  function flatten(r) { return $.extend({}, r, r.cell, r.cells, r.data); }
  function note(name, obj) { if (obj && !seen[name]) seen[name] = Object.keys(obj); }

  // Find the first non-empty value for any of the keys, at any depth.
  function find(obj, keys, depth) {
    if (!obj || typeof obj !== "object" || depth > 4) return null;
    for (var i = 0; i < keys.length; i++) {
      var v = obj[keys[i]];
      if (v !== undefined && v !== null && v !== "" && typeof v !== "object") return v;
    }
    for (var k in obj) {
      if (k === "MAINTENANCE") continue;
      var hit = find(obj[k], keys, (depth || 0) + 1);
      if (hit !== null) return hit;
    }
    return null;
  }

  // The "damaged" list is a tree: one top row per asset, with its history below.
  // Top-row STATUS 2 = in repair, 1 = flagged only.
  function loadRepairs() {
    return get("/modules/maintenance/list.php", { type: "damaged" })
      .then(function (res) {
        return (res.rows || []).map(flatten).filter(function (r) {
          note("list", r);
          return Number(r.level) === 0 && Number(r.STATUS) === 2;
        });
      });
  }

  // Replacement value lives on the stock item, so look up each product once.
  function loadValues(items, progress) {
    var ids = [], i = 0, done = $.Deferred(), KEY = "hh_repair_values", cache = {};
    try { cache = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) {}
    items.forEach(function (r) {
      var c = cache[r.STOCK_ID];
      if (c && Date.now() - c.t < 86400000) r.value = c.v;
      else if (r.STOCK_ID && ids.indexOf(r.STOCK_ID) < 0) ids.push(r.STOCK_ID);
      else if (!r.STOCK_ID) r.checked = true;
    });
    (function next() {
      if (i >= ids.length) return done.resolve(items);
      var id = ids[i++];
      progress();
      get("/modules/stock/list.php", { unq: id }).then(function (res) {
        var row = flatten((res.rows || [])[0] || res);
        note("stock", row);
        var v = parseFloat(String(find(row, ["REPLACE_COST"], 0)).replace(/,/g, ""));
        if (isNaN(v)) return;
        items.forEach(function (r) { if (r.STOCK_ID === id) r.value = v; });
        cache[id] = { v: v, t: Date.now() };
        try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch (e) {}
      }, function (err) {
        log("stock lookup failed: " + (typeof err === "string" ? err : err && err.status));
        return $.Deferred().resolve();
      }).always(function () {
        items.forEach(function (r) { if (r.STOCK_ID === id) r.checked = true; });
        setTimeout(next, 400);
      });
    })();
    return done.promise();
  }

  // "Booked in by": one slow request per item, to stay inside HireHop's rate limit.
  var found = 0, misses = 0;
  function loadUsers(items, i, redraw) {
    if (i >= items.length || i >= 40 || (misses >= 3 && !found)) return redraw(true);
    var r = items[i];
    if (r.by || !r.ASSET_ID) return loadUsers(items, i + 1, redraw);
    function next() { if (r.by) found++; else misses++; setTimeout(function () { loadUsers(items, i + 1, redraw); }, 1500); }
    get("/modules/maintenance/get_maintenance_data.php", { ASSET_ID: r.ASSET_ID, MAINTENANCE_TYPE: 3 })
      .then(function (res) {
        var d = flatten(res);
        note("order", d);
        r.by = find(d, USER_KEYS, 0);
        redraw(false);
        next();
      }, next);
  }

  function daysSince(s) {
    var t = Date.parse(String(s || "").replace(" ", "T") + "Z"); // HireHop stores UTC
    return isNaN(t) ? null : Math.max(0, Math.floor((Date.now() - t) / 86400000));
  }
  function band(d) {
    if (d === null) return ["#e6e6e6", "#777", "Date unknown"];
    if (d > CFG.redDays) return ["#fbdada", "#b3261e", "Over 4 weeks"];
    if (d >= CFG.amberDays) return ["#ffedc2", "#b97800", "2 to 4 weeks"];
    return ["#dcf2dc", "#2e7d32", "Under 2 weeks"];
  }

  function render($box, items, done) {
    items.sort(function (a, b) {
      var av = a.value == null ? -1 : a.value, bv = b.value == null ? -1 : b.value;
      return bv - av || (b.days || 0) - (a.days || 0);
    });
    var scroll = $box.scrollTop();
    $box.empty();
    if (!items.length) { $box.text("Nothing is in repair."); return; }

    var $t = $("<table>").css({ width: "100%", borderCollapse: "collapse", color: "#1d1d1d" });
    var $h = $("<tr>").appendTo($t);
    ["Item", "Barcode", "Fault", "Replacement value", "Time in repair", "Booked in by"].forEach(function (x) {
      $("<th>").text(x).css({ textAlign: "left", padding: "6px 8px", borderBottom: "2px solid #444", background: "#fff" }).appendTo($h);
    });
    items.forEach(function (r) {
      var b = band(r.days);
      var $tr = $("<tr>").css("background", b[0]).attr("title", b[2]).appendTo($t);
      [
        r.TITLE || "(no name)",
        r.BARCODE || "",
        $("<div>").html(r.DESCRIPTION || "").text(),
        r.value == null ? (done || r.checked ? "Not found" : "Loading…") : CFG.currency + r.value.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        r.days === null ? "Unknown" : r.days + (r.days === 1 ? " day" : " days"),
        r.by || (done ? "Not found" : "Loading…")
      ].forEach(function (x, i) {
        $("<td>").text(x).css({
          padding: "6px 8px", borderBottom: "1px solid #fff",
          borderLeft: i === 0 ? "6px solid " + b[1] : "none"
        }).appendTo($tr);
      });
    });
    $box.append($t);
    $box.scrollTop(scroll);

    var missing = items.some(function (r) { return r.value == null || (done && !r.by); });
    if (done && missing) {
      var $p = $("<p>").text("Some details weren't found. Copy the text below to get the plugin adjusted:").appendTo($box);
      $("<textarea readonly>").val(JSON.stringify(seen)).css({ width: "100%", height: "60px" })
        .on("focus", function () { this.select(); }).insertAfter($p);
    }
  }

  $(function () {
    var $box = $("<div>").text("Loading items in repair…");
    var open = true;
    $box.dialog({
      title: "Items in repair",
      modal: true,
      width: Math.min(950, $(window).width() - 30),
      maxHeight: $(window).height() - 60,
      close: function () { open = false; $box.dialog("destroy").remove(); },
      buttons: { Close: function () { $(this).dialog("close"); } }
    });
    document.cookie = COOKIE + "=1; path=/; SameSite=Lax"; // lasts until the browser closes

    loadRepairs().then(function (items) {
      log(items.length + " items in repair");
      items.forEach(function (r) { r.days = daysSince(r.DATE); r.value = null; r.by = find(r, USER_KEYS, 0); });
      var redraw = function () { if (open) render($box, items, false); };
      return loadValues(items, redraw).then(function () {
        redraw();
        loadUsers(items, 0, function (done) { if (open) render($box, items, done); });
      });
    }, function (err) {
      $box.text("Couldn't load the repair list. " + (typeof err === "string" ? err : "HireHop returned " + (err && err.status)) + ". Reload with ?repair_popup=1 to try again.");
    });
  });
  }
})();
