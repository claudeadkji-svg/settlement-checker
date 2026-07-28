/* 정산 대사 체크 — 모든 데이터는 브라우저(IndexedDB)에만 저장됩니다. */
(function () {
  "use strict";
  var CFG = window.SITE_CONFIG;

  /* ============ 비밀번호 게이트 ============ */
  function sha256(str) {
    return crypto.subtle.digest("SHA-256", new TextEncoder().encode(str)).then(function (b) {
      return Array.prototype.map.call(new Uint8Array(b), function (x) { return x.toString(16).padStart(2, "0"); }).join("");
    });
  }
  function tryLogin() {
    sha256(document.getElementById("pw").value).then(function (h) {
      if (h === CFG.PASSWORD_HASH) {
        sessionStorage.setItem("sc_auth", h);
        unlock();
      } else {
        document.getElementById("pw-err").textContent = "비밀번호가 올바르지 않습니다.";
      }
    });
  }
  function unlock() {
    document.getElementById("gate").style.display = "none";
    document.getElementById("app").style.display = "";
    init();
  }
  document.getElementById("pw-btn").addEventListener("click", tryLogin);
  document.getElementById("pw").addEventListener("keydown", function (e) { if (e.key === "Enter") tryLogin(); });
  document.getElementById("site-title").textContent = CFG.TITLE;
  document.getElementById("site-sub").textContent = CFG.SUBTITLE;
  document.title = CFG.TITLE;
  if (sessionStorage.getItem("sc_auth") === CFG.PASSWORD_HASH) unlock();

  /* ============ IndexedDB ============ */
  var DB_NAME = "settlement-checker", STORE = "cases", db = null;
  function openDB() {
    return new Promise(function (res, rej) {
      var rq = indexedDB.open(DB_NAME, 1);
      rq.onupgradeneeded = function () { rq.result.createObjectStore(STORE, { keyPath: "id" }); };
      rq.onsuccess = function () { db = rq.result; res(); };
      rq.onerror = function () { rej(rq.error); };
    });
  }
  function idbPut(obj) {
    return new Promise(function (res, rej) {
      var tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(obj);
      tx.oncomplete = res; tx.onerror = function () { rej(tx.error); };
    });
  }
  function idbDelete(id) {
    return new Promise(function (res, rej) {
      var tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = res; tx.onerror = function () { rej(tx.error); };
    });
  }
  function idbAll() {
    return new Promise(function (res, rej) {
      var rq = db.transaction(STORE, "readonly").objectStore(STORE).getAll();
      rq.onsuccess = function () { res(rq.result || []); };
      rq.onerror = function () { rej(rq.error); };
    });
  }

  /* ============ 계산 로직 (logic.js) ============ */
  var L = window.SC_LOGIC;
  var parseAmount = L.parseAmount, comma = L.comma, koreanAmount = L.koreanAmount,
      summarize = L.summarize, compare = L.compare, caseStatus = L.caseStatus;

  /* ============ 상태 ============ */
  var cases = [];        // 목록 화면용 전체
  var cur = null;        // 현재 열려 있는 검증 건
  var activeSide = null; // 캡쳐 붙여넣기 대상 ('ledger' | 'request')
  var saveTimer = null;

  function newId() { return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8); }
  function newCase() {
    return {
      id: newId(), title: "", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      ledger: { rows: [newRow()], images: [] },
      request: { rows: [newRow()], images: [] }
    };
  }
  function newRow() { return { id: newId(), media: "", amount: "", note: "" }; }

  /* ============ 저장 ============ */
  function scheduleSave() {
    if (!cur) return;
    cur.updatedAt = new Date().toISOString();
    setSaveIndicator("저장 중…");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      idbPut(cur).then(function () {
        setSaveIndicator("✓ 저장됨 " + new Date().toLocaleTimeString("ko-KR"));
      }).catch(function (e) {
        setSaveIndicator("");
        toast("⚠ 저장 실패: " + e);
      });
    }, 400);
  }
  function setSaveIndicator(t) { document.getElementById("save-indicator").textContent = t; }

  /* ============ 목록 화면 ============ */
  function showList() {
    cur = null;
    document.getElementById("view-case").style.display = "none";
    document.getElementById("view-list").style.display = "";
    idbAll().then(function (all) {
      cases = all.sort(function (a, b) { return (b.updatedAt || "").localeCompare(a.updatedAt || ""); });
      var box = document.getElementById("case-list");
      box.innerHTML = "";
      if (!cases.length) {
        box.innerHTML = '<div class="empty-list">아직 검증 건이 없습니다.<br>「+ 새 검증 건」으로 시작하세요.</div>';
        return;
      }
      cases.forEach(function (c) {
        var st = caseStatus(c);
        var card = document.createElement("div");
        card.className = "case-card";
        var imgs = c.ledger.images.length + c.request.images.length;
        card.innerHTML =
          '<div style="min-width:0"><div class="cc-title"></div><div class="cc-meta"></div></div>' +
          '<span class="cc-status ' + st.cls + '"></span>' +
          '<button class="btn ghost sm cc-del">삭제</button>';
        card.querySelector(".cc-title").textContent = c.title || "(이름 없음)";
        card.querySelector(".cc-meta").textContent =
          "수정 " + new Date(c.updatedAt).toLocaleString("ko-KR") + " · 캡쳐 " + imgs + "장";
        card.querySelector(".cc-status").textContent = st.label;
        card.addEventListener("click", function () { openCase(c.id); });
        card.querySelector(".cc-del").addEventListener("click", function (e) {
          e.stopPropagation();
          if (!confirm('"' + (c.title || "(이름 없음)") + '" 검증 건을 삭제할까요?\n삭제하면 되돌릴 수 없습니다.')) return;
          idbDelete(c.id).then(showList);
        });
        box.appendChild(card);
      });
    });
  }

  /* ============ 상세 화면 ============ */
  function openCase(id) {
    idbAll().then(function (all) {
      cur = all.find(function (c) { return c.id === id; });
      if (!cur) { toast("검증 건을 찾을 수 없습니다."); showList(); return; }
      renderCase();
    });
  }
  function createCase() {
    cur = newCase();
    idbPut(cur).then(renderCase);
  }

  function renderCase() {
    document.getElementById("view-list").style.display = "none";
    document.getElementById("view-case").style.display = "";
    document.getElementById("case-title").value = cur.title || "";
    setSaveIndicator("");
    activeSide = null;
    document.querySelectorAll(".capture-zone").forEach(function (z) { z.classList.remove("active"); });
    ["ledger", "request"].forEach(function (side) {
      renderRows(side);
      renderThumbs(side);
    });
    renderResult();
  }

  /* ---- 입력 행 ---- */
  function renderRows(side) {
    var tbody = document.querySelector('.rows-table tbody[data-side="' + side + '"]');
    tbody.innerHTML = "";
    if (!cur[side].rows.length) cur[side].rows.push(newRow());
    cur[side].rows.forEach(function (row) {
      tbody.appendChild(buildRowEl(side, row));
    });
    updateOcrConfirmBtn(side);
  }

  function buildRowEl(side, row) {
    var tr = document.createElement("tr");
    tr.innerHTML =
      '<td><input type="text" class="media" placeholder="매체사명" autocomplete="off"></td>' +
      '<td><input type="text" class="amount" placeholder="0" inputmode="numeric" autocomplete="off"><span class="amount-kr"></span></td>' +
      '<td><input type="text" class="note" placeholder="" autocomplete="off"></td>' +
      '<td><button class="row-del" title="행 삭제">✕</button></td>';
    var mediaEl = tr.querySelector(".media"), amtEl = tr.querySelector(".amount"), noteEl = tr.querySelector(".note");
    mediaEl.value = row.media || "";
    amtEl.value = row.amount || "";
    noteEl.value = row.note || "";
    refreshAmountRead(amtEl, tr.querySelector(".amount-kr"));
    if (row.ocr) {
      tr.classList.add("ocr-row");
      tr.title = "자동 인식된 행입니다 — 캡쳐와 대조하세요" + (row.conf != null ? " (인식 신뢰도 " + row.conf + "%)" : "");
      if (row.conf != null && row.conf < 80) {
        mediaEl.classList.add("low-conf");
        amtEl.classList.add("low-conf");
      }
    }

    mediaEl.addEventListener("input", function () {
      row.media = mediaEl.value;
      clearOcrFlag(side, row, tr);
      onDataChanged(side);
    });
    noteEl.addEventListener("input", function () {
      row.note = noteEl.value;
      scheduleSave();
    });
    amtEl.addEventListener("input", function () {
      // 콤마 자동 포맷 (커서 위치 유지: 커서 앞 숫자 개수 기준)
      var raw = amtEl.value;
      var caret = amtEl.selectionStart || 0;
      var digitsBefore = raw.slice(0, caret).replace(/\D/g, "").length;
      var digits = raw.replace(/\D/g, "");
      var hasBadChar = /[^\d,\s원]/.test(raw);
      if (!hasBadChar && digits !== "") {
        var formatted = comma(parseInt(digits, 10));
        if (formatted !== raw) {
          amtEl.value = formatted;
          var pos = 0, cnt = 0;
          while (pos < formatted.length && cnt < digitsBefore) { if (/\d/.test(formatted[pos])) cnt++; pos++; }
          amtEl.setSelectionRange(pos, pos);
        }
      }
      row.amount = amtEl.value;
      clearOcrFlag(side, row, tr);
      refreshAmountRead(amtEl, tr.querySelector(".amount-kr"));
      onDataChanged(side);
    });
    tr.querySelector(".row-del").addEventListener("click", function () {
      var hasContent = (row.media || "").trim() || String(row.amount || "").trim() || (row.note || "").trim();
      if (hasContent && !confirm("이 행을 삭제할까요?")) return;
      cur[side].rows = cur[side].rows.filter(function (r) { return r.id !== row.id; });
      if (!cur[side].rows.length) cur[side].rows.push(newRow());
      renderRows(side);
      onDataChanged(side);
    });
    // Enter로 다음 행 이동/추가
    [mediaEl, amtEl, noteEl].forEach(function (el) {
      el.addEventListener("keydown", function (e) {
        if (e.key !== "Enter") return;
        var rows = cur[side].rows;
        if (rows[rows.length - 1].id === row.id) {
          rows.push(newRow());
          renderRows(side);
        }
        var idx = rows.findIndex(function (r) { return r.id === row.id; });
        var nextTr = document.querySelector('.rows-table tbody[data-side="' + side + '"]').children[idx + 1];
        if (nextTr) nextTr.querySelector(".media").focus();
      });
    });
    return tr;
  }

  // 금액 한글 병기 갱신 (검증 겸용)
  function refreshAmountRead(amtEl, krEl) {
    var v = amtEl.value;
    var parsed = parseAmount(v);
    amtEl.classList.remove("invalid");
    krEl.classList.remove("err");
    if (parsed === null) { krEl.textContent = ""; return; }
    if (Number.isNaN(parsed)) {
      amtEl.classList.add("invalid");
      krEl.classList.add("err");
      krEl.textContent = "숫자만 입력하세요";
      return;
    }
    krEl.textContent = koreanAmount(parsed);
  }

  function onDataChanged(side) {
    refreshSubtotal(side);
    renderResult();
    scheduleSave();
  }

  function refreshSubtotal(side) {
    var s = summarize(cur[side]);
    document.querySelector('.subtotal-val[data-side="' + side + '"]').textContent = comma(s.total) + "원";
    document.querySelector('.subtotal-kr[data-side="' + side + '"]').textContent = s.total ? koreanAmount(s.total) : "";
  }

  /* ---- 결과 렌더 ---- */
  function renderResult() {
    refreshSubtotal("ledger");
    refreshSubtotal("request");
    var cmp = compare(cur);
    var banner = document.getElementById("result-banner");
    var warnBox = document.getElementById("result-warnings");
    var body = document.getElementById("result-body");
    var foot = document.getElementById("result-foot");
    body.innerHTML = ""; foot.innerHTML = ""; warnBox.innerHTML = "";

    // 경고들
    var warns = [];
    var pendL = cmp.L.invalid + cmp.L.emptyMedia, pendR = cmp.R.invalid + cmp.R.emptyMedia;
    if (pendL) warns.push("장부에 확인 필요한 행 " + pendL + "개 (금액 오류 또는 매체사/금액 누락) — 합산에서 제외됨");
    if (pendR) warns.push("광고주 요청에 확인 필요한 행 " + pendR + "개 (금액 오류 또는 매체사/금액 누락) — 합산에서 제외됨");
    cmp.similar.forEach(function (pair) {
      warns.push('매체사명이 비슷합니다: "' + pair[0] + '" vs "' + pair[1] + '" — 같은 매체라면 표기를 통일하세요 (다른 매체로 집계됩니다)');
    });
    var ocrPend = ocrRowCount("ledger") + ocrRowCount("request");
    if (ocrPend) warns.push("자동 인식된 값 " + ocrPend + "행(노란 행)이 아직 검토되지 않았습니다 — 캡쳐와 대조 후 틀린 값은 수정하고, 이상 없으면 「인식값 확인 완료」를 누르세요");
    warnBox.innerHTML = warns.map(function (w) { return "<div>⚠ " + escapeHtml(w) + "</div>"; }).join("");

    // 배너
    if (cmp.L.entered === 0 && cmp.R.entered === 0) {
      banner.className = "empty";
      banner.textContent = "캡쳐는 증빙용으로만 보관됩니다. 캡쳐를 보면서 위 표에 매체사·금액을 입력하면 매체별로 자동 대사됩니다.";
    } else {
      var badRows = cmp.rows.filter(function (r) { return r.st !== "ok"; });
      var totalDiff = cmp.L.total - cmp.R.total;
      if (pendL + pendR > 0) {
        banner.className = "warn";
        banner.innerHTML = "⚠ 입력 확인 필요<span class='banner-sub'>확인 필요한 행이 있어 결과가 확정되지 않았습니다. 붉게 표시된 행을 수정하세요.</span>";
      } else if (badRows.length === 0 && cmp.rows.length > 0) {
        banner.className = "ok";
        banner.innerHTML = "✅ 전체 일치 — 총 " + comma(cmp.L.total) + "원 (" + koreanAmount(cmp.L.total) + ")<span class='banner-sub'>모든 매체의 장부 합계와 요청 합계가 일치합니다.</span>";
      } else {
        banner.className = "bad";
        banner.innerHTML = "❌ 불일치 " + badRows.length + "건 — 총 차액 " + (totalDiff > 0 ? "+" : "") + comma(totalDiff) + "원" +
          "<span class='banner-sub'>차액 = 장부 − 요청. +는 장부가 더 큼, −는 요청이 더 큼.</span>";
      }
    }

    // 매체별 행
    cmp.rows.forEach(function (r) {
      var tr = document.createElement("tr");
      var lTxt = r.l ? comma(r.l.sum) + "원 <span class='cnt'>(" + r.l.count + "건)</span>" : "<span class='cnt'>—</span>";
      var rTxt = r.r ? comma(r.r.sum) + "원 <span class='cnt'>(" + r.r.count + "건)</span>" : "<span class='cnt'>—</span>";
      var dTxt, dCls = "", stTxt, stCls;
      if (r.st === "ok") { dTxt = "0"; stTxt = "✓ 일치"; stCls = "st-ok"; }
      else if (r.st === "bad") { dTxt = (r.diff > 0 ? "+" : "") + comma(r.diff) + "원"; dCls = "diff-bad"; stTxt = "✗ 금액 불일치"; stCls = "st-bad"; }
      else if (r.st === "onlyL") { dTxt = "—"; stTxt = "⚠ 요청 내역 없음"; stCls = "st-warn"; }
      else { dTxt = "—"; stTxt = "⚠ 장부 내역 없음"; stCls = "st-warn"; }
      tr.innerHTML = "<td></td><td>" + lTxt + "</td><td>" + rTxt + "</td><td class='" + dCls + "'>" + dTxt + "</td><td class='" + stCls + "'>" + stTxt + "</td>";
      tr.querySelector("td").textContent = r.name;
      body.appendChild(tr);
    });

    if (cmp.rows.length) {
      var totalDiff2 = cmp.L.total - cmp.R.total;
      foot.innerHTML = "<tr><td>합계</td><td>" + comma(cmp.L.total) + "원</td><td>" + comma(cmp.R.total) + "원</td><td class='" +
        (totalDiff2 !== 0 ? "diff-bad" : "") + "'>" + (totalDiff2 > 0 ? "+" : "") + comma(totalDiff2) + "원</td><td></td></tr>";
    }
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  /* ---- 캡쳐 이미지 ---- */
  function renderThumbs(side) {
    var box = document.querySelector('.thumbs[data-side="' + side + '"]');
    box.innerHTML = "";
    cur[side].images.forEach(function (img) {
      var d = document.createElement("div");
      d.className = "thumb";
      d.innerHTML = '<img alt="캡쳐"><button class="t-del" title="삭제">✕</button><button class="t-ocr" title="이 캡쳐 다시 인식">🔍</button>';
      d.querySelector("img").src = img.dataURL;
      d.querySelector("img").addEventListener("click", function () { openLightbox(img.dataURL); });
      d.querySelector(".t-ocr").addEventListener("click", function (e) {
        e.stopPropagation();
        enqueueOcr(side, img);
        toast("다시 인식을 시작합니다 — 기존 행은 유지되니 중복 행은 삭제하세요");
      });
      d.querySelector(".t-del").addEventListener("click", function (e) {
        e.stopPropagation();
        if (!confirm("이 캡쳐를 삭제할까요?")) return;
        cur[side].images = cur[side].images.filter(function (i) { return i.id !== img.id; });
        renderThumbs(side);
        scheduleSave();
      });
      box.appendChild(d);
    });
  }

  function addImageFiles(side, files) {
    var imgFiles = Array.prototype.filter.call(files, function (f) { return f && f.type && f.type.indexOf("image/") === 0; });
    if (!imgFiles.length) { toast("이미지 파일이 아닙니다."); return; }
    var done = 0;
    imgFiles.forEach(function (f) {
      var fr = new FileReader();
      fr.onload = function () {
        var img = { id: newId(), dataURL: fr.result, addedAt: new Date().toISOString() };
        cur[side].images.push(img);
        enqueueOcr(side, img);
        done++;
        if (done === imgFiles.length) {
          renderThumbs(side);
          scheduleSave();
          toast("캡쳐 " + done + "장 추가됨 (" + (side === "ledger" ? "장부" : "광고주 요청") + ") — 자동 인식을 시작합니다");
        }
      };
      fr.readAsDataURL(f);
    });
  }

  /* ---- OCR 자동 인식 ---- */
  var ocrQueue = [], ocrBusy = false;
  function setOcrStatus(side, text) {
    document.querySelector('.ocr-status[data-side="' + side + '"]').textContent = text || "";
  }
  function enqueueOcr(side, img) {
    ocrQueue.push({ side: side, img: img, caseId: cur.id });
    setOcrStatus(side, "🔍 인식 대기 중…");
    processOcr();
  }
  function processOcr() {
    if (ocrBusy || !ocrQueue.length) return;
    ocrBusy = true;
    var job = ocrQueue.shift();
    setOcrStatus(job.side, "🔍 인식 엔진 로딩 중… (첫 실행은 시간이 걸립니다)");
    window.SC_OCR.recognize(job.img.dataURL, function (m) {
      if (!cur || cur.id !== job.caseId) return;
      if (m.status === "recognizing text") setOcrStatus(job.side, "🔍 캡쳐 인식 중… " + Math.round((m.progress || 0) * 100) + "%");
    }).then(function (res) {
      ocrBusy = false;
      if (cur && cur.id === job.caseId) applyOcrRows(job.side, res);
      processOcr();
    }, function (err) {
      ocrBusy = false;
      if (cur && cur.id === job.caseId) setOcrStatus(job.side, "⚠ 자동 인식 실패 — 캡쳐를 보면서 직접 입력하세요");
      console.error("OCR 실패:", err);
      processOcr();
    });
  }
  function applyOcrRows(side, res) {
    var added = 0;
    res.rows.forEach(function (r) {
      var row = newRow();
      row.media = r.media;
      row.amount = r.amount != null ? comma(r.amount) : String(r.amountRaw || "");
      row.ocr = true;
      row.conf = Math.round(r.conf);
      cur[side].rows.push(row);
      added++;
    });
    if (added) {
      // 내용 없는 기본 빈 행 정리
      cur[side].rows = cur[side].rows.filter(function (r) {
        return r.ocr || (r.media || "").trim() || String(r.amount || "").trim() || (r.note || "").trim();
      });
    }
    renderRows(side);
    onDataChanged(side);
    if (!added) {
      setOcrStatus(side, "인식된 매체/금액이 없습니다 — 캡쳐가 선명한지 확인하거나 직접 입력하세요");
    } else {
      setOcrStatus(side, "✅ " + added + "행 자동 인식됨" +
        (res.skippedTotals ? " · 합계 행 " + res.skippedTotals + "개는 이중집계 방지를 위해 제외" : "") +
        " — 노란 행을 캡쳐와 대조하세요");
    }
  }
  function clearOcrFlag(side, row, tr) {
    if (!row.ocr) return;
    row.ocr = false;
    if (tr) {
      tr.classList.remove("ocr-row");
      tr.querySelectorAll("input").forEach(function (i) { i.classList.remove("low-conf"); });
    }
    updateOcrConfirmBtn(side);
  }
  function ocrRowCount(side) {
    return cur[side].rows.filter(function (r) { return r.ocr; }).length;
  }
  function updateOcrConfirmBtn(side) {
    var btn = document.querySelector('.btn-ocr-confirm[data-side="' + side + '"]');
    var n = ocrRowCount(side);
    btn.style.display = n ? "" : "none";
    btn.textContent = "👁 인식값 " + n + "행 확인 완료";
  }
  document.querySelectorAll(".btn-ocr-confirm").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var side = btn.dataset.side;
      cur[side].rows.forEach(function (r) { r.ocr = false; });
      renderRows(side);
      renderResult();
      scheduleSave();
      toast("인식값 확인 완료 처리했습니다 (" + (side === "ledger" ? "장부" : "광고주 요청") + ")");
    });
  });

  /* ---- 엑셀/표 데이터 가져오기 ---- */
  function applyTableRows(side, res, sourceLabel) {
    if (res.error) {
      setOcrStatus(side, "⚠ " + res.error);
      toast("⚠ " + res.error);
      return;
    }
    if (!res.rows.length) {
      setOcrStatus(side, "⚠ 가져올 매체/금액 행이 없습니다.");
      return;
    }
    res.rows.forEach(function (r) {
      var row = newRow();
      row.media = r.media;
      row.amount = r.amount != null ? comma(r.amount) : String(r.amountRaw || "");
      cur[side].rows.push(row);
    });
    cur[side].rows = cur[side].rows.filter(function (r) {
      return r.ocr || (r.media || "").trim() || String(r.amount || "").trim() || (r.note || "").trim();
    });
    renderRows(side);
    onDataChanged(side);
    setOcrStatus(side, "✅ " + sourceLabel + "에서 " + res.rows.length + "행 가져옴" +
      (res.skippedTotals ? " · 합계 행 " + res.skippedTotals + "개는 이중집계 방지를 위해 제외" : "") +
      (res.mode === "guess" ? " · 열 구성을 자동 추정했으니 값을 확인하세요" : ""));
  }
  function importSpreadsheet(side, file) {
    setOcrStatus(side, "📊 엑셀 파일 읽는 중…");
    window.SC_TABLE.gridFromFile(file).then(function (grid) {
      applyTableRows(side, window.SC_TABLE.parseGrid(grid), "엑셀 파일");
    }, function (err) {
      setOcrStatus(side, "⚠ 엑셀 파일을 읽지 못했습니다: " + err);
    });
  }
  function routeFiles(side, files) {
    var sheets = [], images = [];
    Array.prototype.forEach.call(files, function (f) {
      if (!f) return;
      if (window.SC_TABLE.isSpreadsheetFile(f)) sheets.push(f);
      else if (f.type && f.type.indexOf("image/") === 0) images.push(f);
    });
    if (!sheets.length && !images.length) { toast("엑셀(.xlsx/.csv) 또는 이미지 파일을 넣어주세요."); return; }
    sheets.forEach(function (f) { importSpreadsheet(side, f); });
    if (images.length) addImageFiles(side, images);
  }

  // 붙여넣기: 엑셀 표 복사(권장) 또는 캡쳐 이미지 → 마지막으로 클릭한 영역에 추가
  document.addEventListener("paste", function (e) {
    if (!cur || document.getElementById("view-case").style.display === "none") return;
    var cd = e.clipboardData || {};
    var items = cd.items || [];
    var files = [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].kind === "file" && items[i].type.indexOf("image/") === 0) files.push(items[i].getAsFile());
    }
    var html = cd.getData ? cd.getData("text/html") : "";
    var text = cd.getData ? cd.getData("text/plain") : "";
    var grid = null;
    if (!files.length) {
      grid = (html && window.SC_TABLE.gridFromHtml(html)) || window.SC_TABLE.gridFromText(text);
    }
    // 셀 2개 이상(행 또는 열)일 때만 표로 취급 — 한 셀/일반 텍스트는 입력칸에 그대로 붙게 둠
    var isTable = false;
    if (grid) {
      var nRows = 0, nCols = 0;
      grid.forEach(function (r) {
        var nc = r.filter(function (c) { return String(c).trim() !== ""; }).length;
        if (nc) { nRows++; if (nc > nCols) nCols = nc; }
      });
      isTable = nRows >= 2 || nCols >= 2;
    }
    if (!files.length && !isTable) return;
    e.preventDefault();
    if (!activeSide) { toast("먼저 붙여넣을 영역(장부 또는 광고주 요청)을 클릭하세요."); return; }
    if (files.length) addImageFiles(activeSide, files);
    else applyTableRows(activeSide, window.SC_TABLE.parseGrid(grid), "붙여넣은 표");
  });

  document.querySelectorAll(".capture-zone").forEach(function (zone) {
    var side = zone.dataset.side;
    zone.addEventListener("click", function () {
      activeSide = side;
      document.querySelectorAll(".capture-zone").forEach(function (z) { z.classList.toggle("active", z === zone); });
    });
    zone.addEventListener("dragover", function (e) { e.preventDefault(); zone.classList.add("dragover"); });
    zone.addEventListener("dragleave", function () { zone.classList.remove("dragover"); });
    zone.addEventListener("drop", function (e) {
      e.preventDefault();
      zone.classList.remove("dragover");
      activeSide = side;
      routeFiles(side, e.dataTransfer.files);
    });
  });
  document.querySelectorAll(".btn-file").forEach(function (btn) {
    btn.addEventListener("click", function (e) {
      e.stopPropagation();
      document.querySelector('.file-input[data-side="' + btn.dataset.side + '"]').click();
    });
  });
  document.querySelectorAll(".file-input").forEach(function (inp) {
    inp.addEventListener("change", function () {
      routeFiles(inp.dataset.side, inp.files);
      inp.value = "";
    });
  });

  /* ---- 라이트박스 ---- */
  function openLightbox(src) {
    document.getElementById("lightbox-img").src = src;
    document.getElementById("lightbox").style.display = "";
  }
  function closeLightbox() { document.getElementById("lightbox").style.display = "none"; }
  document.getElementById("lightbox").addEventListener("click", closeLightbox);
  document.getElementById("lightbox-close").addEventListener("click", closeLightbox);
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeLightbox(); });

  /* ---- 백업 ---- */
  document.getElementById("btn-export").addEventListener("click", function () {
    idbAll().then(function (all) {
      var blob = new Blob([JSON.stringify({ app: "settlement-checker", exportedAt: new Date().toISOString(), cases: all }, null, 1)], { type: "application/json" });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "정산대사체크_백업_" + new Date().toISOString().slice(0, 10) + ".json";
      a.click();
      URL.revokeObjectURL(a.href);
      toast("백업 파일을 내려받았습니다 (" + all.length + "건)");
    });
  });
  document.getElementById("btn-import").addEventListener("click", function () {
    document.getElementById("import-file").click();
  });
  document.getElementById("import-file").addEventListener("change", function () {
    var f = this.files[0]; this.value = "";
    if (!f) return;
    var fr = new FileReader();
    fr.onload = function () {
      try {
        var data = JSON.parse(fr.result);
        if (data.app !== "settlement-checker" || !Array.isArray(data.cases)) throw new Error("형식 오류");
        if (!confirm("백업의 검증 건 " + data.cases.length + "건을 가져올까요?\n같은 ID의 기존 건은 백업 내용으로 덮어씁니다.")) return;
        Promise.all(data.cases.map(idbPut)).then(function () {
          toast("가져오기 완료 (" + data.cases.length + "건)");
          showList();
        });
      } catch (e) {
        toast("⚠ 가져오기 실패: 올바른 백업 파일이 아닙니다.");
      }
    };
    fr.readAsText(f);
  });

  /* ---- 토스트 ---- */
  var toastTimer = null;
  function toast(msg) {
    var t = document.getElementById("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove("show"); }, 2600);
  }

  /* ---- 상단 이벤트 ---- */
  document.getElementById("btn-new-case").addEventListener("click", createCase);
  document.getElementById("btn-back").addEventListener("click", showList);
  document.getElementById("case-title").addEventListener("input", function () {
    if (!cur) return;
    cur.title = this.value;
    scheduleSave();
  });
  document.querySelectorAll(".btn-add-row").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var side = btn.dataset.side;
      cur[side].rows.push(newRow());
      renderRows(side);
      var trs = document.querySelector('.rows-table tbody[data-side="' + side + '"]').children;
      trs[trs.length - 1].querySelector(".media").focus();
    });
  });

  /* ---- 시작 ---- */
  var inited = false;
  function init() {
    if (inited) return;
    inited = true;
    openDB().then(showList).catch(function (e) {
      alert("브라우저 저장소(IndexedDB)를 열 수 없습니다: " + e + "\n시크릿 모드에서는 저장이 제한될 수 있습니다.");
    });
  }
})();
