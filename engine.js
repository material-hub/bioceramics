/* Composition featurizer and tree evaluator, in the browser.
 *
 * This is a line-for-line port of what the paper's Python does: the matminer
 * ElementProperty (magpie), Stoichiometry and ValenceOrbital featurizers, then
 * the scikit-learn tree ensembles. Nothing is approximated. build_site.py runs
 * this file under node against a reference set exported from Python and refuses
 * to publish the site if any feature or any prediction disagrees.
 *
 * Runs in the browser and in node; it touches no DOM.
 */
(function (root) {
  "use strict";

  /* ---------------------------------------------------------------- formula */
  // Reads Sr2Ca4Si4P6O29, K5Na2Ca(PO4)3 and Ca19Mg2(PO4)14 the way pymatgen does.
  function parseFormula(text) {
    var s = String(text).replace(/\s+/g, "");
    if (!s) throw new Error("empty formula");
    var i = 0;

    function group() {
      var out = {};
      while (i < s.length) {
        var c = s[i];
        if (c === "(" || c === "[" || c === "{") {
          i++;
          var inner = group();
          var close = s[i];
          if (close !== ")" && close !== "]" && close !== "}") {
            throw new Error("unclosed bracket in " + text);
          }
          i++;
          var mult = number();
          for (var k in inner) out[k] = (out[k] || 0) + inner[k] * mult;
        } else if (c === ")" || c === "]" || c === "}") {
          return out;
        } else if (c >= "A" && c <= "Z") {
          var sym = c;
          i++;
          while (i < s.length && s[i] >= "a" && s[i] <= "z") sym += s[i++];
          out[sym] = (out[sym] || 0) + number();
        } else {
          throw new Error("cannot read " + JSON.stringify(text) + " at " + c);
        }
      }
      return out;
    }

    function number() {
      var j = i;
      while (i < s.length && ((s[i] >= "0" && s[i] <= "9") || s[i] === ".")) i++;
      return i === j ? 1 : parseFloat(s.slice(j, i));
    }

    var amounts = group();
    if (i < s.length) throw new Error("stray characters in " + text);
    var total = 0, sym;
    for (sym in amounts) {
      if (!(amounts[sym] > 0)) throw new Error("zero amount of " + sym);
      total += amounts[sym];
    }
    if (total <= 0) throw new Error("no atoms in " + text);
    return amounts;
  }

  /* ----------------------------------------------------- weighted statistics */
  // np.average(x, weights=w)
  function wmean(x, w) {
    var s = 0, t = 0;
    for (var i = 0; i < x.length; i++) { s += x[i] * w[i]; t += w[i]; }
    return s / t;
  }

  // PropertyStats.avg_dev: the weighted mean of |x - weighted mean|
  function wavgdev(x, w) {
    var m = wmean(x, w), s = 0, t = 0;
    for (var i = 0; i < x.length; i++) { s += Math.abs(x[i] - m) * w[i]; t += w[i]; }
    return s / t;
  }

  // PropertyStats.mode: the smallest value among the heaviest entries.
  // np.isclose(w, w.max()) with numpy's own rtol and atol.
  function wmode(x, w) {
    var mx = -Infinity, i;
    for (i = 0; i < w.length; i++) if (w[i] > mx) mx = w[i];
    var best = Infinity;
    for (i = 0; i < w.length; i++) {
      if (Math.abs(w[i] - mx) <= 1e-8 + 1e-5 * Math.abs(mx) && x[i] < best) best = x[i];
    }
    return best;
  }

  /* --------------------------------------------------------------- features */
  function Engine(spec) {
    this.spec = spec;
    this.labels = spec.labels;
    this.elements = spec.elements;
    this.nProps = spec.magpie_props.length;
    this.models = {};
    this.domain = {};
  }

  Engine.prototype.featurize = function (formula) {
    var amounts = parseFormula(formula), syms = Object.keys(amounts), i, j;
    var rows = [], w = [], mass = 0, natoms = 0;
    for (i = 0; i < syms.length; i++) {
      var e = this.elements[syms[i]];
      if (!e) throw new Error(syms[i] + " has no entry in the element table");
      rows.push(e);
      w.push(amounts[syms[i]]);
      mass += e.m * amounts[syms[i]];
      natoms += amounts[syms[i]];
    }

    var out = new Float64Array(this.labels.length), at = 0, vals = new Array(rows.length);
    for (j = 0; j < this.nProps; j++) {
      var lo = Infinity, hi = -Infinity;
      for (i = 0; i < rows.length; i++) {
        vals[i] = rows[i].p[j];
        if (vals[i] < lo) lo = vals[i];
        if (vals[i] > hi) hi = vals[i];
      }
      out[at++] = lo;                 // minimum
      out[at++] = hi;                 // maximum
      out[at++] = hi - lo;            // range
      out[at++] = wmean(vals, w);     // mean
      out[at++] = wavgdev(vals, w);   // avg_dev
      out[at++] = wmode(vals, w);     // mode
    }

    // Stoichiometry: the 0-norm is the number of elements, the rest are Lp norms
    // of the atomic fractions.
    var plist = this.spec.p_list;
    for (j = 0; j < plist.length; j++) {
      var p = plist[j];
      if (p === 0) { out[at++] = rows.length; continue; }
      var acc = 0;
      for (i = 0; i < rows.length; i++) acc += Math.pow(w[i] / natoms, p);
      out[at++] = Math.pow(acc, 1 / p);
    }

    // ValenceOrbital, fractions only: the mean electron count in each shell
    // divided by the mean total valence count.
    // a null in the table means the element has no valence data: Python gets
    // NaN there and so does this
    var tot = [];
    for (i = 0; i < rows.length; i++) tot.push(rows[i].v[4] === null ? NaN : rows[i].v[4]);
    var avgTotal = wmean(tot, w);
    for (j = 0; j < 4; j++) {
      var shell = [];
      for (i = 0; i < rows.length; i++) shell.push(rows[i].v[j] === null ? NaN : rows[i].v[j]);
      out[at++] = wmean(shell, w) / avgTotal;
    }

    if (at !== this.labels.length) throw new Error("built " + at + " features");
    var fill = this.spec.nan_fill;
    for (i = 0; i < out.length; i++) if (!isFinite(out[i])) out[i] = fill[i];
    return { x: out, mass_per_atom: mass / natoms, n_atoms: natoms, amounts: amounts };
  };

  /* ------------------------------------------------------------------ trees */
  // One ensemble, as six flat arrays in the order export_site_models.py writes
  // them: feature, threshold, left, right, value, missing_go_to_left.
  Engine.prototype.loadModel = function (name, buffer) {
    var info = this.spec.models[name], n = info.n_nodes, off = 0;
    var m = {
      info: info,
      feature: new Int16Array(buffer, off, n),
    };
    off += n * 2;
    m.threshold = new Float64Array(buffer.slice(off, off + n * 8));
    off += n * 8;
    m.left = new Int32Array(buffer.slice(off, off + n * 4));
    off += n * 4;
    m.right = new Int32Array(buffer.slice(off, off + n * 4));
    off += n * 4;
    m.value = new Float32Array(buffer.slice(off, off + n * 4));
    off += n * 4;
    m.missing = new Uint8Array(buffer, off, n);
    if (off + n !== buffer.byteLength) {
      throw new Error(name + ": expected " + (off + n) + " bytes, got " + buffer.byteLength);
    }
    this.models[name] = m;
    return m;
  };

  Engine.prototype.predict = function (name, x) {
    var m = this.models[name];
    if (!m) throw new Error(name + " is not loaded");
    var info = m.info, offsets = info.offsets, total = 0, t;
    // scikit-learn's forest casts the sample to float32 before it walks a tree,
    // so the comparison has to be made at that precision or a sample sitting
    // close to a threshold takes the other branch. The boosting trees keep
    // float64, which is why only the forests are rounded here.
    var f32 = info.kind === "rf";
    for (t = 0; t < info.n_trees; t++) {
      var node = offsets[t];
      while (m.feature[node] !== -2) {
        var v = x[m.feature[node]];
        if (f32) v = Math.fround(v);
        if (v !== v) node = m.missing[node] ? m.left[node] : m.right[node];
        else node = v <= m.threshold[node] ? m.left[node] : m.right[node];
      }
      total += m.value[node];
    }
    var raw = info.kind === "rf" ? total / info.n_trees : info.baseline + total;
    return info.log10 ? Math.pow(10, raw) : raw;
  };

  /* ------------------------------------------------------- the whole chain */
  // Volume per atom first, then the density it implies, then modulus and
  // hardness with those two appended. inverse_ga.py does exactly this.
  Engine.prototype.evaluate = function (formula, pool) {
    var suffix = pool === "dentin" ? "_dentin" : "";
    var f = this.featurize(formula);
    var vpa = this.predict("volperatom" + suffix, f.x);
    var rho = this.spec.amu_per_a3_to_gcc * f.mass_per_atom / vpa;
    var full = new Float64Array(f.x.length + 2);
    full.set(f.x);
    full[f.x.length] = rho;
    full[f.x.length + 1] = vpa;
    return {
      formula: formula, pool: pool, features: f.x, full: full,
      vol_per_atom: vpa, density: rho,
      E: this.predict("modulus" + suffix, full),
      H: this.predict("hardness" + suffix, full),
    };
  };

  /* ------------------------------------------------- applicability domain */
  Engine.prototype.loadDomain = function (buffer) {
    var meta = this.spec.domain;
    for (var pool in meta) {
      var d = meta[pool], n = d.n, k = this.labels.length;
      this.domain[pool] = {
        meta: d,
        Z: new Float32Array(buffer.slice(d.offset, d.offset + n * k * 4)),
      };
    }
  };

  // The mean distance to the five nearest training points, standardised the
  // same way revision_validation.py standardises them.
  Engine.prototype.domainDistance = function (x, pool) {
    var d = this.domain[pool];
    if (!d) return null;
    var k = this.labels.length, n = d.meta.n, mean = d.meta.mean, scale = d.meta.scale;
    var z = new Float64Array(k), i, j, s;
    for (j = 0; j < k; j++) z[j] = (x[j] - mean[j]) / scale[j];
    // the five smallest squared distances, kept sorted; the square root is
    // taken once at the end so the early exit compares like with like
    var best = [Infinity, Infinity, Infinity, Infinity, Infinity];
    var idx = [-1, -1, -1, -1, -1];
    for (i = 0; i < n; i++) {
      var acc = 0, base = i * k, cut = best[4];
      for (j = 0; j < k; j++) {
        var dd = z[j] - d.Z[base + j];
        acc += dd * dd;
        if (acc >= cut) break;
      }
      if (acc >= cut) continue;
      for (s = 4; s > 0 && best[s - 1] > acc; s--) { best[s] = best[s - 1]; idx[s] = idx[s - 1]; }
      best[s] = acc; idx[s] = i;
    }
    var sum = 0, neighbours = [];
    for (i = 0; i < 5; i++) {
      var dist = Math.sqrt(best[i]);
      sum += dist;
      if (idx[i] >= 0) neighbours.push({ formula: d.meta.formulas[idx[i]], distance: dist });
    }
    return { distance: sum / 5, threshold: d.meta.threshold,
             in_domain: sum / 5 <= d.meta.threshold, neighbours: neighbours };
  };

  var api = { Engine: Engine, parseFormula: parseFormula };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BIO = api;
})(typeof self !== "undefined" ? self : this);
