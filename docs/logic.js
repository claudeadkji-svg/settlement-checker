/* 정산 대사 체크 — 순수 계산 로직 (DOM 의존 없음, 단독 테스트 가능) */
(function (g) {
  "use strict";

  // 입력 문자열 → 정수(원).
  //  - null: 빈 값(미입력)
  //  - NaN : 허용 외 문자 포함 또는 안전 범위 초과(오류, 반드시 확인 필요)
  //  - 정수: 정상. 콤마/공백/'원' 접미사만 허용, 소수점·음수 불허(정산 금액은 양의 정수 원 단위)
  function parseAmount(str) {
    if (str == null) return null;
    var s = String(str).replace(/[,\s]/g, "").replace(/원$/, "");
    if (s === "") return null;
    if (!/^\d+$/.test(s)) return NaN;
    var n = parseInt(s, 10);
    return Number.isSafeInteger(n) ? n : NaN;
  }

  function comma(n) { return n.toLocaleString("ko-KR"); }

  // 15000000 → "1,500만원", 123456789 → "1억 2,345만 6,789원"
  function koreanAmount(n) {
    if (!n) return "0원";
    var eok = Math.floor(n / 100000000);
    var man = Math.floor((n % 100000000) / 10000);
    var won = n % 10000;
    var parts = [];
    if (eok) parts.push(comma(eok) + "억");
    if (man) parts.push(comma(man) + "만");
    if (won) parts.push(comma(won));
    return parts.join(" ") + "원";
  }

  // 매체사명 정규화: 앞뒤 공백 제거 + 연속 공백 축소 + 영문 소문자화
  function normMedia(name) {
    return String(name || "").trim().replace(/\s+/g, " ").toLowerCase();
  }

  // 한쪽(장부 or 요청) 집계.
  // 완전 빈 행은 무시. 금액 오류/누락, 매체명 누락 행은 합산에서 제외하고 카운트만 한다
  // (조용히 0으로 집계하면 불일치를 놓칠 수 있으므로 반드시 별도 경고로 노출할 것).
  function summarize(side) {
    var groups = new Map(), total = 0, invalid = 0, emptyMedia = 0, entered = 0;
    (side.rows || []).forEach(function (r) {
      var mediaRaw = String(r.media || "").trim();
      var amt = parseAmount(r.amount);
      var isEmpty = mediaRaw === "" && (r.amount == null || String(r.amount).trim() === "");
      if (isEmpty) return;
      entered++;
      if (amt === null || Number.isNaN(amt)) { invalid++; return; }
      if (mediaRaw === "") { emptyMedia++; return; }
      var key = normMedia(mediaRaw);
      var gr = groups.get(key);
      if (!gr) { gr = { name: mediaRaw, sum: 0, count: 0 }; groups.set(key, gr); }
      gr.sum += amt; gr.count++;
      total += amt;
    });
    return { groups: groups, total: total, entered: entered, invalid: invalid, emptyMedia: emptyMedia };
  }

  // 검증 건 전체 대사. rows: 매체별 비교 결과, similar: 유사 매체명 쌍 경고.
  // st: 'ok' 일치 / 'bad' 금액 불일치 / 'onlyL' 장부에만 / 'onlyR' 요청에만
  function compare(c) {
    var L = summarize(c.ledger), R = summarize(c.request);
    var keys = [];
    L.groups.forEach(function (_, k) { keys.push(k); });
    R.groups.forEach(function (_, k) { if (keys.indexOf(k) < 0) keys.push(k); });
    keys.sort(function (a, b) { return a.localeCompare(b, "ko"); });

    var rows = keys.map(function (k) {
      var l = L.groups.get(k), r = R.groups.get(k);
      var st, diff = null;
      if (l && r) { diff = l.sum - r.sum; st = diff === 0 ? "ok" : "bad"; }
      else if (l) { st = "onlyL"; }
      else { st = "onlyR"; }
      return { key: k, name: (l || r).name, l: l, r: r, diff: diff, st: st };
    });

    // 공백을 전부 제거하면 같아지는 서로 다른 매체명 (예: "네이버 TV" vs "네이버TV")
    var squashed = {}, similar = [];
    keys.forEach(function (k) {
      var sq = k.replace(/\s+/g, "");
      if (squashed[sq] && squashed[sq] !== k) similar.push([squashed[sq], k]);
      else squashed[sq] = k;
    });

    return { rows: rows, L: L, R: R, similar: similar };
  }

  function caseStatus(c) {
    var cmp = compare(c);
    if (cmp.L.entered === 0 && cmp.R.entered === 0) return { cls: "empty", label: "입력 전" };
    var pending = cmp.L.invalid + cmp.L.emptyMedia + cmp.R.invalid + cmp.R.emptyMedia;
    if (pending > 0) return { cls: "warn", label: "⚠ 확인 필요 " + pending + "행" };
    var bad = cmp.rows.filter(function (r) { return r.st !== "ok"; }).length;
    if (bad === 0 && cmp.rows.length > 0) return { cls: "ok", label: "✓ 전체 일치" };
    return { cls: "bad", label: "✗ 불일치 " + bad + "건" };
  }

  g.SC_LOGIC = {
    parseAmount: parseAmount, comma: comma, koreanAmount: koreanAmount,
    normMedia: normMedia, summarize: summarize, compare: compare, caseStatus: caseStatus
  };
})(typeof window !== "undefined" ? window : globalThis);
