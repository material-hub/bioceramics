/* The page: tabs, three virtualised tables, the predictor and the ranking.
 * All the numbers come from the JSON files build_site.py writes out of 01_data,
 * and every prediction is made here in the browser by engine.js.
 */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var D = {};                      // the loaded data files
  var eng = null;                  // the prediction engine
  var loaded = {};                 // which model files are in memory

  function fmt(v, n) {
    if (v === null || v === undefined || !isFinite(v)) return "—";
    var s = Number(v).toFixed(n);
    return /^-0\.?0*$/.test(s) ? s.slice(1) : s;   // no "-0.0"
  }
  function sub(formula) {
    return String(formula).replace(/([A-Za-z\)\]])(\d+(?:\.\d+)?)/g, "$1<sub>$2</sub>");
  }
  var bioKey = null;
  function b64ToBytes(b) {
    var s = atob(b), o = new Uint8Array(s.length), i;
    for (i = 0; i < s.length; i++) o[i] = s.charCodeAt(i);
    return o;
  }
  function fetchBioKey() {
    if (bioKey) return Promise.resolve();
    var db = bioDb();
    if (!db) return Promise.reject(new Error("sign-in service unavailable"));
    return db.collection("config").doc("bioceramics").get().then(function (d) {
      var k = d && d.exists && d.data ? d.data().key : null;
      if (!k) throw new Error("library key not published yet");
      return crypto.subtle.importKey("raw", b64ToBytes(k), "AES-GCM", false, ["decrypt"]);
    }).then(function (ck) { bioKey = ck; });
  }
  function decBuf(buf) {
    var b = new Uint8Array(buf);
    return crypto.subtle.decrypt({ name: "AES-GCM", iv: b.slice(0, 12) }, bioKey, b.slice(12));
  }
  function needKey() { return Promise.reject(new Error("sign in to load the library")); }
  function getJSON(path) {
    if (!bioKey) return needKey();
    return fetch(path + ".enc").then(function (r) {
      if (!r.ok) throw new Error(path + " came back " + r.status);
      return r.arrayBuffer();
    }).then(decBuf).then(function (pt) {
      return JSON.parse(new TextDecoder().decode(pt));
    });
  }
  function getBuf(path) {
    if (!bioKey) return needKey();
    return fetch(path + ".enc").then(function (r) {
      if (!r.ok) throw new Error(path + " came back " + r.status);
      return r.arrayBuffer();
    }).then(decBuf);
  }

  /* ------------------------------------------------------------------ tabs */
  function showView(v) {
    if (!authUser && v !== "account") {
      pendingView = v; v = "account";
      if (authKnown) toast("Sign in to view this page.");
    }
    var bar = $("titlebar"), top = bar.offsetTop + bar.offsetHeight;
    if (currentView() !== v && window.scrollY > top) window.scrollTo({ top: top, behavior: "instant" });
    if (v === "candidates" && authUser && !candPlayed) {
      candPlayed = true; setTimeout(playCandEntrance, 30);
    }
    var go = parseHash().go;
    var i, tabs = document.querySelectorAll(".tab"), views = document.querySelectorAll(".view");
    for (i = 0; i < tabs.length; i++) tabs[i].classList.toggle("on", tabs[i].dataset.v === v);
    for (i = 0; i < views.length; i++) views[i].classList.toggle("on", views[i].id === "view-" + v);
    var on = document.querySelector(".tab.on"), tb = $("tabbar");
    if (on && tb.scrollWidth > tb.clientWidth)
      tb.scrollLeft += on.getBoundingClientRect().left - (tb.clientWidth - on.offsetWidth) / 2;
    writeHash(v);
    ensureForView(v);
    if (go) {
      var t = document.getElementById(go);
      if (window.__twFinishThrough && t) window.__twFinishThrough(t);
      if (t) {
        t.scrollIntoView({ block: "center" });
        setTimeout(function () { t.scrollIntoView({ block: "center" }); }, 400);
      }
    }
  }
  document.addEventListener("click", function (e) {
    var t = e.target.closest ? e.target.closest(".tab") : null;
    if (t) showView(t.dataset.v);
  });

  /* ------------------------------------------------- a virtualised table */
  // cols: [{key, label, w, num, cls, fmt}]
  // spare width is shared out in proportion, so the columns fill the box
  function colStyle(c) { return "flex:" + (c.fix ? 0 : c.w) + " 0 " + c.w + "px"; }
  function Table(headId, viewId, spacerId, cols, onRow) {
    this.cols = cols; this.rows = []; this.sortKey = null; this.sortDir = 1;
    this.head = $(headId); this.view = $(viewId); this.spacer = $(spacerId);
    this.onRow = onRow; this.H = 32;
    var self = this;
    this.head.innerHTML = cols.map(function (c, i) {
      return '<div class="hc' + (c.num ? " num" : "") + '" data-i="' + i +
             '" style="' + colStyle(c) + '">' + c.label + "<i></i></div>";
    }).join("");
    this.head.addEventListener("click", function (e) {
      var h = e.target.closest(".hc"); if (!h) return;
      var c = cols[+h.dataset.i];
      self.sortDir = self.sortKey === c.key ? -self.sortDir : 1;
      self.sortKey = c.key;
      self.sort();
    });
    this.view.addEventListener("scroll", function () { self.draw(); });
    window.addEventListener("resize", function () { self.draw(); });
    this.view.addEventListener("click", function (e) {
      var s = e.target.closest ? e.target.closest(".starbtn") : null;
      if (s) { toggleStar(s.dataset.kind, s.dataset.sid); return; }
      var r = e.target.closest(".trow"); if (r && self.onRow) self.onRow(self.rows[+r.dataset.i]);
    });
  }
  Table.prototype.set = function (rows) {
    this.rows = rows;
    this.spacer.style.height = rows.length * this.H + "px";
    this.view.scrollTop = 0;
    if (this.sortKey) this.sort(); else this.draw();
  };
  Table.prototype.sort = function () {
    var k = this.sortKey, d = this.sortDir;
    var by = (this.cols.filter(function (c) { return c.key === k; })[0] || {}).by;
    this.rows.sort(function (a, b) {
      var x = by ? by(a) : a[k], y = by ? by(b) : b[k];
      if (x === null || x === undefined) return 1;
      if (y === null || y === undefined) return -1;
      if (typeof x === "string") return d * x.localeCompare(y);
      return d * (x - y);
    });
    this.draw();
  };
  Table.prototype.draw = function () {
    // a table filled while its page is hidden has no height yet, so assume a full box
    var top = this.view.scrollTop, h = this.view.clientHeight || 520;
    var hc = this.head.children, key = this.sortKey, dir = this.sortDir;
    this.cols.forEach(function (c, i) {
      hc[i].lastChild.textContent = c.key === key ? (dir > 0 ? " ▲" : " ▼") : ""; });
    this.head.style.paddingRight = Math.max(0, this.view.offsetWidth - this.view.clientWidth) + "px";
    if (!this.rows.length) {
      this.spacer.style.height = "56px";
      this.spacer.innerHTML = '<div class="tempty">Nothing matches. Clear the search or change the filter.</div>';
      return;
    }
    var a = Math.max(0, Math.floor(top / this.H) - 6);
    var b = Math.min(this.rows.length, Math.ceil((top + h) / this.H) + 6);
    var out = [], cols = this.cols;
    for (var i = a; i < b; i++) {
      var r = this.rows[i], cells = "";
      for (var j = 0; j < cols.length; j++) {
        var c = cols[j], v = c.fmt ? c.fmt(r) : r[c.key];
        cells += '<div class="c' + (c.num ? " num" : "") + (c.cls ? " " + c.cls(r) : "") +
                 '" style="' + colStyle(c) + '">' + (v === null || v === undefined ? "—" : v) + "</div>";
      }
      out.push('<div class="trow" data-i="' + i + '" style="top:' + i * this.H + 'px">' + cells + "</div>");
    }
    this.spacer.innerHTML = out.join("");
  };

  /* --------------------------------------------------------------- modal */
  window.closeModal = function () {
    $("detail").classList.remove("on");
    $("modalback").classList.remove("on");
  };
  function openModal(html) {
    $("dbody").innerHTML = html;
    $("detail").classList.add("on");
    $("modalback").classList.add("on");
  }
  document.addEventListener("keydown", function (e) { if (e.key !== "Escape") return;
    closeModal();
    document.querySelectorAll(".pick.open").forEach(function (p) { p.classList.remove("open"); }); });

  /* --------------------------------------------------- design candidates */
  var ctab, cfilter = "all", candPlayed = false;
  function candidateRows() {
    var q = $("csearch").value.trim().toLowerCase();
    return D.candidates.rows.filter(function (r) {
      if (cfilter !== "all" && r.case !== cfilter) return false;
      return !q || r.formula.toLowerCase().indexOf(q) >= 0;
    });
  }
  function playCandEntrance() {
    var ids = ["chip-cand", "chip-train", "chip-enum"];
    for (var i = 0; i < ids.length; i++) { var c = $(ids[i]); if (c) c.textContent = "…"; }
    var rows = [["#view-candidates .vtitle", ".02s"], ["#view-candidates .vsub", ".08s"],
                ["#view-candidates .chips", ".14s"], ["#view-candidates .filterrow", ".2s"],
                ["#ccov", ".26s"]];
    for (var k = 0; k < rows.length; k++) {
      var el = document.querySelector(rows[k][0]);
      if (el) { el.style.setProperty("--d", rows[k][1]); el.classList.add("rise"); }
    }
    updateStats();
    setTimeout(stripRise, 1400);
  }
  function stripRise() {
    var els = document.querySelectorAll("#view-candidates .rise");
    for (var i = 0; i < els.length; i++) els[i].classList.remove("rise");
  }
  function drawCandidates() {
    if (!D.candidates) { if (authUser) startData(); return; }
    var rows = candidateRows();
    ctab.set(rows.slice());
    var inside = rows.filter(function (r) { return r.in_domain; }).length;
    $("ccov").innerHTML = "<b>" + rows.length + "</b> candidates shown. " +
      "<b>" + inside + "</b> of them sit inside the applicability domain of their training pool. " +
      "Click a row for the full record.";
  }
  function candidateModal(r) {
    var t = D.candidates.targets[r.case];
    openModal(
      '<div class="dhead">' + sub(r.formula) +
      '<span class="sub">' + r.case + " candidate, rank " + r.rank + "</span></div>" +
      '<div class="dgrid"><div class="dcol"><h4>Prediction against the target</h4><div class="kv">' +
      row("Young's modulus", fmt(r.E, 1) + " GPa", "target " + t.E + " GPa") +
      row("90 percent interval", fmt(r.E_lo, 1) + " to " + fmt(r.E_hi, 1) + " GPa", "") +
      row("Hardness", fmt(r.H, 2) + " GPa", "target " + t.H + " GPa") +
      row("Density", fmt(r.rho, 3) + " g/cm³", "target " + t.rho + " g/cm³") +
      row("Objective value", fmt(r.obj, 4), "lower is closer") +
      '</div><div class="notebox">Hardness is reported for reference. The Chen-model hardness ' +
      'label carries a mean absolute error as large as the value itself.</div></div>' +
      '<div class="dcol"><h4>Applicability domain</h4><div class="kv">' +
      row("Mean distance to the 5 nearest", fmt(r.ad, 2), "") +
      row("Pool threshold", fmt(r.ad_thr, 2), "99th percentile") +
      row("Inside the domain", r.in_domain ? "yes" : "no", "") +
      '</div><div class="notebox">The distance is measured in the standardised space of the 142 ' +
      'composition descriptors, against the training pool this candidate\'s models were fitted ' +
      'on. A candidate outside the domain is an extrapolation and its interval understates the ' +
      'uncertainty. <a href="#" onclick="window.predictFormula(' +
      JSON.stringify(r.formula).replace(/"/g, "&quot;") + ',' +
      JSON.stringify(D.candidates.pool_of[r.case]).replace(/"/g, "&quot;") +
      ');return false">Open it in the predictor</a>.</div></div></div>');
  }
  function row(k, v, note) {
    return "<div><span>" + k + (note ? ' <i style="color:#9aa3ad">' + note + "</i>" : "") +
           "</span><span>" + v + "</span></div>";
  }

  /* --------------------------------------------------- database compounds */
  var dtab, dpool = "enamel_implant";
  function drawDatabase() {
    if (!bioKey) { if (authUser) startData(); return; }
    if (!D.training) { ensureTraining(drawDatabase); return; }
    var q = $("dsearch").value.trim().toLowerCase(), only = $("dstable").checked;
    var p = D.training[dpool], rows = [];
    for (var i = 0; i < p.rows.length; i++) {
      var r = p.rows[i];
      if (only && !r[6]) continue;
      if (q && r[1].toLowerCase().indexOf(q) < 0 && r[0].toLowerCase().indexOf(q) < 0) continue;
      rows.push({ mpid: r[0], formula: r[1], E: r[2], rho: r[3], vpa: r[4],
                  hull: r[5], stable: r[6] });
    }
    dtab.set(rows);
    $("dcov").innerHTML = "<b>" + rows.length.toLocaleString() + "</b> of " + p.rows.length.toLocaleString() +
      " compounds in the " + (dpool === "dentin" ? "dentin" : "enamel and implant") + " pool. Click a row to run it through the predictor.";
  }

  /* --------------------------------------------------------- the predictor */
  function ensureModels(pool) {
    var suffix = pool === "dentin" ? "_dentin" : "";
    var names = ["volperatom" + suffix, "modulus" + suffix, "hardness" + suffix];
    var todo = names.filter(function (n) { return !loaded[n]; });
    if (!todo.length) return Promise.resolve();
    $("pmsg").textContent = "loading the " + (pool === "dentin" ? "dentin" : "enamel and implant") +
      " models, " + todo.length + " files…";
    return Promise.all(todo.map(function (n) {
      return getBuf("models/" + n + ".bin").then(function (b) {
        eng.loadModel(n, b); loaded[n] = true;
      });
    }));
  }

  function calib(pool, target) {
    for (var i = 0; i < D.calibration.rows.length; i++) {
      var r = D.calibration.rows[i];
      if (r.pool === pool && r.target === target) return r;
    }
    return null;
  }

  window.predictFormula = function (formula, pool) {
    closeModal();
    showView("predict");
    $("pformula").value = formula;
    if (pool) $("ppool").value = pool;
    runPredict();
  };

  function runPredict() {
    var formula = $("pformula").value.trim(), pool = $("ppool").value;
    if (!formula) { $("pmsg").innerHTML = '<span class="err">Type a formula first.</span>'; return; }
    if (!authUser) return;
    if (!bioKey || !eng) { startData(); $("pmsg").textContent = "The library is still loading."; return; }
    $("pgo").disabled = true;
    ensureModels(pool).then(function () {
      var r;
      try {
        r = eng.evaluate(formula, pool);
      } catch (e) {
        $("pmsg").innerHTML = '<span class="err">' + e.message + "</span>";
        $("pcards").innerHTML = ""; $("pdetail").style.display = "none";
        $("pgo").disabled = false;
        return;
      }
      var cE = calib(pool, "youngs_modulus_GPa"), cH = calib(pool, "hardness_GPa");
      var lo = cE ? r.E * cE.lo_mult : null, hi = cE ? r.E * cE.hi_mult : null;
      var dom = eng.domainDistance(r.features, pool);

      $("pmsg").innerHTML = "Predicted with the " +
        (pool === "dentin" ? "dentin" : "enamel and implant") + " models for " +
        sub(formula) + ". " + (dom && !dom.in_domain
          ? '<span class="out">This composition sits outside the applicability domain, so the ' +
            "numbers below are an extrapolation.</span>"
          : "This composition sits inside the applicability domain of the training pool.");

      $("pcards").innerHTML = [
        card("Young's modulus", fmt(r.E, 1), "GPa",
             cE ? "90% interval " + fmt(lo, 1) + " to " + fmt(hi, 1) + " GPa" : ""),
        card("Hardness", fmt(r.H, 2), "GPa",
             cH ? "±" + fmt(cH.q, 1) + " GPa at 90%" : ""),
        card("Density", fmt(r.density, 3), "g/cm³", "from the predicted volume"),
        card("Volume per atom", fmt(r.vol_per_atom, 2), "Å³", "predicted first, feeds the rest"),
      ].join("");

      $("pchain").innerHTML =
        row("1. composition descriptors", "142 values", "magpie, stoichiometry, valence") +
        row("2. volume per atom", fmt(r.vol_per_atom, 3) + " Å³", "composition only") +
        row("3. density", fmt(r.density, 4) + " g/cm³", "1.66054 × mass per atom ÷ volume") +
        row("4. Young's modulus", fmt(r.E, 2) + " GPa", "descriptors + density + volume") +
        row("5. hardness", fmt(r.H, 3) + " GPa", "same inputs");
      $("pnote").innerHTML = cE
        ? "Out of fold, with folds grouped by chemical system and the structural inputs predicted "
          + "from the composition, this modulus model reaches R² = " + fmt(cE.r2, 3)
          + " and a mean absolute error of " + fmt(cE.mae, 1) + " GPa over " + cE.n
          + " compounds. The interval covers " + Math.round(cE.coverage * 100)
          + " percent of held-out compounds."
        : "";

      if (dom) {
        $("pnn").innerHTML = "<tr><th>training composition</th><th class='num'>distance</th></tr>" +
          dom.neighbours.map(function (n) {
            return "<tr><td>" + sub(n.formula) + "</td><td class='num'>" + fmt(n.distance, 2) +
                   "</td></tr>";
          }).join("");
        $("pdom").innerHTML = "Mean distance to the five nearest training compositions is " +
          fmt(dom.distance, 2) + ", against a pool threshold of " + fmt(dom.threshold, 2) +
          ", the 99th percentile of that same distance inside the pool. “In domain” means similar averaged element descriptors, and a composition with no training compound sharing its elements is still an extrapolation.";
      }
      lastPred = { formula: formula, pool: pool, r: r, dom: dom, lo: lo, hi: hi };
      writeHash("predict");
      $("pdetail").style.display = "";
      $("pgo").disabled = false;
    }).catch(function (e) {
      $("pmsg").innerHTML = '<span class="err">' + e.message + "</span>";
      $("pgo").disabled = false;
    });
  }
  function card(lab, big, unit, note) {
    return '<div class="card"><div class="lab">' + lab + '</div><div class="big">' + big +
           ' <span style="font-size:16px;font-weight:400;color:#6b7280">' + unit +
           '</span></div><div class="sub">' + (note || "") + "</div></div>";
  }

  /* ------------------------------------------------------- inverse design */
  var rtab;
  function runRank() {
    if (!bioKey) { if (authUser) startData(); toast("The library is still loading."); return; }
    if (!D.enumeration) { ensureEnumeration(runRank); return; }
    var tE = parseFloat($("tE").value), trho = parseFloat($("trho").value);
    var wE = parseFloat($("wE").value), wr = parseFloat($("wrho").value);
    var space = $("dspace").value;
    if (!isFinite(tE) || !isFinite(trho) || tE <= 0 || trho <= 0) {
      $("rcov").innerHTML = '<span class="err">Give a positive modulus and density target.</span>';
      return;
    }
    // The paper's objective uses weights that sum to one (0.588 on modulus, 0.412 on
    // density for enamel), so the two entered here are scaled the same way and the
    // objective value on screen is on the same footing as the published one.
    if (!isFinite(wE) || wE < 0) wE = 0;
    if (!isFinite(wr) || wr < 0) wr = 0;
    if (wE + wr <= 0) {
      $("rcov").innerHTML = '<span class="err">At least one weight has to be above zero.</span>';
      return;
    }
    var wsum = wE + wr;
    wE = wE / wsum; wr = wr / wsum;
    var src = D.enumeration[space].rows, out = new Array(src.length);
    for (var i = 0; i < src.length; i++) {
      var r = src[i];
      out[i] = { formula: r[0], E: r[1], rho: r[2],
                 obj: wE * Math.abs(r[1] - tE) / tE + wr * Math.abs(r[2] - trho) / trho,
                 dE: r[1] - tE, drho: r[2] - trho };
    }
    out.sort(function (a, b) { return a.obj - b.obj; });
    var top = out.slice(0, 500);
    for (var k = 0; k < top.length; k++) top[k].rank = k + 1;
    rtab.sortKey = null;
    for (var m = 0; m < top.length; m++) top[m].space = space;
    rtabSpace = space;
    lastRank = { rows: top, tE: tE, trho: trho, wE: wE, wr: wr, space: space };
    writeHash("design");
    markPreset(tE, trho, space);
    rtab.set(top);
    $("rcov").innerHTML = "Ranked <b>" + src.length.toLocaleString() + "</b> enumerated " +
      space + " compositions against " + tE + " GPa and " + trho +
      " g/cm³, with the weights scaled to sum to one at " + fmt(wE, 3) +
      " on modulus and " + fmt(wr, 3) + " on density" +
      ". The best objective value is <b>" + fmt(top[0].obj, 4) + "</b> at " +
      sub(top[0].formula) + ", which the model puts at " + fmt(top[0].E, 1) + " GPa and " +
      fmt(top[0].rho, 3) + " g/cm³. The 500 closest are listed. Click a row to run it through the predictor.";
  }



  /* --------------------------------------------------------------- listbox */
  // A native <option> holds text only, so a formula in a dropdown came out flat.
  // Arial Narrow has no Unicode subscript digits (measured against the fallback),
  // so this is a real listbox whose items carry the same <sub> markup as the rest
  // of the page.
  function Pick(id, onChange) {
    this.el = $(id); this.items = []; this.index = 0; this.onChange = onChange;
    this.el.innerHTML = "<button type='button'></button><ul></ul>";
    this.btn = this.el.firstChild; this.list = this.el.lastChild;
    var self = this;
    this.btn.addEventListener("click", function (e) {
      e.stopPropagation();
      var open = self.el.classList.toggle("open");
      document.querySelectorAll(".pick.open").forEach(function (p) {
        if (p !== self.el) p.classList.remove("open"); });
      if (open) { var on = self.list.querySelector("li.on"); if (on) on.scrollIntoView({ block: "nearest" }); }
    });
    this.list.addEventListener("click", function (e) {
      var li = e.target.closest("li"); if (!li) return;
      self.select(+li.dataset.i);
      self.el.classList.remove("open");
    });
  }
  Pick.prototype.set = function (items, index) {
    this.items = items;
    this.list.innerHTML = items.map(function (it, i) {
      return "<li data-i='" + i + "'>" + it.html + "</li>";
    }).join("");
    this.select(index || 0, true);
  };
  Pick.prototype.select = function (i, quiet) {
    if (!this.items.length) return;
    this.index = Math.max(0, Math.min(i, this.items.length - 1));
    // one flex child, or the button's gap opens a space before every <sub>
    this.btn.innerHTML = "<span class='lab'>" + this.items[this.index].html + "</span>";
    var lis = this.list.children;
    for (var k = 0; k < lis.length; k++) lis[k].classList.toggle("on", k === this.index);
    if (!quiet && this.onChange) this.onChange(this.items[this.index].value, this.index);
  };
  Pick.prototype.value = function () {
    return this.items.length ? this.items[this.index].value : null;
  };
  document.addEventListener("click", function () {
    document.querySelectorAll(".pick.open").forEach(function (p) { p.classList.remove("open"); });
  });

  /* ------------------------------------------------ structures and the MLIPs */
  // The viewer is the MatterViz build the Telluride site uses, vendored under
  // pages/structgrid. It announces itself and then takes a CIF by postMessage.
  var sgReady = false, sgPending = null;
  window.addEventListener("message", function (ev) {
    if (ev.origin !== location.origin || !ev.data || ev.data.type !== "structgrid_ready") return;
    sgReady = true;
    if (sgPending) { $("sview").contentWindow.postMessage(sgPending, location.origin); sgPending = null; }
  });
  function showStructure(cif) {
    // The vendored viewer keeps a fast path for trajectory playback: when the CIF it is
    // handed has the same atoms in the same order as the one it already holds, it moves
    // the coordinates on its own object and never repaints. Every trial structure of one
    // candidate looks like that to it, so the drawing froze while the caption changed.
    // Dropping its cached structure makes it parse the CIF it is given.
    try { $("sview").contentWindow.__sgS = null; } catch (e) {}
    var msg = { type: "struct", cif: cif, nparts: 1 };
    if (sgReady) { try { $("sview").contentWindow.postMessage(msg, location.origin); } catch (e) {} }
    else sgPending = msg;
  }

  var candPick = null, seedPick = null, seedKey = null;

  // "Ca2P2O7(0.49) + SiO2(0.27)": subscripts on the formula, not on the fraction
  function phases(s) {
    return String(s).split(" + ").map(function (p) {
      var m = /^(.*)\(([\d.]+)\)$/.exec(p);
      return m ? sub(m[1]) + " (" + m[2] + ")" : sub(p);
    }).join(" + ");
  }
  function drawStructures() {
    if (!bioKey) { if (authUser) startData(); return; }
    if (!D.structures || !D.stability) { ensureStructures(drawStructures); return; }
    var key = candPick.value(), st = D.structures[key], sb = D.stability.rows[key];
    if (!st) return;
    if (seedKey !== key) {
      seedKey = key;
      seedPick.set(st.trials.map(function (t, i) {
        return { value: i, html: "seed " + t.seed + ", " + t.spacegroup + ", " +
                 t.n_sites + " atoms" };
      }), 0);
    }
    var t = st.trials[seedPick.value()];
    $("sgeom").innerHTML = t.spacegroup + " · " + t.n_sites + " atoms · " +
      t.volume_per_atom + " Å³ per atom";
    showStructure(t.cif);

    var models = D.stability.models, lab = D.stability.labels, en = t.energies || {};
    $("stab").innerHTML = "<tr><th>potential</th><th class='num'>this trial</th>" +
      "<th class='num'>reached the force criterion</th>" +
      "<th class='num'>energy above hull</th>" +
      "<th class='num'>converged trials</th><th class='num'>trial spread</th></tr>" +
      models.map(function (m) {
        var d = (sb && sb.models[m]) || {}, e = en[m];
        return "<tr><td>" + lab[m] + "</td><td class='num'>" +
          (e ? fmt(e.e, 3) + " eV/atom" : "—") + "</td><td class='num'>" +
          (e ? (e.conv ? "yes" : (e.nsteps ? "no, " + e.nsteps + " steps" : "no")) : "—") +
          "</td><td class='num'>" +
          (d.ehull === null || d.ehull === undefined ? "—" : fmt(d.ehull, 3) + " eV/atom") +
          "</td><td class='num'>" +
          (d.n_converged === undefined ? "—" : d.n_converged + " of " + d.n_energies) +
          "</td><td class='num'>" +
          (d.spread === null || d.spread === undefined ? "—" : fmt(d.spread, 2) + " eV/atom") +
          "</td></tr>";
      }).join("");

    $("snote").innerHTML = sb
      ? "Chemical system " + sb.chemsys + ". The median energy above the hull across " +
        sb.n_models + " potentials is " + fmt(sb.ehull_median, 3) + " eV/atom, spanning " +
        fmt(sb.ehull_min, 3) + " to " + fmt(sb.ehull_max, 3) +
        ". The consensus decomposition is " + phases(sb.consensus) +
        ". A positive energy above the hull means the potentials prefer that mixture of " +
        "competing phases to the candidate itself. The first column is the energy of the " +
        "selected trial relaxation; the energy above the hull, the converged count and the " +
        "spread are taken over all eight trials of this candidate, so they stay the same " +
        "as the trial selection changes. These compositions have no close relative in the training data; the " + '<a href="#v=methods&go=ad-limits">applicability-domain step</a> lists the gaps.'
      : "";

    var conv = D.stability.converged;
    $("scov").innerHTML = "Showing <b>" + sub(st.formula) + "</b>, " + st.trials.length +
      " relaxed trial structures. Across all 45 candidates the fraction of trials that reached " +
      "the force criterion is " + models.map(function (m) {
        return lab[m] + " " + conv[m][0] + " of " + conv[m][1];
      }).join(", ") + ".";
    renderBars(sb);
  }

  /* ------------------------------------------------------------- methods */
  function drawMethods() {
    var rows = D.calibration.rows.map(function (r) {
      return "<tr><td>" + (r.pool === "dentin" ? "dentin" : "enamel and implant") +
        "</td><td>" + (r.target === "hardness_GPa" ? "hardness" : "Young's modulus") +
        "</td><td class='num'>" + r.n + "</td><td class='num'>" + fmt(r.r2, 3) +
        "</td><td class='num'>" + fmt(r.mae, 2) + " " + r.unit +
        "</td><td class='num'>" + fmt(r.q, 4) +
        "</td><td class='num'>" + Math.round(r.coverage * 100) + "%</td></tr>";
    }).join("");
    $("calib-table").innerHTML =
      "<table class='minitbl'><tr><th>pool</th><th>property</th><th class='num'>compounds</th>" +
      "<th class='num'>R²</th><th class='num'>mean absolute error</th>" +
      "<th class='num'>residual quantile q</th><th class='num'>interval coverage</th></tr>" +
      rows + "</table>";
    // the equations: KaTeX renders them if it loaded, otherwise the TeX stays readable.
    // The methods text types itself out like someone writing, unless the visitor
    // asked for reduced motion or the link carries &static=1.
    function typeset(el) {
      // always the whole page, not just the finished block: the display
      // equations sit as bare text between the blocks, and the renderer only
      // sees what it is pointed at. Rendered equations are elements, so later
      // passes leave them alone.
      var root = $("methods");
      try { root.normalize(); } catch (e) {}
      if (window.renderMathInElement) {
        renderMathInElement(root, { delimiters: [
          { left: "\\[", right: "\\]", display: true },
          { left: "\\(", right: "\\)", display: false }] });
        return true;
      }
      return false;
    }
    (function () {
      var reduce = false;
      try { reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches; }
      catch (e) {}
      if (parseHash().static || reduce || !("IntersectionObserver" in window)) {
        if (!typeset()) window.addEventListener("load", function () { typeset(); });
        return;
      }
      if (document.readyState === "complete") initTypewriter(typeset);
      else window.addEventListener("load", function () { initTypewriter(typeset); });
    })();
  }

  /* ---------------------------------------------------------------- start */
  var dataLoading = null;
  function startData() {
    if (!authUser || dataLoading) return dataLoading;
    dataLoading = fetchBioKey().then(function () {
      return Promise.all([
        getJSON("data/featurizer.json"), getJSON("data/candidates.json"),
        getJSON("data/calibration.json"), getBuf("data/domain.bin"),
      ]);
    }).then(function (r) {
      D.spec = r[0]; D.candidates = r[1]; D.calibration = r[2];
      eng = new BIO.Engine(D.spec);
      eng.loadDomain(r[3]);

    updateStats();

    ctab = new Table("cthead", "ctview", "ctspacer", [
      { key: "_star", label: "saved", w: 62, fix: true, fmt: starFmtC,
        by: function (r) { return savedSet[starKey("c", r.case + "-" + r.rank)] ? 0 : 1; } },
      { key: "case", label: "case", w: 92, cls: function (r) { return "tag-" + r.case; } },
      { key: "rank", label: "rank", w: 62, fix: true, num: true },
      { key: "formula", label: "composition", w: 230, cls: function () { return "formula"; },
        fmt: function (r) { return sub(r.formula); } },
      { key: "E", label: "E (GPa)", w: 92, num: true, fmt: function (r) { return fmt(r.E, 1); } },
      { key: "E_lo", label: "90% interval (GPa)", w: 150, num: true,
        fmt: function (r) { return fmt(r.E_lo, 1) + " – " + fmt(r.E_hi, 1); } },
      { key: "H", label: "H (GPa)", w: 92, num: true, fmt: function (r) { return fmt(r.H, 2); } },
      { key: "rho", label: "ρ (g/cm³)", w: 104, num: true, fmt: function (r) { return fmt(r.rho, 3); } },
      { key: "obj", label: "objective", w: 100, num: true, fmt: function (r) { return fmt(r.obj, 4); } },
      { key: "ad", label: "domain distance", w: 130, num: true,
        fmt: function (r) { return fmt(r.ad, 2) + (r.in_domain ? "" : " ✗"); },
        cls: function (r) { return r.in_domain ? "" : "out"; } },
    ], candidateModal);

    dtab = new Table("dthead", "dtview", "dtspacer", [
      { key: "mpid", label: "identifier", w: 130 },
      { key: "formula", label: "formula", w: 210, cls: function () { return "formula"; },
        fmt: function (r) { return sub(r.formula); } },
      { key: "E", label: "E (GPa)", w: 96, num: true, fmt: function (r) { return fmt(r.E, 1); } },
      { key: "rho", label: "ρ (g/cm³)", w: 110, num: true, fmt: function (r) { return fmt(r.rho, 3); } },
      { key: "vpa", label: "volume/atom (Å³)", w: 140, num: true,
        fmt: function (r) { return fmt(r.vpa, 2); } },
      { key: "hull", label: "E above hull (eV/atom)", w: 170, num: true,
        fmt: function (r) { return fmt(r.hull, 4); } },
      { key: "stable", label: "stable", w: 74, fmt: function (r) { return r.stable ? "yes" : "no"; } },
    ], function (r) { window.predictFormula(r.formula, dpool); });

    rtab = new Table("rthead", "rtview", "rtspacer", [
      { key: "_star", label: "saved", w: 62, fix: true, fmt: starFmtR,
        by: function (r) { return savedSet[starKey("r", (r.space || rtabSpace) + "|" + r.formula)] ? 0 : 1; } },
      { key: "rank", label: "rank", w: 62, fix: true, num: true },
      { key: "formula", label: "composition", w: 240, cls: function () { return "formula"; },
        fmt: function (r) { return sub(r.formula); } },
      { key: "E", label: "E (GPa)", w: 96, num: true, fmt: function (r) { return fmt(r.E, 1); } },
      { key: "dE", label: "E − target", w: 106, num: true, fmt: function (r) { return fmt(r.dE, 1); } },
      { key: "rho", label: "ρ (g/cm³)", w: 110, num: true, fmt: function (r) { return fmt(r.rho, 3); } },
      { key: "drho", label: "ρ − target", w: 106, num: true, fmt: function (r) { return fmt(r.drho, 3); } },
      { key: "obj", label: "objective", w: 104, num: true, fmt: function (r) { return fmt(r.obj, 4); } },
    ], function (r) {
      window.predictFormula(r.formula, $("dspace").value === "dentin" ? "dentin" : "enamel_implant");
    });

    candPick = new Pick("scand", drawStructures);
    seedPick = new Pick("sseed", drawStructures);
    candPick.set(D.candidates.rows.map(function (r) {
      return { value: r.case + "-" + r.rank,
               html: "<span class='tag-" + r.case + "'>" + r.case + " " + r.rank +
                     "</span> &nbsp;" + sub(r.formula) };
    }), 0);
    $("sview").src = "pages/structgrid/index.html";

    drawCandidates();
    drawMethods();
    fillPredictExamples();

    $("csearch").addEventListener("input", drawCandidates);
    $("dsearch").addEventListener("input", drawDatabase);
    $("dstable").addEventListener("change", drawDatabase);
    $("pgo").addEventListener("click", runPredict);
    $("pformula").addEventListener("keydown", function (e) { if (e.key === "Enter") runPredict(); });
    $("ppool").addEventListener("change", function () { if (lastPred) runPredict(); });
    $("dgo").addEventListener("click", runRank);
    document.querySelectorAll("#view-candidates .cpill").forEach(function (b) {
      b.addEventListener("click", function () {
        document.querySelectorAll("#view-candidates .cpill").forEach(function (o) {
          o.classList.toggle("on", o === b); });
        cfilter = b.dataset.case; drawCandidates(); writeHash("candidates");
      });
    });
    document.querySelectorAll("#view-database .cpill").forEach(function (b) {
      b.addEventListener("click", function () {
        document.querySelectorAll("#view-database .cpill").forEach(function (o) {
          o.classList.toggle("on", o === b); });
        dpool = b.dataset.pool; drawDatabase(); writeHash("database");
      });
    });

    $("pmsg").textContent = "Type a formula and press Predict. The models load on first use.";
    initNewUI();
    ensureForView(currentView());
    if (linkedFormula && currentView() === "predict") runPredict();
  }).catch(function (e) {
    document.body.insertAdjacentHTML("afterbegin",
      '<div id="loading" class="err">The site could not load its data (' + e.message + ").</div>");
    dataLoading = null;
  });
  return dataLoading;
  }
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", applyDeepLink);
  else applyDeepLink();

  /* ----------------------------------------------- new in the 2026-09 refresh */
  var lastRank = null, lastPred = null, rtabSpace = "enamel";
  var trainingLoading = null, enumLoading = null, structLoading = null;

  function toast(msg) {
    var t = $("toast");
    if (!t) return;
    t.textContent = msg;
    t.classList.add("on");
    clearTimeout(t._h);
    t._h = setTimeout(function () { t.classList.remove("on"); }, 2200);
  }

  function copyText(s, okmsg) {
    function done() { toast(okmsg || "Copied."); }
    function fallback() {
      try {
        var ta = document.createElement("textarea");
        ta.value = s; ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.select();
        document.execCommand("copy"); document.body.removeChild(ta);
        done();
      } catch (e) { toast("Copy failed: select the text by hand."); }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(s).then(done, fallback);
    } else fallback();
  }

  /* ------------------------------------------------ shareable address bar */
  function parseHash() {
    var h = (location.hash || "").replace(/^#/, ""), out = {};
    if (!h) return out;
    h.split("&").forEach(function (kv) {
      var i = kv.indexOf("=");
      if (i < 0) return;
      try { out[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1)); }
      catch (e) {}
    });
    return out;
  }
  function currentView() {
    var on = document.querySelector(".view.on");
    return on ? on.id.replace("view-", "") : "candidates";
  }
  function writeHash(v) {
    try {
      v = v || currentView();
      var p = ["v=" + encodeURIComponent(v)];
      if (v === "design") {
        p.push("tE=" + encodeURIComponent($("tE").value));
        p.push("trho=" + encodeURIComponent($("trho").value));
        p.push("wE=" + encodeURIComponent($("wE").value));
        p.push("wr=" + encodeURIComponent($("wrho").value));
        p.push("space=" + encodeURIComponent($("dspace").value));
      } else if (v === "predict") {
        p.push("formula=" + encodeURIComponent($("pformula").value.trim()));
        p.push("pool=" + encodeURIComponent($("ppool").value));
      } else if (v === "candidates") {
        p.push("case=" + encodeURIComponent(cfilter));
      } else if (v === "database") {
        p.push("dpool=" + encodeURIComponent(dpool));
      }
      history.replaceState(null, "", location.pathname + location.search + "#" + p.join("&"));
    } catch (e) {}
  }
  var linkedFormula = false;       // the page was opened from a predictor link
  function fillFromHash(h) {
    [["tE", "tE"], ["trho", "trho"], ["wE", "wE"], ["wr", "wrho"], ["space", "dspace"],
     ["formula", "pformula"], ["pool", "ppool"]].forEach(function (p) {
      if (h[p[0]] !== undefined) $(p[1]).value = h[p[0]]; });
  }
  function applyDeepLink() {
    var q = null;
    try { q = new URLSearchParams(location.search); } catch (e) {}
    var h = parseHash();
    var v = (q && q.get("tab")) || h.v || "candidates";
    fillFromHash(h);
    linkedFormula = v === "predict" && !!h.formula;
    if (h.case !== undefined) {
      var cb = document.querySelector('#view-candidates .cpill[data-case="' + h.case + '"]');
      if (cb) cb.click();
    }
    if (h.dpool !== undefined) {
      var db = document.querySelector('#view-database .cpill[data-pool="' + h.dpool + '"]');
      if (db) db.click();
    }
    if (location.search) {
      try { history.replaceState(null, "", location.pathname + location.hash); } catch (e) {}
    }
    if (!$("view-" + v)) v = "candidates";
    showView(v);
  }
  function applyHashView() {
    var h = parseHash();
    if (!h.v || !$("view-" + h.v)) return;
    fillFromHash(h);
    showView(h.v);
    if (h.v === "predict" && h.formula) runPredict();
    if (h.v === "design" && h.tE) rankSoon();
  }

  /* ------------------------------------------------------- lazy data loading */
  function loadFailed(el, e) {
    $(el).innerHTML = '<span class="err">The data failed to load (' + e.message +
      "). Reload the page to try again.</span>";
  }
  function ensureTraining(cb) {
    if (D.training) { if (cb) cb(); return; }
    $("dcov").textContent = "Loading the training compounds…";
    if (!trainingLoading) trainingLoading = getJSON("data/training.json").then(function (t) {
      D.training = t; updateStats();
    });
    trainingLoading.then(function () { if (cb) cb(); },
      function (e) { trainingLoading = null; loadFailed("dcov", e); });
  }
  function ensureEnumeration(cb) {
    if (D.enumeration) { if (cb) cb(); return; }
    $("rcov").textContent = "Loading the enumerated compositions, a large file fetched once per visit…";
    if (!enumLoading) enumLoading = getJSON("data/enumeration.json").then(function (t) {
      D.enumeration = t; updateStats();
    });
    enumLoading.then(function () { if (cb) cb(); },
      function (e) { enumLoading = null; loadFailed("rcov", e); });
  }
  function ensureStructures(cb) {
    if (D.structures && D.stability) { if (cb) cb(); return; }
    $("scov").textContent = "Loading the trial structures and force-field results…";
    if (!structLoading) structLoading = Promise.all(
      [getJSON("data/structures.json"), getJSON("data/stability.json")]).then(function (r) {
        D.structures = r[0]; D.stability = r[1];
      });
    structLoading.then(function () { if (cb) cb(); },
      function (e) { structLoading = null; loadFailed("scov", e); });
  }
  function ensureForView(v) {
    if (!bioKey) { if (authUser) startData(); return; }
    if (!ctab) return;   // the start sequence has not built the tables yet
    if (v === "database") ensureTraining(drawDatabase);
    else if (v === "design") ensureEnumeration(lastRank ? null : rankIfOpen);
    else if (v === "structures") ensureStructures(drawStructures);
  }

  /* ------------------------------------------------- stats, chips, footer */
  function trainCount() {
    if (!D.training) return (window.__COUNTS__ || {}).training || null;
    return D.training.enamel_implant.rows.length + D.training.dentin.rows.length;
  }
  function enumCount() {
    if (!D.enumeration) return (window.__COUNTS__ || {}).enumerated || null;
    return Object.keys(D.enumeration).reduce(function (a, k) {
      return a + D.enumeration[k].rows.length; }, 0);
  }
  function updateStats() {
    if (!authUser) { $("topstats").textContent = "Sign in to view the library."; return; }
    var nc = D.candidates ? D.candidates.rows.length : 0;
    var nt = trainCount(), ne = enumCount();
    $("topstats").textContent = nc + " designed candidates · " +
      (nt === null ? "…" : nt.toLocaleString()) + " training entries · " +
      (ne === null ? "…" : ne.toLocaleString()) +
      " enumerated compositions · predictions run in your browser";
    countUp($("chip-cand"), nc);
    countUp($("chip-train"), nt);
    countUp($("chip-enum"), ne);
    if ($("buildstamp")) $("buildstamp").textContent = window.__BUILD__ || "?";
  }

  /* -------------------------------------------- design presets and CSV export */
  // the implant case uses the enamel decoder's space: there is no separate implant
  // enumeration, only the enamel (eleven-cation) and dentin decoders
  var PRESETS = {
    enamel: { tE: 85, trho: 3.0, space: "enamel" },
    dentin: { tE: 20, trho: 2.1, space: "dentin" },
    implant: { tE: 110, trho: 4.4, space: "enamel" }
  };
  function applyPreset(name) {
    var p = PRESETS[name]; if (!p) return;
    $("tE").value = p.tE; $("trho").value = p.trho; $("dspace").value = p.space;
    writeHash("design");
    rankSoon();
  }
  function markPreset(tE, trho, space) {
    document.querySelectorAll("[data-t]").forEach(function (b) {
      var p = PRESETS[b.dataset.t];
      b.classList.toggle("on", p.tE === tE && p.trho === trho && p.space === space); });
  }
  // the table follows the boxes: every change ranks again after a short pause
  var rankTimer = null;
  function rankIfOpen() { if (currentView() === "design") runRank(); }
  function rankSoon() { clearTimeout(rankTimer); rankTimer = setTimeout(rankIfOpen, 300); }
  // the two weights always sum to one on screen: typing one sets the other
  // (the typed box itself is left alone mid-typing so decimals can be entered;
  // runRank keeps its rescale as a backstop for odd deep-link values)
  function linkWeights(changed) {
    var other = changed === "wE" ? "wrho" : "wE";
    var v = parseFloat($(changed).value);
    if (!isFinite(v)) return;
    $(other).value = Math.round((1 - Math.max(0, Math.min(1, v))) * 1000) / 1000;
    writeHash("design");
  }
  function settleWeights() {
    var v = parseFloat($("wE").value);
    if (!isFinite(v)) v = 0.5;
    v = Math.max(0, Math.min(1, v));
    $("wE").value = v;
    $("wrho").value = Math.round((1 - v) * 1000) / 1000;
    writeHash("design");
  }
  function downloadCSV() {
    if (!lastRank || !lastRank.rows.length) { toast("Rank a target first, then download."); return; }
    var lines = ["rank,formula,E_GPa,dE_GPa,rho_gcc,drho_gcc,objective"];
    lastRank.rows.forEach(function (r) {
      lines.push([r.rank, r.formula, fmt(r.E, 2), fmt(r.dE, 2),
        fmt(r.rho, 3), fmt(r.drho, 3), fmt(r.obj, 4)].join(","));
    });
    var blob = new Blob([lines.join("\n")], { type: "text/csv" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "bioceramics_ranked_E" + lastRank.tE + "_rho" + lastRank.trho + ".csv";
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    toast("Downloaded " + lastRank.rows.length + " ranked rows.");
  }

  /* --------------------------------------- predictor examples and copy buttons */
  function fillPredictExamples() {
    var box = $("pexamples"); if (!box || !D.candidates) return;
    var seen = {}, chips = [];
    D.candidates.rows.forEach(function (r) {
      if (seen[r.case] || chips.length >= 3) return;
      seen[r.case] = true; chips.push(r);
    });
    box.innerHTML = chips.map(function (r, i) {
      return "<button class=\"cpill\" data-ex=\"" + i + "\">Try " + sub(r.formula) + "</button>";
    }).join("");
    box.querySelectorAll("[data-ex]").forEach(function (b) {
      b.addEventListener("click", function () {
        var r = chips[+b.dataset.ex];
        window.predictFormula(r.formula, D.candidates.pool_of[r.case]);
      });
    });
  }
  function copyPrediction() {
    if (!lastPred) { toast("Run a prediction first, then copy."); return; }
    var r = lastPred.r;
    copyText("Bioceramics prediction for " + lastPred.formula + " (" + lastPred.pool + " models): " +
      "E = " + fmt(r.E, 1) + " GPa" +
      (lastPred.lo !== null ? " [90%: " + fmt(lastPred.lo, 1) + " to " + fmt(lastPred.hi, 1) + "]" : "") +
      ", H = " + fmt(r.H, 2) + " GPa, rho = " + fmt(r.density, 3) +
      " g/cm3, " + location.href, "Prediction copied with its link.");
  }
  function copyLink() { writeHash(currentView()); copyText(location.href, "Link copied."); }
  function copyCitation() {
    var t = $("citetext");
    copyText(t ? t.textContent : "", "Citation copied.");
  }

  /* ------------------------------------------------------- trial energy bars */
  function renderBars(sb) {
    var box = $("sbars"); if (!box || !D.stability) return;
    var models = D.stability.models, lab = D.stability.labels;
    var vals = models.map(function (m) {
      var d = (sb && sb.models[m]) || {}, v = d.ehull;
      return (v === null || v === undefined || !isFinite(v)) ? null : v;
    });
    var max = 0, i;
    for (i = 0; i < vals.length; i++)
      if (vals[i] !== null && vals[i] > max) max = vals[i];
    if (!(max > 0)) max = 1;
    var s = '<div class="ehcap">Energy above the hull by potential, eV/atom</div>';
    models.forEach(function (m, k) {
      var v = vals[k], pct = v === null ? 0 : Math.max(0, 100 * v / max);
      s += '<div class="ehrow"><span class="ehlab">' + lab[m] + '</span>' +
        '<span class="ehtrack"><span class="ehfill" data-w="' + pct.toFixed(1) +
        '"></span></span><span class="ehval">' +
        (v === null ? "—" : fmt(v, 3)) + "</span></div>";
    });
    box.innerHTML = s;
    var fills = box.querySelectorAll(".ehfill");
    function grow() {
      for (var j = 0; j < fills.length; j++)
        fills[j].style.width = fills[j].getAttribute("data-w") + "%";
    }
    if (window.requestAnimationFrame)
      requestAnimationFrame(function () { requestAnimationFrame(grow); });
    else setTimeout(grow, 30);
  }

  /* ------------------------------------------------- sign-in, Kosmos-style */
  var auth = null, authUser = null, savedSet = {};
  var pendingView = null, authKnown = false;
  // the sign-in card stays hidden until Firebase has said whether someone is signed in
  function authSettled() { authKnown = true; document.documentElement.classList.remove("auth-wait"); }
  setTimeout(function () { document.documentElement.classList.remove("auth-wait"); }, 5000);
  function authReady() {
    return !!(window.firebase && window.__FIREBASE__ && window.__FIREBASE__.apiKey);
  }
  function initAuth() {
    function start() {
      if (!authReady()) {
        authSettled(); updateStats();
        var m = $("amsg");
        if (m) m.textContent = "Sign-in failed to load. The connection to Google failed. " +
          "Everything else on this page works without it.";
        return;
      }
      try {
        if (!window.firebase.apps.length) window.firebase.initializeApp(window.__FIREBASE__);
        auth = window.firebase.auth();
      } catch (e) {
        authSettled(); updateStats();
        var m2 = $("amsg");
        if (m2) m2.textContent = "Sign-in failed to start. " + e.message;
        return;
      }
      auth.getRedirectResult().catch(function () {}).then(completeEmailLink);
      auth.onAuthStateChanged(function (u) { authSettled(); authUser = u; paintAuth(); });
      readBioStats();
    }
    if (document.readyState === "complete") start();
    else window.addEventListener("load", start);
  }
  function completeEmailLink() {
    if (!auth) return;
    var done = false;
    try { done = auth.isSignInWithEmailLink(location.href); } catch (e) {}
    if (!done) return;
    var email = null;
    try { email = window.localStorage.getItem("bio-email"); } catch (e) {}
    if (!email) {
      showView("account");
      $("amsg").textContent = "Type the same address the link was sent to and press Send sign-in link to finish signing in.";
      return;
    }
    auth.signInWithEmailLink(email, location.href).then(function () {
      try { window.localStorage.removeItem("bio-email"); } catch (e) {}
      try { history.replaceState(null, "", location.pathname + "#v=account"); } catch (e) {}
      toast("Signed in.");
    }).catch(function (e) {
      showView("account");
      $("amsg").textContent = "That link failed. " + e.message;
    });
  }
  function sendEmailLink() {
    if (!auth) { toast("Sign-in is still loading."); return; }
    var email = $("aemail").value.trim();
    if (!email || email.indexOf("@") < 0) {
      $("amsg").textContent = "Type a valid email address first."; return;
    }
    var isLink = false;
    try { isLink = auth.isSignInWithEmailLink(location.href); } catch (e) {}
    if (isLink) {
      auth.signInWithEmailLink(email, location.href).then(function () {
        try { history.replaceState(null, "", location.pathname + "#v=account"); } catch (e) {}
        toast("Signed in.");
      }).catch(function (e) { $("amsg").textContent = "That link failed. " + e.message; });
      return;
    }
    var settings = { url: location.origin + location.pathname + "#v=account", handleCodeInApp: true };
    auth.sendSignInLinkToEmail(email, settings).then(function () {
      try { window.localStorage.setItem("bio-email", email); } catch (e) {}
      $("amsg").textContent = "A sign-in link is on its way to " + email +
        ". Open it in this browser to finish signing in.";
    }).catch(function (e) { $("amsg").textContent = "The link failed to send. " + e.message; });
  }
  function googleSignIn() {
    if (!auth) { toast("Sign-in is still loading."); return; }
    var provider = new window.firebase.auth.GoogleAuthProvider();
    auth.signInWithPopup(provider).catch(function (e) {
      if (e && (e.code === "auth/popup-blocked" || e.code === "auth/popup-closed-by-user" ||
                e.code === "auth/cancelled-popup-request")) {
        try { auth.signInWithRedirect(provider); } catch (e2) { toast("Sign-in failed."); }
      } else {
        $("amsg").textContent = "Google sign-in failed. " + (e.message || e.code || "unknown error");
      }
    });
  }
  function bioDb() {
    try {
      if (window.firebase && window.firebase.firestore && auth) return window.firebase.firestore();
    } catch (e) {}
    return null;
  }
  function countUp(el, to) {
    if (!el) return;
    if (to === null || to === undefined) { el.textContent = "…"; return; }
    to = Math.max(0, Math.round(to));
    var reduce = false;
    try { reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) {}
    var from = parseInt((el.textContent || "").replace(/[^0-9]/g, ""), 10);
    if (!isFinite(from) || from > to) from = 0;
    if (reduce || !window.requestAnimationFrame || from === to) {
      el.textContent = to.toLocaleString(); return;
    }
    var t0 = null;
    function step(ts) {
      if (t0 === null) t0 = ts;
      var k = Math.min(1, (ts - t0) / 900);
      el.textContent = Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3))).toLocaleString();
      if (k < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }
  function readBioStats() {
    var db = bioDb();
    if (!db) return;
    try {
      db.collection("stats").doc("bioceramics").get().then(function (d) {
        var u = 0, v = 0;
        try { if (d && d.exists) { u = d.data().users || 0; v = d.data().visits || 0; } } catch (e) {}
        countUp($("blive-u"), u);
        countUp($("blive-v"), v);
      }).catch(function () {});
    } catch (e) {}
  }
  function bumpBioStats(u) {
    // The Firestore rules refuse reads of users/{uid} from this site, and the count
    // used to wait on that read, so it never ran and the counter stayed at 0. Whether
    // this is the reader's first visit is now kept in this browser, and the stats write
    // (which the rules allow) no longer depends on the users record.
    var db = bioDb();
    if (!db || !u) return;
    try {
      var FV = window.firebase.firestore.FieldValue, key = "bio-counted-" + u.uid, first = true;
      try { first = !window.localStorage.getItem(key); } catch (e) {}
      db.collection("stats").doc("bioceramics").set({
        visits: FV.increment(1),
        users: FV.increment(first ? 1 : 0),
        updated: FV.serverTimestamp()
      }, { merge: true }).then(function () {
        try { window.localStorage.setItem(key, "1"); } catch (e) {}
        readBioStats();
      }).catch(function () {});
      db.collection("users").doc(u.uid).set({
        email: u.email || "", name: u.displayName || "",
        last_bio: FV.serverTimestamp(), n_bio: FV.increment(1), counted_bio: true
      }, { merge: true }).catch(function () {});
    } catch (e) {}
  }
  function savedKey() { return authUser ? "bio-saved-" + authUser.uid : null; }
  function loadSaved() {
    savedSet = {};
    var k = savedKey(); if (!k) return;
    try {
      var raw = window.localStorage.getItem(k);
      if (raw) savedSet = JSON.parse(raw) || {};
    } catch (e) { savedSet = {}; }
  }
  function storeSaved() {
    var k = savedKey(); if (!k) return;
    try { window.localStorage.setItem(k, JSON.stringify(savedSet)); } catch (e) {}
  }
  function paintAuth() {
    var btn = $("signinbtn");
    loadSaved();
    if (authUser) {
      var name = authUser.displayName || (authUser.email || "").split("@")[0] || "Account";
      if (btn) btn.textContent = name;
      $("aout").style.display = "none";
      $("ain").style.display = "";
      $("aname").textContent = authUser.displayName || "Signed in";
      $("amail").textContent = authUser.email || "";
      paintSaved();
      bumpBioStats(authUser);
      startData();
      if ($("tabbar")) $("tabbar").style.display = "";
      if (D.candidates) updateStats();
      if (pendingView) { var pv = pendingView; pendingView = null; showView(pv); }
    } else {
      if (btn) btn.textContent = "Sign in";
      $("aout").style.display = "";
      $("ain").style.display = "none";
      if ($("tabbar")) $("tabbar").style.display = "none";
      updateStats();
      if (currentView() !== "account") showView("account");
    }
    if (ctab) ctab.draw();
    if (rtab) rtab.draw();
  }
  function paintSaved() {
    var keys = Object.keys(savedSet);
    if (!keys.length) {
      $("asaved").innerHTML = '<p class="muted">Nothing saved yet. Press the star on any candidate or ranked row.</p>';
      return;
    }
    $("asaved").innerHTML = "<table class='minitbl'><tr><th>design</th><th>from</th><th></th></tr>" +
      keys.map(function (k) {
        var s = savedSet[k];
        return "<tr><td><a href=\"" + s.href + "\">" + sub(s.label) + "</a></td><td>" + s.via +
          "</td><td><button class=\"btn\" data-unsave=\"" + k + "\">Remove</button></td></tr>";
      }).join("") + "</table>";
    $("asaved").querySelectorAll("[data-unsave]").forEach(function (b) {
      b.addEventListener("click", function () {
        delete savedSet[b.dataset.unsave]; storeSaved(); paintSaved();
        if (ctab) ctab.draw();
        if (rtab) rtab.draw();
      });
    });
  }
  function starKey(kind, id) { return kind + ":" + id; }
  function toggleStar(kind, id) {
    if (!authUser) {
      showView("account");
      toast("Sign in to save designs.");
      return;
    }
    var k = starKey(kind, id);
    if (savedSet[k]) { delete savedSet[k]; }
    else {
      var label = id, href = "#v=candidates", via = "";
      if (kind === "c") {
        var parts = id.split("-"), found = null;
        for (var i = 0; i < D.candidates.rows.length; i++) {
          var r = D.candidates.rows[i];
          if (r.case === parts[0] && String(r.rank) === parts[1]) { found = r; break; }
        }
        if (found) {
          label = found.formula;
          via = found.case + " candidate " + found.rank;
          href = "#v=predict&formula=" + encodeURIComponent(found.formula) +
            "&pool=" + encodeURIComponent(D.candidates.pool_of[found.case]);
        }
      } else {
        var p2 = id.split("|");
        label = p2[1]; via = "ranked list";
        href = "#v=predict&formula=" + encodeURIComponent(p2[1]) +
          "&pool=" + encodeURIComponent(p2[0] === "dentin" ? "dentin" : "enamel_implant");
      }
      savedSet[k] = { label: label, href: href, via: via };
    }
    storeSaved();
    if (kind === "c" && ctab) ctab.draw();
    if (kind === "r" && rtab) rtab.draw();
    if ($("ain").style.display !== "none") paintSaved();
  }
  function starCell(kind, id) {
    var on = !!savedSet[starKey(kind, id)];
    return '<button class="starbtn' + (on ? " on" : "") + '" data-kind="' + kind +
      '" data-sid="' + id + '" title="Save this design">★</button>';
  }
  function starFmtC(r) { return starCell("c", r.case + "-" + r.rank); }
  function starFmtR(r) { return starCell("r", (r.space || rtabSpace) + "|" + r.formula); }

  /* ------------------------------------------------------- wire the new UI */
  function initNewUI() {
    updateStats();
    document.addEventListener("click", function (e) {
      if (!e.target.closest) return;
      var g = e.target.closest("[data-goto]");
      if (g) { showView(g.dataset.goto); return; }
      // delegated, not wired: the typewriter clears and replays the methods
      // blocks, so a directly wired button would be null at boot or dead after
      if (e.target.closest("#citebtn")) copyCitation();
    });
    window.addEventListener("hashchange", applyHashView);
    document.querySelectorAll("[data-t]").forEach(function (b) {
      b.addEventListener("click", function () { applyPreset(b.dataset.t); });
    });
    $("wE").addEventListener("input", function () { linkWeights("wE"); });
    $("wrho").addEventListener("input", function () { linkWeights("wrho"); });
    $("wE").addEventListener("change", settleWeights);
    $("wrho").addEventListener("change", settleWeights);
    ["tE", "trho", "wE", "wrho"].forEach(function (id) { $(id).addEventListener("input", rankSoon); });
    $("dspace").addEventListener("change", rankSoon);
    $("dcsv").addEventListener("click", downloadCSV);
    $("dlink").addEventListener("click", copyLink);
    $("plink").addEventListener("click", copyLink);
    $("pcopy").addEventListener("click", copyPrediction);
  }

  // Sign-in has to be wired at page load. It used to sit at the end of initNewUI,
  // which only runs once the data has loaded, and the data only loads once someone is
  // signed in, so the buttons were never connected and nobody could sign in.
  function initSignIn() {
    $("abtn-google").addEventListener("click", googleSignIn);
    $("abtn-link").addEventListener("click", sendEmailLink);
    $("aemail").addEventListener("keydown", function (e) { if (e.key === "Enter") sendEmailLink(); });
    $("abtn-out").addEventListener("click", function () {
      if (auth) auth.signOut();
    });
    initAuth();
  }
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", initSignIn);
  else initSignIn();


  /* ----------------------------------------- typewriter for the methods page */
  // Each top-level block of #methods types itself out word by word when it scrolls
  // into view. A waiting block keeps its place on the page, so scrolling down reaches
  // the text below at once, and a block that has been scrolled past is simply shown.
  // Clicking the page finishes everything instantly.
  function initTypewriter(typeset) {
    typeset();
    var blocks = Array.prototype.slice.call(
      document.querySelectorAll("#methods > h3, #methods > p, #methods > div, #methods > ol"));
    var caret = document.createElement("span");
    caret.className = "tw-caret";
    var queue = [], busy = false;
    function flatten(nodes, out) {
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (n.nodeType === 3) {
          var parts = n.nodeValue.match(/\S+\s*|\s+/g) || [];
          for (var k = 0; k < parts.length; k++) out.push({ text: parts[k] });
        } else if (n.nodeType === 1) {
          if (/katex/.test(n.className) || n.tagName === "TABLE" || n.tagName === "BUTTON") {
            out.push({ whole: n.cloneNode(true) });
          } else {
            out.push({ open: n.cloneNode(false) });
            flatten(n.childNodes, out);
            out.push({ close: true });
          }
        }
      }
      return out;
    }
    function show(b) {
      var st = b._tw;
      clearTimeout(st.timer);
      if (st.html !== null) b.innerHTML = st.html;
      st.html = null; st.done = true;
      b.style.minHeight = "";
      b.classList.remove("tw-wait");
    }
    function inView(b) {
      var r = b.getBoundingClientRect();
      return r.height > 0 && r.bottom > 0 && r.top < window.innerHeight;
    }
    function play(b) {
      busy = true;
      var st = b._tw, ops = flatten(b.childNodes, []), stack = [b], i = 0;
      b.style.minHeight = b.offsetHeight + "px";
      st.html = b.innerHTML;
      b.innerHTML = "";
      b.classList.remove("tw-wait");
      (function tick() {
        for (var n = 0; n < 3 && i < ops.length; n++, i++) {
          var op = ops[i], top = stack[stack.length - 1];
          if (op.text !== undefined) top.appendChild(document.createTextNode(op.text));
          else if (op.whole) top.appendChild(op.whole);
          else if (op.open) { top.appendChild(op.open); stack.push(op.open); }
          else stack.pop();
        }
        if (i < ops.length && inView(b)) {
          stack[stack.length - 1].appendChild(caret);
          st.timer = setTimeout(tick, 16);
          return;
        }
        show(b);
        busy = false;
        pump();
      })();
    }
    function pump() {
      while (!busy && queue.length) {
        var b = queue.shift();
        if (b._tw.done) continue;
        if (inView(b)) play(b); else show(b);
      }
    }
    blocks.forEach(function (b) {
      b._tw = { html: null, done: false, timer: 0 };
      b.classList.add("tw-wait");
    });
    var obs = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting && !en.target._tw.done) queue.push(en.target);
      });
      pump();
    });
    blocks.forEach(function (b) { obs.observe(b); });
    $("methods").addEventListener("click", function () {
      blocks.forEach(function (b) { if (!b._tw.done) show(b); });
      busy = false; queue = [];
    });
    window.__twFinishThrough = function (el) {
      for (var i = 0; i < blocks.length; i++) {
        if (!blocks[i]._tw.done) show(blocks[i]);
        if (blocks[i].contains(el)) break;
      }
      busy = false;
      pump();
    };
  }

})();
