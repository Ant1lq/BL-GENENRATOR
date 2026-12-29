/* =====================================================================================
   MicroPort Cardioflow — lecture des étiquettes et des boîtes par code-barres
   -------------------------------------------------------------------------------------
   Commun aux pages BL et Dépôts. À partir d'une photo, retrouve tous les matériels visibles :
     • étiquettes et boîtes portant un code UDI / GS1 (Data Matrix des sondes, Code 128 des
       boîtiers et des boîtes) : référence produit (01), fabrication (11), péremption (17), n° de série (21) ;
     • boîtes à codes-barres séparés (REF, SN, péremption, fabrication) : regroupés par boîte.
   Sait aussi redessiner une étiquette propre à partir de ces informations (pour le BL).
   ===================================================================================== */
(function () {
  'use strict';

  var MICROPORT_GTIN = '08031527';                 // préfixe des références MicroPort CRM : les autres marques sont ignorées
  var RE_REF = /^T[A-Z]{2}\d{3}[A-Z0-9](-CLIN)?$/;          // TLD041C, TDF068C, TPM020C, TLT0200…
  var RE_SN = [/^\d{3}[A-Z]{2}[0-9A-F]{3}$/, /^\d{2}[A-Z]{2}\d{6}$/, /^\d{2}[A-Z]\d[A-Z]\d{5}$/, /^[A-Z]{3}\d{6,7}$/]; // 549JH012, 525CR7EA · 68TR103045 · 88S4U02316 · DRG120758, LIN0001322
  var RE_DATE = /^(20\d{2})[-\/.]?(\d{2})[-\/.]?(\d{2})$/;

  function loadZXing() { return window.LocalDB && window.LocalDB.loadZXing ? window.LocalDB.loadZXing() : Promise.resolve(null); }

  function isoFromYYMMDD(e) {
    if (!e || !/^\d{6}$/.test(e)) return '';
    var yy = e.substr(0, 2), mm = parseInt(e.substr(2, 2), 10), dd = parseInt(e.substr(4, 2), 10);
    if (mm < 1 || mm > 12) return '';
    if (dd === 0) dd = new Date(2000 + parseInt(yy, 10), mm, 0).getDate(); // jour « 00 » = fin de mois (norme GS1)
    if (dd < 1 || dd > 31) return '';
    return '20' + yy + '-' + String(mm).padStart(2, '0') + '-' + String(dd).padStart(2, '0');
  }
  // Décode un texte GS1 : avec parenthèses « (01)…(21)… » ou brut avec séparateurs
  function parseGS1(text) {
    if (!text) return null;
    var t = String(text).replace(/^\][A-Za-z]\d/, ''), out = {};
    if (t.indexOf('(') >= 0) {
      var re = /\((\d{2,4})\)([^()\x1d]+)/g, m;
      while ((m = re.exec(t))) out[m[1]] = m[2];
    } else {
      var FIX = { '00': 18, '01': 14, '02': 14, '11': 6, '12': 6, '13': 6, '15': 6, '16': 6, '17': 6, '20': 2 }, i = 0;
      while (i < t.length) {
        if (t[i] === '\x1d') { i++; continue; }
        var ai = t.substr(i, 2); i += 2;
        if (FIX[ai]) { out[ai] = t.substr(i, FIX[ai]); i += FIX[ai]; }
        else { var j = t.indexOf('\x1d', i); if (j < 0) j = t.length; out[ai] = t.substring(i, j); i = j + 1; }
      }
    }
    if (!out['01'] || !/^\d{14}$/.test(out['01'])) return null;
    return { gtin: out['01'], sn: out['21'] ? String(out['21']).toUpperCase().trim() : '', exp: isoFromYYMMDD(out['17']), mfg: isoFromYYMMDD(out['11']), raw: t };
  }
  function gs1Text(r) {
    if (!r.gtin) return '';
    var y = function (iso) { return iso ? iso.slice(2, 4) + iso.slice(5, 7) + iso.slice(8, 10) : ''; };
    return '(01)' + r.gtin + (r.mfg ? '(11)' + y(r.mfg) : '') + (r.exp ? '(17)' + y(r.exp) : '') + (r.sn ? '(21)' + r.sn : '');
  }

  function center(P) { return { x: (P[0].x + P[1].x + P[2].x + P[3].x) / 4, y: (P[0].y + P[1].y + P[2].y + P[3].y) / 4 }; }
  function unionQuad(list) {
    var xs = [], ys = []; list.forEach(function (P) { P.forEach(function (p) { xs.push(p.x); ys.push(p.y); }); });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs), y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
  }

  // Boîtes à codes séparés : chaque n° de série forme un matériel ; la référence et les dates les plus proches lui sont rattachées
  function groupPlain(plain) {
    var sns = plain.filter(function (p) { return p.kind === 'sn'; }), items = [];
    if (!sns.length) return items;
    sns.forEach(function (s) { var P = s.position; s.len = Math.max(Math.hypot(P[1].x - P[0].x, P[1].y - P[0].y), Math.hypot(P[3].x - P[0].x, P[3].y - P[0].y)); });
    var groups = sns.map(function (s) { return { sn: s, refs: [], dates: [] }; });
    plain.forEach(function (p) {
      if (p.kind === 'sn') return;
      var best = null, bd = Infinity;
      groups.forEach(function (g) { var d = Math.hypot(g.sn.c.x - p.c.x, g.sn.c.y - p.c.y); if (d < bd) { bd = d; best = g; } });
      if (best && bd > 2.6 * Math.max(best.sn.len, 1)) best = null;   // trop loin du n° de série : autre boîte
      if (best) (p.kind === 'ref' ? best.refs : best.dates).push({ p: p, d: bd });
    });
    groups.forEach(function (g) {
      g.refs.sort(function (a, b) { return a.d - b.d; });
      var dates = g.dates.map(function (x) { return x.p.value; }).sort(), today = new Date().toISOString().slice(0, 10);
      var exp = '', mfg = '';
      if (dates.length >= 2) { exp = dates[dates.length - 1]; mfg = dates[0]; }
      else if (dates.length === 1) { if (dates[0] >= today) exp = dates[0]; else mfg = dates[0]; }
      var parts = [g.sn.position].concat(g.refs.slice(0, 1).map(function (x) { return x.p.position; }), g.dates.map(function (x) { return x.p.position; }));
      items.push({ plain: true, gtin: '', sn: g.sn.value, exp: exp, mfg: mfg, ref: g.refs.length ? g.refs[0].p.value : '', format: 'linear', position: unionQuad(parts), raw: '' });
    });
    return items;
  }

  /** Tous les matériels MicroPort lisibles sur l'image, sans doublon, dans l'ordre de lecture. */
  async function decodeCanvas(srcCanvas, opts) {
    var Z = await loadZXing();
    if (!Z) return [];
    var maxSide = Math.max(srcCanvas.width, srcCanvas.height), scales = [];
    // opts.live : lecture en continu (caméra) — une seule passe, rapide
    ((opts && opts.live) ? [1600] : [2600, 1500, 900]).forEach(function (target) { var sc = Math.min(1, target / maxSide); if (!scales.some(function (x) { return Math.abs(x - sc) < 0.05; })) scales.push(sc); });
    var gs1 = new Map(), plain = new Map();
    for (var si = 0; si < scales.length; si++) {
      var sc = scales[si];
      try {
        var w = Math.max(1, Math.round(srcCanvas.width * sc)), h = Math.max(1, Math.round(srcCanvas.height * sc));
        var c = document.createElement('canvas'); c.width = w; c.height = h;
        var ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(srcCanvas, 0, 0, w, h);
        var res = await Z.readBarcodes(ctx.getImageData(0, 0, w, h), {
          formats: ['DataMatrix', 'Code128', 'Code39'], tryHarder: true, tryRotate: true, tryInvert: !(opts && opts.live), tryDownscale: !(opts && opts.live), maxNumberOfSymbols: 40
        });
        (res || []).forEach(function (r) {
          if (r.isValid === false || !r.text || !r.position) return;
          var p = r.position, pos = [p.topLeft, p.topRight, p.bottomRight, p.bottomLeft].map(function (pt) { return { x: pt.x / sc, y: pt.y / sc }; });
          var g = parseGS1(r.text);
          if (g) {
            if (g.gtin.indexOf(MICROPORT_GTIN) !== 0) return;          // autre fabricant
            var key = g.gtin + '|' + (g.sn || g.raw);
            if (!gs1.has(key)) { g.format = /matrix/i.test(r.format || '') ? 'dm' : 'linear'; g.position = pos; g.ref = ''; g.plain = false; g.copies = [pos]; gs1.set(key, g); }
            else {
              // Planche d'étiquettes : le même code est imprimé plusieurs fois. On garde chaque exemplaire
              // (positions distinctes) pour choisir le mieux placé et connaître l'écart entre étiquettes.
              var e = gs1.get(key), c1 = center(pos), len = Math.hypot(pos[1].x - pos[0].x, pos[1].y - pos[0].y);
              if (!e.copies.some(function (q) { var cq = center(q); return Math.hypot(cq.x - c1.x, cq.y - c1.y) < Math.max(12, len * 0.35); })) e.copies.push(pos);
            }
            return;
          }
          var t = String(r.text).toUpperCase().trim(), kind = null, value = t, m;
          if (RE_REF.test(t)) kind = 'ref';
          else if ((m = RE_DATE.exec(t))) { kind = 'date'; value = m[1] + '-' + m[2] + '-' + m[3]; }
          else if (RE_SN.some(function (re) { return re.test(t); })) kind = 'sn';
          if (!kind) return;
          var c0 = center(pos), pk = kind + '|' + value + '|' + Math.round(c0.x / (maxSide * 0.04)) + '|' + Math.round(c0.y / (maxSide * 0.04));
          var dupe = false; plain.forEach(function (q) { if (q.kind === kind && q.value === value && Math.hypot(q.c.x - c0.x, q.c.y - c0.y) < maxSide * 0.05) dupe = true; });
          if (!dupe) plain.set(pk, { kind: kind, value: value, position: pos, c: c0 });
        });
      } catch (e) { console.error('Lecture codes-barres :', e); }
    }
    // Plusieurs exemplaires du même code : on retient celui qui est le plus au centre de la photo et
    // entièrement visible (c'est celui que l'on vise), les autres servent à délimiter l'étiquette.
    var W0 = srcCanvas.width, H0 = srcCanvas.height;
    gs1.forEach(function (g) {
      if (!g.copies || g.copies.length < 2) { delete g.copies; return; }
      var score = function (q) {
        var c0 = center(q), m = Math.min(W0, H0) * 0.03, edge = q.some(function (pt) { return pt.x < m || pt.y < m || pt.x > W0 - m || pt.y > H0 - m; });
        return Math.hypot((c0.x - W0 / 2) / W0, (c0.y - H0 / 2) / H0) + (edge ? 1 : 0);
      };
      g.copies.sort(function (a, b) { return score(a) - score(b); });
      g.position = g.copies[0]; g.twins = g.copies.slice(1); g.count = g.copies.length; delete g.copies;
    });
    var known = new Set(); gs1.forEach(function (g) { if (g.sn) known.add(g.sn); });
    // Codes séparés répétés (planche) : un seul matériel par n° de série, le plus au centre de la photo
    var plainBySn = new Map(), cd = function (it) { var c0 = center(it.position); return Math.hypot((c0.x - W0 / 2) / W0, (c0.y - H0 / 2) / H0); };
    groupPlain(Array.from(plain.values())).forEach(function (it) {
      if (!it.sn || known.has(it.sn)) return;
      var o = plainBySn.get(it.sn);
      if (!o) { plainBySn.set(it.sn, it); it.count = 1; return; }
      var n = (o.count || 1) + 1;
      var keep = cd(it) < cd(o) ? it : o;
      ['ref', 'exp', 'mfg', 'model'].forEach(function (k) { if (!keep[k] && (it[k] || o[k])) keep[k] = it[k] || o[k]; });
      keep.count = n; plainBySn.set(it.sn, keep);
    });
    var all = Array.from(gs1.values()).concat(Array.from(plainBySn.values()));
    var band = maxSide * 0.06;
    all.sort(function (a, b) { var ca = center(a.position), cb = center(b.position); return Math.abs(ca.y - cb.y) > band ? ca.y - cb.y : ca.x - cb.x; });
    return all;
  }

  /** Photo (fichier) → canvas plafonné (mémoire du téléphone) */
  function fileToCanvas(file, max) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file), im = new Image();
      im.onload = function () {
        var k = Math.min(1, (max || 3000) / Math.max(im.naturalWidth, im.naturalHeight));
        var c = document.createElement('canvas'); c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
        c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url); resolve(c);
      };
      im.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Image illisible')); };
      im.src = url;
    });
  }

  /* ------------------------------ Étiquette recréée ------------------------------ */

  /* ---------- Data Matrix ECC200 (GS1) : recrée le code-barres de l'étiquette ---------- */
  // Tailles carrées jusqu'à 48×48 (un seul bloc de correction) : [taille, données, correction, régions par côté]
  var DM_SIZES = [[10, 3, 5, 1], [12, 5, 7, 1], [14, 8, 10, 1], [16, 12, 12, 1], [18, 18, 14, 1], [20, 22, 18, 1], [22, 30, 20, 1], [24, 36, 24, 1], [26, 44, 28, 1],
    [32, 62, 36, 2], [36, 86, 42, 2], [40, 114, 48, 2], [44, 144, 56, 2], [48, 174, 68, 2]];
  var GF_EXP = [], GF_LOG = [];
  (function () { var v = 1; for (var i = 0; i < 255; i++) { GF_EXP[i] = v; GF_LOG[v] = i; v <<= 1; if (v & 256) v ^= 301; } })();
  function gfMul(a, b) { return (a && b) ? GF_EXP[(GF_LOG[a] + GF_LOG[b]) % 255] : 0; }
  function rsEcc(data, n) {
    var g = [1];                                    // générateur : (x - α^1)…(x - α^n)
    for (var i = 1; i <= n; i++) { var ng = new Array(g.length + 1).fill(0); for (var j = 0; j < g.length; j++) { ng[j] ^= g[j]; ng[j + 1] ^= gfMul(g[j], GF_EXP[i]); } g = ng; }
    var ecc = new Array(n).fill(0);
    data.forEach(function (d) { var f = d ^ ecc[0]; ecc.shift(); ecc.push(0); for (var k = 0; k < n; k++) ecc[k] ^= gfMul(g[k + 1], f); });
    return ecc;
  }
  // Encodage ASCII : FNC1 en tête (GS1), chiffres par paires, séparateur GS entre champs variables
  function dmCodewords(gs1) {
    var cw = [232], i = 0;
    while (i < gs1.length) {
      var c = gs1.charCodeAt(i), d = gs1.charCodeAt(i + 1);
      if (c >= 48 && c <= 57 && d >= 48 && d <= 57) { cw.push(130 + (c - 48) * 10 + (d - 48)); i += 2; }
      else { cw.push(c + 1); i++; }
    }
    return cw;
  }
  function dmMatrix(gs1) {
    var cw = dmCodewords(gs1), sz = null;
    for (var s = 0; s < DM_SIZES.length; s++) if (DM_SIZES[s][1] >= cw.length) { sz = DM_SIZES[s]; break; }
    if (!sz) return null;
    var size = sz[0], nd = sz[1], ne = sz[2], reg = sz[3];
    if (cw.length < nd) { cw.push(129); while (cw.length < nd) { var r = ((149 * (cw.length + 1)) % 253) + 1, v = 129 + r; cw.push(v > 254 ? v - 254 : v); } }
    cw = cw.concat(rsEcc(cw, ne));
    var R = size / reg - 2, nrow = R * reg, ncol = nrow, M = new Array(nrow * ncol).fill(-1);
    function mod(r, c, pos, bit) {
      if (r < 0) { r += nrow; c += 4 - ((nrow + 4) % 8); }
      if (c < 0) { c += ncol; r += 4 - ((ncol + 4) % 8); }
      M[r * ncol + c] = (cw[pos] >> (8 - bit)) & 1;
    }
    function utah(r, c, p) { mod(r - 2, c - 2, p, 1); mod(r - 2, c - 1, p, 2); mod(r - 1, c - 2, p, 3); mod(r - 1, c - 1, p, 4); mod(r - 1, c, p, 5); mod(r, c - 2, p, 6); mod(r, c - 1, p, 7); mod(r, c, p, 8); }
    function c1(p) { mod(nrow - 1, 0, p, 1); mod(nrow - 1, 1, p, 2); mod(nrow - 1, 2, p, 3); mod(0, ncol - 2, p, 4); mod(0, ncol - 1, p, 5); mod(1, ncol - 1, p, 6); mod(2, ncol - 1, p, 7); mod(3, ncol - 1, p, 8); }
    function c2(p) { mod(nrow - 3, 0, p, 1); mod(nrow - 2, 0, p, 2); mod(nrow - 1, 0, p, 3); mod(0, ncol - 4, p, 4); mod(0, ncol - 3, p, 5); mod(0, ncol - 2, p, 6); mod(0, ncol - 1, p, 7); mod(1, ncol - 1, p, 8); }
    function c3(p) { mod(nrow - 3, 0, p, 1); mod(nrow - 2, 0, p, 2); mod(nrow - 1, 0, p, 3); mod(0, ncol - 2, p, 4); mod(0, ncol - 1, p, 5); mod(1, ncol - 1, p, 6); mod(2, ncol - 1, p, 7); mod(3, ncol - 1, p, 8); }
    function c4(p) { mod(nrow - 1, 0, p, 1); mod(nrow - 1, ncol - 1, p, 2); mod(0, ncol - 3, p, 3); mod(0, ncol - 2, p, 4); mod(0, ncol - 1, p, 5); mod(1, ncol - 3, p, 6); mod(1, ncol - 2, p, 7); mod(1, ncol - 1, p, 8); }
    var pos = 0, rr = 4, cc = 0;
    do {
      if (rr === nrow && cc === 0) c1(pos++);
      if (rr === nrow - 2 && cc === 0 && ncol % 4) c2(pos++);
      if (rr === nrow - 2 && cc === 0 && ncol % 8 === 4) c3(pos++);
      if (rr === nrow + 4 && cc === 2 && !(ncol % 8)) c4(pos++);
      do { if (rr < nrow && cc >= 0 && M[rr * ncol + cc] < 0) utah(rr, cc, pos++); rr -= 2; cc += 2; } while (rr >= 0 && cc < ncol);
      rr += 1; cc += 3;
      do { if (rr >= 0 && cc < ncol && M[rr * ncol + cc] < 0) utah(rr, cc, pos++); rr += 2; cc -= 2; } while (rr < nrow && cc >= 0);
      rr += 3; cc += 1;
    } while (rr < nrow || cc < ncol);
    if (M[nrow * ncol - 1] < 0) { M[nrow * ncol - 1] = 1; M[(nrow - 1) * ncol - 2] = 1; M[(nrow - 1) * ncol - 1] = 0; M[(nrow - 2) * ncol + ncol - 1] = 0; }
    for (var q = 0; q < M.length; q++) if (M[q] < 0) M[q] = 0;
    // symbole complet avec les motifs de repérage de chaque région
    var S = [];
    for (var y = 0; y < size; y++) { S.push(new Array(size).fill(0)); }
    var B = R + 2;
    for (var y2 = 0; y2 < size; y2++) for (var x2 = 0; x2 < size; x2++) {
      var ly = y2 % B, lx = x2 % B;
      if (lx === 0 || ly === B - 1) S[y2][x2] = 1;
      else if (ly === 0) S[y2][x2] = (lx % 2 === 0) ? 1 : 0;
      else if (lx === B - 1) S[y2][x2] = (ly % 2 === 1) ? 1 : 0;
      else { var dr = Math.floor(y2 / B) * R + ly - 1, dc = Math.floor(x2 / B) * R + lx - 1; S[y2][x2] = M[dr * ncol + dc]; }
    }
    return S;
  }
  // Chaîne GS1 brute : (01)(11)(17) à longueur fixe, puis le n° de série (21) en dernier
  function gs1Raw(r) {
    if (!r.gtin || !/^\d{14}$/.test(String(r.gtin))) return '';
    var y = function (iso) { return iso ? iso.slice(2, 4) + iso.slice(5, 7) + iso.slice(8, 10) : ''; };
    return '01' + r.gtin + (r.mfg ? '11' + y(r.mfg) : '') + (r.exp ? '17' + y(r.exp) : '') + (r.sn ? '21' + String(r.sn).toUpperCase() : '');
  }
  function drawDataMatrix(ctx, gs1, x0, y0, px) {
    var S = dmMatrix(gs1); if (!S) return 0;
    var mod = Math.max(2, Math.floor(px / (S.length + 2)));
    ctx.fillStyle = '#fff'; ctx.fillRect(x0, y0, mod * (S.length + 2), mod * (S.length + 2));
    ctx.fillStyle = '#000';
    for (var y = 0; y < S.length; y++) for (var x = 0; x < S.length; x++) if (S[y][x]) ctx.fillRect(x0 + (x + 1) * mod, y0 + (y + 1) * mod, mod, mod);
    return mod * (S.length + 2);
  }


  /* ---------- GS1-128 (code UDI linéaire) ---------- */
  var C128 = ['212222','222122','222221','121223','121322','131222','122213','122312','132212','221213','221312','231212','112232','122132','122231','113222','123122','123221','223211','221132','221231','213212','223112','312131','311222','321122','321221','312212','322112','322211','212123','212321','232121','111323','131123','131321','112313','132113','132311','211313','231113','231311','112133','112331','132131','113123','113321','133121','313121','211331','231131','213113','213311','213131','311123','311321','331121','312113','312311','332111','314111','221411','431111','111224','111422','121124','121421','141122','141221','112214','112412','122114','122411','142112','142211','241211','221114','413111','241112','134111','111242','121142','121241','114212','124112','124211','411212','421112','421211','212141','214121','412121','111143','111341','131141','114113','114311','411113','411311','113141','114131','311141','411131','211412','211214','211232','2331112'];
  // Codes : 100 = passe en B, 99 = passe en C, 102 = FNC1, 104/105 = départ B/C, 106 = arrêt
  function c128Codes(gs1) {
    var parts = gs1.split('\x1d'), out = [], set = null;
    var digitsRun = function (str, i) { var n = 0; while (i + n < str.length && /\d/.test(str[i + n])) n++; return n; };
    parts.forEach(function (part, pi) {
      var i = 0;
      if (pi === 0) { set = digitsRun(part, 0) >= 2 ? 'C' : 'B'; out.push(set === 'C' ? 105 : 104, 102); }
      else out.push(102);
      while (i < part.length) {
        var run = digitsRun(part, i);
        if (run >= 4 || (run >= 2 && set === 'C')) {
          if (set !== 'C') { out.push(99); set = 'C'; }
          var even = run - (run % 2);
          for (var k = 0; k < even; k += 2) out.push(+part.substr(i + k, 2));
          i += even;
        } else {
          if (set !== 'B') { out.push(100); set = 'B'; }
          out.push(part.charCodeAt(i) - 32); i++;
        }
      }
    });
    var sum = out[0]; for (var j = 1; j < out.length; j++) sum += out[j] * j;
    out.push(sum % 103, 106);
    return out;
  }
  function drawGS1_128(ctx, gs1, x0, y0, maxW, h) {
    var codes = c128Codes(gs1), mods = 0;
    codes.forEach(function (c) { C128[c].split('').forEach(function (w) { mods += +w; }); });
    var m = Math.max(1, Math.floor(maxW / (mods + 20))), x = x0 + Math.floor((maxW - m * (mods + 20)) / 2) + 10 * m;
    ctx.fillStyle = '#000';
    codes.forEach(function (c) { var bar = true; C128[c].split('').forEach(function (w) { if (bar) ctx.fillRect(x, y0, m * w, h); x += m * w; bar = !bar; }); });
    return m;
  }

  function frDate(iso) { return iso ? iso.split('-').reverse().join('/') : ''; }
  function fit(ctx, text, maxW, size, weight, family) {
    var s = size; do { ctx.font = weight + ' ' + s + 'px ' + family; s -= 2; } while (ctx.measureText(text).width > maxW && s > 14);
  }
  /** Dessine une étiquette nette à partir des informations lues. info : { model, ref, sn, exp, mfg, gtin } */
  // Code-barres des étiquettes recréées : 'dm' (Data Matrix), 'lin' (GS1-128, UDI linéaire) ou 'both' (réglage de l'app)
  function labelCodeMode() { try { var v = localStorage.getItem('mp_label_code'); return (v === 'dm' || v === 'lin' || v === 'both') ? v : 'both'; } catch (e) { return 'both'; } }
  function drawLabel(info, mode) {
    info = Object.assign({}, info);
    if (!info.gtin && info.model && typeof window.gtinForModel === 'function') info.gtin = window.gtinForModel(info.model) || '';
    var raw = gs1Raw(info); mode = mode || labelCodeMode();
    var withDM = !!raw && mode !== 'lin', withLin = !!raw && mode !== 'dm';
    var DMW = withDM ? 330 : 0, LINH = withLin ? 190 : 0;
    var CW = 1200, W = CW + DMW, H = 430 + LINH, F = '-apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif';
    var c = document.createElement('canvas'); c.width = W; c.height = H;
    var x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
    x.strokeStyle = '#000'; x.lineWidth = 4;
    (function (r) { x.beginPath(); x.moveTo(14 + r, 14); x.arcTo(W - 14, 14, W - 14, H - 14, r); x.arcTo(W - 14, H - 14, 14, H - 14, r); x.arcTo(14, H - 14, 14, 14, r); x.arcTo(14, 14, W - 14, 14, r); x.closePath(); x.stroke(); })(34);
    x.fillStyle = '#000'; x.textBaseline = 'alphabetic';
    x.font = '800 40px ' + F; x.fillText('MicroPort', 52, 84);
    fit(x, info.model || 'Modèle à préciser', 520, 76, '700', F); x.fillText(info.model || 'Modèle à préciser', 52, 190);
    var field = function (label, value, bx, by) {
      x.font = '800 30px ' + F; var lw = x.measureText(label).width + 26;
      x.lineWidth = 3; x.strokeRect(bx, by - 38, lw, 50); x.fillText(label, bx + 13, by);
      fit(x, value || '—', CW - 60 - (bx + lw + 18), 42, '600', F); x.fillText(value || '—', bx + lw + 18, by + 2);
    };
    field('REF', info.ref, 52, 290);
    field('SN', info.sn, 610, 110);
    field('EXP', frDate(info.exp), 610, 200);
    if (info.mfg) field('FAB', frDate(info.mfg), 610, 290);
    var udi = gs1Text(info), yUdi = 356;
    if (withLin) { drawGS1_128(x, raw, 40, 330, CW + DMW - 80, 150); yUdi = 330 + 150 + 38; }
    x.fillStyle = '#000';
    if (udi) { fit(x, udi, (withLin ? W : CW) - 100, 26, '600', F); var tw = x.measureText(udi).width; x.fillText(udi, withLin ? (W - tw) / 2 : 52, yUdi); }
    x.font = 'italic 500 22px ' + F; x.fillStyle = '#444'; x.fillText('Étiquette recréée d’après les codes-barres de la boîte', 52, yUdi + 38);
    if (withDM) drawDataMatrix(x, raw, CW, 50, 280);
    return c;
  }

  window.LabelScan = { loadZXing: loadZXing, parseGS1: parseGS1, gs1Text: gs1Text, decodeCanvas: decodeCanvas, fileToCanvas: fileToCanvas, drawLabel: drawLabel, dmMatrix: dmMatrix, gs1Raw: gs1Raw };
})();
