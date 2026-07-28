/* 정산 대사 체크 — 엑셀/표 데이터 직접 가져오기 (OCR 불필요, 100% 정확).
 * parseGrid는 순수 함수로 단독 테스트 가능. */
(function (g) {
  "use strict";

  var MEDIA_HDR = /매체|media/i;
  // 금액 열 후보 — 앞선 패턴 우선 (Gross > 금액 계열). Net은 제외
  var AMOUNT_HDRS = [/gross/i, /금액|청구|정산액|정산금|광고비|비용|집행액/];
  var TOTAL_ROW = /합계|총계|소계|총액|total/i;

  // 셀 값 → 금액(정수 원) 또는 null. 엑셀 표기 허용: ₩, 콤마, 공백, '원', 소수점 .0/.00
  function cellAmount(v) {
    if (v == null) return null;
    if (typeof v === "number") {
      if (!isFinite(v)) return null;
      var r = Math.round(v);
      return Math.abs(v - r) < 1e-6 && Number.isSafeInteger(r) && r >= 0 ? r : null;
    }
    var s = String(v).replace(/[₩\\,\s]/g, "").replace(/원$/, "");
    if (s === "" || s === "-") return null;
    var m = s.match(/^(\d+)(?:\.0+)?$/);
    if (!m) return null;
    var n = parseInt(m[1], 10);
    return Number.isSafeInteger(n) ? n : null;
  }
  function isTextCell(v) {
    return v != null && /[가-힣a-zA-Z]/.test(String(v)) && cellAmount(v) == null;
  }

  // grid(2차원 배열) → { rows:[{media,amount,amountRaw}], skippedTotals, mode, error }
  // mode: 'header'(헤더 행에서 매체/Gross 열 감지) | 'guess'(열 구성 추정)
  function parseGrid(grid) {
    grid = (grid || []).map(function (r) {
      return (r || []).map(function (c) { return c == null ? "" : c; });
    }).filter(function (r) {
      return r.some(function (c) { return String(c).trim() !== ""; });
    });
    if (!grid.length) return { rows: [], skippedTotals: 0, mode: "guess", error: "붙여넣은 데이터에 내용이 없습니다." };

    // 1) 상단 5행 안에서 헤더 행 찾기
    var headerIdx = -1, mediaCol = -1, amountCol = -1;
    for (var i = 0; i < Math.min(5, grid.length) && headerIdx < 0; i++) {
      var mc = -1, ac = -1;
      grid[i].forEach(function (c, ci) {
        var t = String(c);
        if (mc < 0 && MEDIA_HDR.test(t)) mc = ci;
      });
      for (var h = 0; h < AMOUNT_HDRS.length && ac < 0; h++) {
        grid[i].forEach(function (c, ci) {
          if (ac < 0 && ci !== mc && AMOUNT_HDRS[h].test(String(c))) ac = ci;
        });
      }
      if (mc >= 0 && ac >= 0) { headerIdx = i; mediaCol = mc; amountCol = ac; }
    }
    var mode = headerIdx >= 0 ? "header" : "guess";

    // 2) 헤더가 없으면 열 구성 추정: 금액형 우세 열들 중 하나만 있으면 그 열, 여러 개면 판단 불가
    if (headerIdx < 0) {
      var colCount = Math.max.apply(null, grid.map(function (r) { return r.length; }));
      var amtCols = [], textCols = [];
      for (var c = 0; c < colCount; c++) {
        var amt = 0, txt = 0, filled = 0;
        grid.forEach(function (r) {
          var v = r[c];
          if (v == null || String(v).trim() === "") return;
          filled++;
          if (cellAmount(v) != null) amt++;
          else if (isTextCell(v)) txt++;
        });
        if (!filled) continue;
        if (amt / filled >= 0.6) amtCols.push(c);
        else if (txt / filled >= 0.6) textCols.push(c);
      }
      if (!amtCols.length || !textCols.length) {
        return { rows: [], skippedTotals: 0, mode: mode, error: "매체/금액 열을 찾지 못했습니다. 헤더(매체·Gross) 행을 포함해서 복사해주세요." };
      }
      if (amtCols.length > 1) {
        return { rows: [], skippedTotals: 0, mode: mode, error: "숫자 열이 여러 개라 어느 것이 금액인지 알 수 없습니다. 헤더(매체·Gross) 행을 포함해서 복사해주세요." };
      }
      amountCol = amtCols[0];
      mediaCol = textCols[0];
    }

    // 3) 데이터 행 추출
    var rows = [], skippedTotals = 0;
    for (var ri = (headerIdx >= 0 ? headerIdx + 1 : 0); ri < grid.length; ri++) {
      var r = grid[ri];
      var media = String(r[mediaCol] == null ? "" : r[mediaCol]).trim();
      var rawCell = r[amountCol];
      var rawStr = String(rawCell == null ? "" : rawCell).trim();
      if (media === "" && rawStr === "") continue;
      if (TOTAL_ROW.test(media) || (media === "" && TOTAL_ROW.test(r.join(" ")))) {
        if (cellAmount(rawCell) != null) skippedTotals++;
        continue;
      }
      if (media === "" && cellAmount(rawCell) == null) continue; // 비고 등 잡행
      rows.push({ media: media, amount: cellAmount(rawCell), amountRaw: rawStr });
    }
    return { rows: rows, skippedTotals: skippedTotals, mode: mode, error: null };
  }

  /* ---------- 클립보드/파일 → grid ---------- */

  // 엑셀 복사 시 클립보드의 text/html <table> 파싱 (셀 병합·서식에 가장 안전)
  function gridFromHtml(html) {
    try {
      var doc = new DOMParser().parseFromString(html, "text/html");
      var table = doc.querySelector("table");
      if (!table) return null;
      var grid = [];
      table.querySelectorAll("tr").forEach(function (tr) {
        var row = [];
        tr.querySelectorAll("td,th").forEach(function (td) {
          var span = parseInt(td.getAttribute("colspan") || "1", 10);
          row.push(td.textContent.replace(/ /g, " ").trim());
          for (var s = 1; s < span; s++) row.push("");
        });
        grid.push(row);
      });
      return grid.length ? grid : null;
    } catch (e) { return null; }
  }

  // text/plain(TSV) 파싱
  function gridFromText(text) {
    if (!text || text.indexOf("\t") < 0 && text.indexOf("\n") < 0) return null;
    var grid = text.replace(/\r/g, "").split("\n").map(function (line) {
      return line.split("\t");
    });
    return grid.length ? grid : null;
  }

  // 엑셀/CSV 파일 → grid (SheetJS, 첫 시트)
  function gridFromFile(file) {
    return new Promise(function (res, rej) {
      var fr = new FileReader();
      fr.onload = function () {
        try {
          var wb = XLSX.read(fr.result, { type: "array" });
          var ws = wb.Sheets[wb.SheetNames[0]];
          var grid = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: "" });
          res(grid);
        } catch (e) { rej(e); }
      };
      fr.onerror = function () { rej(fr.error); };
      fr.readAsArrayBuffer(file);
    });
  }

  function isSpreadsheetFile(f) {
    return /\.(xlsx|xls|csv)$/i.test(f.name || "") ||
      /spreadsheet|ms-excel|csv/.test(f.type || "");
  }

  g.SC_TABLE = {
    parseGrid: parseGrid,
    gridFromHtml: gridFromHtml,
    gridFromText: gridFromText,
    gridFromFile: gridFromFile,
    isSpreadsheetFile: isSpreadsheetFile,
    cellAmount: cellAmount
  };
})(typeof window !== "undefined" ? window : globalThis);
