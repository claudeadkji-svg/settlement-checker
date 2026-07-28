/* 정산 대사 체크 — 캡쳐 OCR 자동 인식.
 * 추출 로직(extract)은 순수 함수로 분리되어 단독 테스트 가능. */
(function (g) {
  "use strict";

  var MEDIA_HDR = /매체|media/i;
  // 금액 열 후보 — 앞선 패턴이 우선 (Gross가 있으면 Net·금액 등 다른 열보다 Gross를 사용)
  var AMOUNT_HDRS = [/gross/i, /금액|청구|정산액|정산금|광고비|비용|집행액/];
  var TOTAL_ROW = /합계|총계|소계|총액|총\s*금액/;
  var DATE_LIKE = /^\d{4}[-./]\d{1,2}[-./]\d{1,2}\.?$|^20\d{6}$|^20\d{2}$/;

  // 토큰 → 금액(정수 원) 또는 null. "1,234,567" / "1234567" / 뒤에 '원' 허용.
  // 4자리 미만 순수 숫자는 건수·순번일 가능성이 높아 금액으로 보지 않는다.
  function tokenAmount(text) {
    var s = String(text).replace(/원$/, "").trim();
    if (DATE_LIKE.test(s)) return null;
    if (/^\d{1,3}(,\d{3})+$/.test(s)) return parseInt(s.replace(/,/g, ""), 10);
    if (/^\d{4,}$/.test(s)) return parseInt(s, 10);
    return null;
  }
  function hasLetter(t) { return /[가-힣a-zA-Z]/.test(t); }
  function center(w) { return (w.x0 + w.x1) / 2; }
  // OCR이 글자 단위로 쪼갠 단어들을 간격 기준으로 합침 (간격이 글자 높이의 절반 이하면 붙여씀)
  function joinWords(ws) {
    var sorted = ws.slice().sort(function (a, b) { return a.x0 - b.x0; });
    var out = "", prev = null;
    sorted.forEach(function (w) {
      if (prev) {
        var h = Math.max(prev.y1 - prev.y0, w.y1 - w.y0, 1);
        if (w.x0 - prev.x1 > h * 0.5) out += " ";
      }
      out += w.text;
      prev = w;
    });
    return out.trim();
  }
  function minConf(ws) {
    return ws.reduce(function (m, w) { return Math.min(m, w.conf == null ? 100 : w.conf); }, 100);
  }

  // 줄의 단어들을 이어붙인 텍스트에서 패턴을 찾아, 해당 글자를 이루는 단어들의 좌표 합집합을 반환
  // (OCR이 "매체사"를 "매/체/사"로 쪼개 인식하는 경우에 대응)
  function findAnchor(words, regex) {
    var joined = "", map = [];
    words.forEach(function (w, wi) {
      for (var c = 0; c < w.text.length; c++) map.push(wi);
      joined += w.text;
    });
    var m = joined.match(regex);
    if (!m || m.index == null) return null;
    var wStart = map[m.index], wEnd = map[m.index + m[0].length - 1];
    if (wStart == null || wEnd == null) return null;
    var x0 = Infinity, x1 = -Infinity;
    for (var wi = wStart; wi <= wEnd; wi++) { x0 = Math.min(x0, words[wi].x0); x1 = Math.max(x1, words[wi].x1); }
    return { x0: x0, x1: x1, wStart: wStart, wEnd: wEnd };
  }

  // lines: [{words:[{text,x0,x1,y0,y1,conf}]}] (OCR 결과를 단순화한 형태)
  // → { rows:[{media, amount, amountRaw, conf}], mode:'header'|'auto', skippedTotals }
  function extract(lines) {
    var headerIdx = -1, mediaW = null, amountW = null;
    for (var i = 0; i < lines.length; i++) {
      var words = lines[i].words.filter(function (w) { return String(w.text || "").trim() !== ""; });
      if (!words.length) continue;
      var mA = findAnchor(words, MEDIA_HDR);
      if (!mA) continue;
      var aA = null;
      for (var h = 0; h < AMOUNT_HDRS.length && !aA; h++) {
        var cand = findAnchor(words, AMOUNT_HDRS[h]);
        if (cand && (cand.wStart > mA.wEnd || cand.wEnd < mA.wStart)) aA = cand;
      }
      if (aA) { headerIdx = i; mediaW = mA; amountW = aA; break; }
    }
    var mode = headerIdx >= 0 ? "header" : "auto";
    var rows = [], skippedTotals = 0;
    var start = headerIdx >= 0 ? headerIdx + 1 : 0;

    for (var li = start; li < lines.length; li++) {
      var words = lines[li].words.filter(function (w) { return String(w.text || "").trim() !== ""; });
      if (!words.length) continue;
      var lineText = words.map(function (w) { return w.text; }).join(" ");
      if (TOTAL_ROW.test(lineText)) {
        if (words.some(function (w) { return tokenAmount(w.text) != null; })) skippedTotals++;
        continue;
      }

      var row = null;
      if (mode === "header") row = extractByHeader(words, mediaW, amountW);
      if (!row) row = extractAuto(words);
      if (row) rows.push(row);
    }
    return { rows: rows, mode: mode, skippedTotals: skippedTotals };
  }

  // 헤더 열 위치 기준: 각 단어를 매체/금액 헤더 중 가까운 쪽 열 후보로 배정
  function extractByHeader(words, mediaW, amountW) {
    var pad = function (h) { return Math.max(h.x1 - h.x0, 60) * 0.9; };
    var inBand = function (w, h) { return w.x1 >= h.x0 - pad(h) && w.x0 <= h.x1 + pad(h); };
    var mediaParts = [], amountParts = [];
    words.forEach(function (w) {
      var c = center(w);
      var dm = Math.abs(c - center(mediaW)), da = Math.abs(c - center(amountW));
      if (dm <= da) { if (inBand(w, mediaW)) mediaParts.push(w); }
      else { if (inBand(w, amountW)) amountParts.push(w); }
    });
    if (!mediaParts.length || !amountParts.length) return null;
    var media = joinWords(mediaParts);
    if (!hasLetter(media)) return null;
    var amountRaw = amountParts.map(function (w) { return w.text; }).join("").replace(/\s/g, "");
    var amount = tokenAmount(amountRaw);
    if (amount == null && amountParts.length > 1) {
      // 옆 열 숫자가 섞여 붙은 경우: 금액 헤더 중심에 가장 가까운 단어 하나로 재시도
      var best = amountParts.reduce(function (a, b) {
        return Math.abs(center(b) - center(amountW)) < Math.abs(center(a) - center(amountW)) ? b : a;
      });
      var t = tokenAmount(best.text);
      if (t != null) { amount = t; amountRaw = best.text; }
    }
    return { media: media, amount: amount, amountRaw: amountRaw, conf: minConf(mediaParts.concat(amountParts)) };
  }

  // 헤더가 없을 때: 줄에서 가장 오른쪽 금액형 토큰 = 금액, 문자 포함 토큰들 = 매체명 후보
  function extractAuto(words) {
    var amtWord = null;
    words.forEach(function (w) {
      if (tokenAmount(w.text) != null) {
        if (!amtWord || w.x0 > amtWord.x0) amtWord = w;
      }
    });
    if (!amtWord) return null;
    var mediaParts = words.filter(function (w) {
      return w !== amtWord && hasLetter(w.text) && !DATE_LIKE.test(w.text) && !/^\d+%$/.test(w.text);
    });
    if (!mediaParts.length) return null;
    var media = joinWords(mediaParts);
    return { media: media, amount: tokenAmount(amtWord.text), amountRaw: amtWord.text, conf: minConf(mediaParts.concat([amtWord])) };
  }

  /* ---------- Tesseract 연동 (브라우저 전용) ---------- */
  var workerPromise = null;
  var progressCb = null;

  function getWorker() {
    if (!workerPromise) {
      var base = new URL("lib/", g.location.href).href; // GitHub Pages 하위경로에서도 절대경로로
      workerPromise = Tesseract.createWorker("kor+eng", 1, {
        workerPath: base + "worker.min.js",
        corePath: base,
        langPath: base + "lang",
        logger: function (m) {
          if (progressCb) progressCb(m);
        }
      });
    }
    return workerPromise;
  }

  // 작은 캡쳐는 2배 확대해 인식률을 높인다
  function preprocess(dataURL) {
    return new Promise(function (res, rej) {
      var img = new Image();
      img.onload = function () {
        var scale = img.width < 1200 ? 3 : (img.width < 2000 ? 2 : 1);
        if (scale === 1) { res(dataURL); return; }
        var cv = document.createElement("canvas");
        cv.width = img.width * scale; cv.height = img.height * scale;
        var ctx = cv.getContext("2d");
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, 0, 0, cv.width, cv.height);
        res(cv.toDataURL("image/png"));
      };
      img.onerror = rej;
      img.src = dataURL;
    });
  }

  function tessToLines(data) {
    var lines = [];
    (data.lines || []).forEach(function (l) {
      lines.push({
        words: (l.words || []).map(function (w) {
          return { text: w.text, x0: w.bbox.x0, x1: w.bbox.x1, y0: w.bbox.y0, y1: w.bbox.y1, conf: w.confidence };
        })
      });
    });
    return lines;
  }

  // dataURL → { rows, mode, skippedTotals }
  function recognize(dataURL, onProgress) {
    progressCb = onProgress || null;
    return getWorker().then(function (worker) {
      return preprocess(dataURL).then(function (src) {
        return worker.recognize(src);
      });
    }).then(function (result) {
      progressCb = null;
      var lines = tessToLines(result.data);
      var out = extract(lines);
      out.lines = lines;
      return out;
    }, function (err) {
      progressCb = null;
      throw err;
    });
  }

  g.SC_OCR = { recognize: recognize, extract: extract, tokenAmount: tokenAmount };
})(typeof window !== "undefined" ? window : globalThis);
