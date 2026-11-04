/* 旅游天气助手 - 前端逻辑 */
(function () {
  "use strict";

  var API = "";
  var cities = [];
  var selectedIds = [];
  var config = {};
  var resultMap = {};   // cityId -> {cityData, score, breakdown}
  var activeCityId = null;
  var allMode = false;   // 是否处于"分析全部城市"模式
  var rankFilter = "";   // 排行筛选关键字
  var rankShowAll = false; // 排行是否显示全部
  var sortMode = "overall"; // overall=综合分, tourism=旅游分
  var rainFilter = [];   // 空=不限；否则为允许的下雨天数（4 表示 4 天及以上）
  var railFilter = [];   // 空=不限；0=≤2h,1=2-3h,2=3-5h,3=5-7h,4=>7h
  var visitedSet = {};   // cityId -> true
  var origin = { name: "浙江德清", lat: 30.52, lon: 119.98 };
  var travelMode = "rail";
  var mapChart = null;
  var detailChart = null;

  var COND_ICON = {
    "晴": "☀️", "多云": "⛅", "阴": "☁️", "小雨": "🌦️", "阵雨": "🌦️",
    "中雨": "🌧️", "大雨": "🌧️", "雷阵雨": "⛈️", "雪": "🌨️", "雾": "🌫️",
    "冰雹": "🌨️", "有雨": "🌧️", "无数据": "❔"
  };
  var WEEK = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    return e;
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function toast(msg) {
    var t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(toast._h);
    toast._h = setTimeout(function () { t.classList.add("hidden"); }, 3200);
  }

  function fetchJSON(url, opts) {
    return fetch(url, opts).then(function (r) { return r.json(); });
  }

  /* ---------------- 初始化 ---------------- */
  function init() {
    config = APP.loadConfig();
    if (config.origin && config.origin.lat != null) {
      origin = { name: config.origin.name, lat: config.origin.lat, lon: config.origin.lon };
    }
    if (config.travel_mode) travelMode = config.travel_mode;
    if (Array.isArray(config.visited)) {
      visitedSet = {};
      config.visited.forEach(function (id) { visitedSet[id] = true; });
    }
    fetchJSON("data/cities.json")
      .then(function (res) {
        cities = res.cities;
        updateModeBadge();
        setDefaultDates();
        bindUI();
        $("queryHint").textContent = "共收录 " + cities.length + " 个精选旅游城市（手机版）";
      })
      .catch(function (e) { toast("初始化失败：" + e); });
  }

  function setDefaultDates() {
    var t = new Date();
    var fmt = function (d) {
      var m = ("0" + (d.getMonth() + 1)).slice(-2);
      var day = ("0" + d.getDate()).slice(-2);
      return d.getFullYear() + "-" + m + "-" + day;
    };
    var end = new Date(t); end.setDate(end.getDate() + 6);
    $("startDate").value = fmt(t);
    $("endDate").value = fmt(end);
  }

  function updateModeBadge() {
    var parts = [];
    var qwOk = config.qweather_host && config.qweather_key;
    parts.push(qwOk ? "和风已接入" : "预览模式（Open-Meteo免费数据）");
    if (config.amap_key) parts.push("高德已接入");
    $("modeBadge").textContent = parts.join(" · ");
  }

  /* ---------------- 城市选择 ---------------- */
  function bindUI() {
    var search = $("citySearch");
    var drop = $("cityDrop");

    function query(q) {
      q = (q || "").trim().toLowerCase();
      if (!q) return cities.slice(0, 40);
      return cities.filter(function (c) {
        return c.name.indexOf(q) >= 0 || c.id.indexOf(q) >= 0;
      }).slice(0, 40);
    }

    function renderDrop() {
      var q = search.value;
      var list = query(q).filter(function (c) { return selectedIds.indexOf(c.id) < 0; });
      drop.innerHTML = "";
      if (!list.length) { drop.classList.add("hidden"); return; }
      list.forEach(function (c) {
        var item = el("div", "cd-item");
        item.innerHTML = "<span>" + esc(c.name) + "</span><span class='cd-prov'>" + esc(c.province) + " · " + esc(c.tags[0] || "") + "</span>";
        item.onclick = function () { addCity(c); };
        drop.appendChild(item);
      });
      drop.classList.remove("hidden");
    }

    search.addEventListener("input", function () { renderDrop(); });
    search.addEventListener("focus", function () { renderDrop(); });
    document.addEventListener("click", function (e) {
      if (!e.target.closest(".city-picker")) drop.classList.add("hidden");
    });

    function addCity(c) {
      if (selectedIds.length >= 6) { toast("最多选择 6 个城市"); return; }
      if (selectedIds.indexOf(c.id) >= 0) return;
      selectedIds.push(c.id);
      search.value = "";
      drop.classList.add("hidden");
      renderChips();
      $("queryHint").textContent = "";
    }

    function renderChips() {
      var box = $("selectedChips");
      box.innerHTML = "";
      selectedIds.forEach(function (id) {
        var c = cities.find(function (x) { return x.id === id; });
        if (!c) return;
        var chip = el("span", "chip", esc(c.name) + "<span class='x'>✕</span>");
        chip.querySelector(".x").onclick = function () {
          selectedIds = selectedIds.filter(function (x) { return x !== id; });
          renderChips();
        };
        box.appendChild(chip);
      });
    }

    $("btnAll").onclick = function () {
      if (!cities.length) { toast("城市数据未加载完成，请稍候"); return; }
      rankShowAll = false;
      rankFilter = "";
      $("rankFilter").value = "";
      analyze(true);
    };

    var rankInput = $("rankFilter");
    if (rankInput) {
      rankInput.addEventListener("input", function () {
        rankFilter = rankInput.value;
        renderRanking();
      });
    }

    // 排序方式切换（综合分 / 旅游分）
    Array.prototype.forEach.call(document.querySelectorAll("#sortToggle .sort-btn"), function (btn) {
      btn.addEventListener("click", function () {
        sortMode = btn.getAttribute("data-sort");
        Array.prototype.forEach.call(document.querySelectorAll("#sortToggle .sort-btn"), function (b) {
          b.classList.toggle("active", b === btn);
        });
        rankShowAll = false;
        renderRanking();
        renderMap();
      });
    });

    // 高铁时长筛选（多选；"不限"为清除）
    Array.prototype.forEach.call(document.querySelectorAll("#railFilterBar .rain-chip"), function (chip) {
      chip.addEventListener("click", function () {
        var v = chip.getAttribute("data-rail");
        if (v === "all") {
          railFilter = [];
        } else {
          var n = parseInt(v, 10);
          var idx = railFilter.indexOf(n);
          if (idx >= 0) railFilter.splice(idx, 1);
          else railFilter.push(n);
          railFilter.sort(function (a, b) { return a - b; });
        }
        Array.prototype.forEach.call(document.querySelectorAll("#railFilterBar .rain-chip"), function (c) {
          var cv = c.getAttribute("data-rail");
          if (cv === "all") c.classList.toggle("active", railFilter.length === 0);
          else c.classList.toggle("active", railFilter.indexOf(parseInt(cv, 10)) >= 0);
        });
        rankShowAll = false;
        renderRanking();
        renderMap();
      });
    });

    // 下雨天数筛选（多选；"不限"为清除）
    Array.prototype.forEach.call(document.querySelectorAll("#rainFilterBar .rain-chip"), function (chip) {
      chip.addEventListener("click", function () {
        var v = chip.getAttribute("data-rain");
        if (v === "all") {
          rainFilter = [];
        } else {
          var n = parseInt(v, 10);
          var idx = rainFilter.indexOf(n);
          if (idx >= 0) rainFilter.splice(idx, 1);
          else rainFilter.push(n);
          rainFilter.sort(function (a, b) { return a - b; });
        }
        // 更新按钮状态
        Array.prototype.forEach.call(document.querySelectorAll("#rainFilterBar .rain-chip"), function (c) {
          var cv = c.getAttribute("data-rain");
          if (cv === "all") c.classList.toggle("active", rainFilter.length === 0);
          else c.classList.toggle("active", rainFilter.indexOf(parseInt(cv, 10)) >= 0);
        });
        rankShowAll = false;
        renderRanking();
        renderMap();
      });
    });

    // 滑块
    var sync = function () {
      $("tmaxVal").textContent = $("tmax").value;
      $("tminVal").textContent = $("tmin").value;
      var d = parseInt($("rainDays").value, 10);
      $("rainVal").textContent = d;
      $("rainHint").textContent = "整个行程最多允许 " + d + " 天下雨";
      maybeReanalyze();
    };
    ["tmax", "tmin", "rainDays"].forEach(function (id) {
      $(id).addEventListener("input", sync);
    });
    $("pref").addEventListener("change", maybeReanalyze);

    // 出发地 / 交通方式
    bindOriginUI();

    // 分析
    $("btnAnalyze").onclick = function () { analyze(false); };

    // 设置
    $("btnSettings").onclick = openSettings;
    $("btnCloseModal").onclick = function () { $("settingsModal").classList.add("hidden"); };
    $("settingsModal").addEventListener("click", function (e) {
      if (e.target === $("settingsModal")) $("settingsModal").classList.add("hidden");
    });
    document.querySelectorAll(".key-row .btn-ghost").forEach(function (b) {
      b.onclick = function () { testKey(b.getAttribute("data-test")); };
    });
    $("btnSaveConfig").onclick = saveConfig;
  }

  function maybeReanalyze() {
    if (!Object.keys(resultMap).length) return;
    if (Date.now() - (maybeReanalyze._last || 0) > 350) {
      maybeReanalyze._last = Date.now();
      computeAllScores();
    }
  }

  /* ---------------- 出发地与交通 ---------------- */
  function bindOriginUI() {
    var sel = $("originSel");
    var modeSel = $("modeSel");
    if (origin.name === "浙江德清") sel.value = "deqing";
    else if (origin.name === "上海") sel.value = "shanghai";
    else { sel.value = "custom"; $("customOrigin").value = origin.name; }
    modeSel.value = travelMode;
    updateOriginUI();

    sel.addEventListener("change", function () {
      if (sel.value === "custom") { updateOriginUI(); return; }
      var preset = {
        deqing: { name: "浙江德清", lat: 30.52, lon: 119.98 },
        shanghai: { name: "上海", lat: 31.2304, lon: 121.4737 }
      }[sel.value];
      origin = preset;
      saveOrigin().then(rerunIfNeeded);
      updateOriginUI();
    });

    modeSel.addEventListener("change", function () {
      travelMode = modeSel.value;
      saveOrigin().then(rerunIfNeeded);
      updateOriginUI();
    });

    $("btnCustomOrigin").onclick = function () {
      var name = $("customOrigin").value.trim();
      if (!name) { toast("请输入城市名"); return; }
      APP.geocode(name).then(function (r) {
        if (r) {
          origin = { name: r.name, lat: r.lat, lon: r.lon };
          saveOrigin().then(rerunIfNeeded);
          updateOriginUI();
          toast("出发地已设为 " + r.name);
        } else {
          toast("未找到该城市，请用更完整的地名");
        }
      }).catch(function () { toast("地理编码请求失败"); });
    };
  }

  function updateOriginUI() {
    $("customOriginField").classList.toggle("hidden", $("originSel").value !== "custom");
    var modeTxt = travelMode === "air" ? "飞机" : "高铁";
    $("originHint").textContent = "从 " + origin.name + " 出发 · " + modeTxt;
  }

  function saveOrigin() {
    config = APP.loadConfig();
    config.origin = origin;
    config.travel_mode = travelMode;
    APP.saveConfig(config);
    return Promise.resolve();
  }

  function rerunIfNeeded() {
    if (!Object.keys(resultMap).length) return;
    analyze(allMode);
  }

  /* ---------------- 分析 ---------------- */
  function analyze(all) {
    var start = $("startDate").value, end = $("endDate").value;
    if (!all && !selectedIds.length) { toast("请先选择至少一个城市（或用「分析全部城市」）"); return; }
    if (!start || !end) { toast("请选择出发和返回日期"); return; }
    if (start > end) { toast("返回日期不能早于出发日期"); return; }

    allMode = !!all;
    $("btnAnalyze").disabled = true;
    $("btnAll").disabled = true;
    var label = all ? ("正在分析全部 " + cities.length + " 个城市，首次约需 1-2 分钟…") : "分析中…";
    $("btnAnalyze").textContent = label;
    resultMap = {};
    activeCityId = null;
    var ids = all ? cities.map(function (c) { return c.id; }) : selectedIds.slice();

    APP.getWeather(config, ids, cities, start, end, origin, travelMode, function (done, total) {
      if (all) {
        $("btnAnalyze").textContent = "分析中… " + done + "/" + total;
      }
    })
      .then(function (data) {
        $("btnAnalyze").disabled = false;
        $("btnAll").disabled = false;
        $("btnAnalyze").textContent = "🔍 开始分析";
        if (!data.cities || !data.cities.length) { toast("未获取到数据"); return; }

        var anyEst = data.cities.some(function (c) {
          return c.days.some(function (d) { return d.estimated; });
        });

        data.cities.forEach(function (c) {
          resultMap[c.id] = { data: c };
        });
        computeAllScores();
        $("results").classList.remove("hidden");
        var msg = all ? "已分析全部 " + data.cities.length + " 个城市，按匹配度排行" :
                        (anyEst ? "行程部分超出预报范围，相关日期以「气候估算」展示（橙色标注）" : "");
        if (msg) toast(msg);
      })
      .catch(function (e) {
        $("btnAnalyze").disabled = false;
        $("btnAll").disabled = false;
        $("btnAnalyze").textContent = "🔍 开始分析";
        var msg = (e && e.message) || "";
        try {
          if (e && e.text) msg = JSON.parse(e.text).error || msg;
        } catch (_) {}
        toast("分析失败：" + (msg || "网络错误"));
      });
  }

  /* ---------------- 评分 ---------------- */
  function inputs() {
    return {
      tmax: parseInt($("tmax").value, 10),
      tmin: parseInt($("tmin").value, 10),
      rainDays: parseInt($("rainDays").value, 10),
      pref: $("pref").value
    };
  }

  function computeAllScores() {
    var inp = inputs();
    Object.keys(resultMap).forEach(function (id) {
      var r = resultMap[id];
      r.score = scoreCity(r.data, inp);
    });
    renderRanking();
    renderMap();
    renderSuggestions();
    if (!activeCityId || !resultMap[activeCityId]) {
      var top = Object.keys(resultMap).sort(function (a, b) {
        return resultMap[b].score.overall - resultMap[a].score.overall;
      })[0];
      if (top) showDetail(top);
    } else {
      showDetail(activeCityId);
    }
  }

  /* 雨天判定：天气文案含雨/雷/雪/雹，或降水概率>=50%，二者其一即算雨天。
     与详情表格展示的天气文案保持一致（和风对部分城市 pop 字段不可靠）。 */
  function isRainy(d) {
    if (d.condition && /雨|雷|雪|雹/.test(d.condition)) return true;
    if (d.pop != null && d.pop >= 50) return true;
    return false;
  }

  /* 评分规则（2026-08 修订）：
     1) 最高温达标：当天最高温 <= 期望最高温 -> 该天满分
     2) 最低温达标：当天最低温 >= 期望最低温 -> 该天满分
     3) 下雨达标：实际下雨天数 <= 期望最多下雨天数 -> 满分，超出按每超1天扣20分
     天气分 = (最高+最低+下雨)/3
     总分 = 天气分 + 旅游含量加成(tourism*0.1) + 出行契合度加成(travel_fit*0.1)  (可能>100)
  */
  function scoreCity(c, inp) {
    var days = c.days;
    var n = days.length;
    var okHigh = 0, okLow = 0, rainy = 0;
    var hotOver = 0, coldOver = 0; // 超出期望的温差（℃）
    days.forEach(function (d) {
      if (d.tmax != null && d.tmax <= inp.tmax) okHigh++;
      else if (d.tmax != null) hotOver = Math.max(hotOver, d.tmax - inp.tmax);
      if (d.tmin != null && d.tmin >= inp.tmin) okLow++;
      else if (d.tmin != null) coldOver = Math.max(coldOver, inp.tmin - d.tmin);
      if (isRainy(d)) rainy++;
    });
    var highScore = Math.round(100 * okHigh / n);
    var lowScore = Math.round(100 * okLow / n);
    var rainScore = rainy <= inp.rainDays ? 100 : Math.max(0, 100 - 20 * (rainy - inp.rainDays));
    var weather = Math.round((highScore + lowScore + rainScore) / 3);

    var tourism = c.tourism != null ? c.tourism : 80;
    var travelFit = c.travel_fit != null ? c.travel_fit : 100;
    var overall = Math.round(weather + tourism * 0.1 + travelFit * 0.1);

    var avgHigh = avg(days, "tmax");
    var avgLow = avg(days, "tmin");
    var noRain = n - rainy;
    var estCount = days.filter(function (d) { return d.estimated; }).length;

    return {
      overall: overall, weather: weather, high: highScore, low: lowScore, rain: rainScore,
      okHigh: okHigh, okLow: okLow, rainy: rainy, n: n,
      hotOver: Math.round(hotOver * 10) / 10, coldOver: Math.round(coldOver * 10) / 10,
      avgHigh: avgHigh, avgLow: avgLow, noRain: noRain, estCount: estCount,
      tourism: tourism, travelFit: travelFit
    };
  }

  function avg(days, key) {
    var s = 0, c = 0;
    days.forEach(function (d) { if (d[key] != null) { s += d[key]; c++; } });
    return c ? Math.round(s / c * 10) / 10 : null;
  }

  /* ---------------- 排行 ---------------- */
  function scoreColor(s) {
    if (s >= 90) return "#22c55e";
    if (s >= 70) return "#f59e0b";
    return "#ef4444";
  }

  function scoreOf(id, mode) {
    var sc = resultMap[id].score;
    return mode === "tourism" ? sc.tourism : sc.overall;
  }

  function passesRainFilter(id) {
    if (!rainFilter.length) return true;
    var rainy = resultMap[id].score.rainy;
    for (var i = 0; i < rainFilter.length; i++) {
      var v = rainFilter[i];
      if (v >= 4) { if (rainy >= 4) return true; }
      else if (rainy === v) return true;
    }
    return false;
  }

  function railBucket(h) {
    if (h == null) return 4;
    if (h < 2) return 0;
    if (h < 3) return 1;
    if (h < 5) return 2;
    if (h < 7) return 3;
    return 4;
  }

  function passesRailFilter(id) {
    if (!railFilter.length) return true;
    var b = railBucket(resultMap[id].data.travel_h);
    return railFilter.indexOf(b) >= 0;
  }

  function filteredIds() {
    var fq = rankFilter.trim().toLowerCase();
    return Object.keys(resultMap).filter(function (id) {
      if (!passesRainFilter(id)) return false;
      if (!passesRailFilter(id)) return false;
      if (fq && resultMap[id].data.name.indexOf(fq) < 0) return false;
      return true;
    });
  }

  function toggleVisited(id) {
    if (visitedSet[id]) { delete visitedSet[id]; }
    else { visitedSet[id] = true; }
    config = APP.loadConfig();
    config.visited = Object.keys(visitedSet);
    APP.saveConfig(config);
    renderRanking();
    if (activeCityId === id) showDetail(id);
    toast(visitedSet[id] ? "已标记为去过" : "已标记为没去过");
  }

  function renderRankItem(id, i, best) {
    var r = resultMap[id];
    var c = r.data;
    var sc = r.score;
    var metric = scoreOf(id, sortMode);
    var color = scoreColor(metric);
    var item = el("div", "rank-item" + (id === activeCityId ? " active" : ""));
    var modeIco = travelMode === "air" ? "✈" : "🚄";
    var isVisited = !!visitedSet[id];
    var otherMetric = sortMode === "tourism" ? ("综合" + sc.overall) : ("★旅游" + sc.tourism);
    item.innerHTML =
      "<span class='rank-idx' style='background:" + color + "'>" + (i + 1) + "</span>" +
      "<div class='rank-body'>" +
        "<div class='rank-top'><span class='rank-name'>" + esc(c.name) + "</span>" +
        "<span class='rank-score' style='color:" + color + "'>" + metric + "</span></div>" +
        "<div class='rank-bar'><div class='rank-fill' style='width:" + Math.round(100 * metric / (best || 1)) + "%;background:" + color + "'></div></div>" +
        "<div class='rank-meta'>" +
          "<span>" + otherMetric + "</span>" +
          "<span>天气分 " + sc.weather + "</span>" +
          "<span>高" + sc.high + "%</span><span>低" + sc.low + "%</span>" +
          "<span>" + (sc.rainy <= inputs().rainDays ? "<span class='ok'>✓</span>" : "<span class='no'>✗</span>") + " 雨" + sc.rainy + "天</span>" +
          "<span>🚄" + c.travel_h + "h" + (c.travel_real ? "" : "估") + (c.travel_via ? "·中转" : "") + "</span>" +
          (sc.estCount ? "<span class='est'>估算" + sc.estCount + "天</span>" : "") +
        "</div>" +
        "<div class='rank-meta rank-meta2'>" +
          "<span>" + modeIco + " " + c.dist_km + "km</span>" +
          "<span>单程" + c.travel_h + "h</span>" +
          "<span>契合" + sc.travelFit + "</span>" +
        "</div>" +
      "</div>" +
      "<div class='rank-actions'>" +
        "<button class='mini-btn'>详情</button>" +
        (sc.weather < 80 ? "<button class='mini-btn'>调整</button>" : "") +
        "<button class='visited-btn" + (isVisited ? " on" : "") + "'>" + (isVisited ? "✅ 去过" : "☐ 去过") + "</button>" +
      "</div>";
    var btns = item.querySelectorAll("button");
    btns[0].onclick = function () { showDetail(id); };
    var adjBtn = null, visitBtn = null;
    for (var k = 1; k < btns.length; k++) {
      if (btns[k].classList.contains("visited-btn")) visitBtn = btns[k];
      else adjBtn = btns[k];
    }
    if (adjBtn) adjBtn.onclick = function () { suggestForCity(c, sc); };
    if (visitBtn) visitBtn.onclick = function (e) { e.stopPropagation(); toggleVisited(id); };
    item.onclick = function (e) { if (!e.target.closest("button")) showDetail(id); };
    return item;
  }

  function renderRanking() {
    var box = $("rankList");
    box.innerHTML = "";
    var ids = filteredIds();
    var unvisited = [], visited = [];
    ids.forEach(function (id) { (visitedSet[id] ? visited : unvisited).push(id); });
    var cmp = function (a, b) {
      var d = scoreOf(b, sortMode) - scoreOf(a, sortMode);
      if (d !== 0) return d;
      return resultMap[b].score.overall - resultMap[a].score.overall;
    };
    unvisited.sort(cmp);
    visited.sort(cmp);

    function renderGroup(title, icon, list) {
      if (!list.length) return;
      var limit = rankShowAll ? list.length : 20;
      var shown = list.slice(0, limit);
      var best = list.length ? scoreOf(list[0], sortMode) : 0;
      box.appendChild(el("div", "rank-group-title", icon + " " + title + " <span class='cnt'>" + list.length + " 个</span>"));
      shown.forEach(function (id, i) { box.appendChild(renderRankItem(id, i, best)); });
    }

    renderGroup("没去过", "🆕", unvisited);
    renderGroup("去过", "✅", visited);
    if (!unvisited.length && !visited.length) {
      box.appendChild(el("div", "rank-empty", "没有符合当前筛选条件的城市"));
    }

    var more = $("rankMore");
    var truncated = unvisited.length > 20 || visited.length > 20;
    if (truncated && !rankShowAll) {
      more.classList.remove("hidden");
      more.firstElementChild.textContent = "显示全部 " + ids.length + " 个城市";
      more.firstElementChild.onclick = function () { rankShowAll = true; renderRanking(); };
    } else {
      more.classList.add("hidden");
    }
  }

  /* ---------------- 地图 ---------------- */
  function renderMap() {
    var el0 = $("map");
    if (!mapChart) {
      mapChart = echarts.init(el0);
      fetch("china.json").then(function (r) { return r.json(); }).then(function (geo) {
        echarts.registerMap("china", geo);
        mapChart.setOption(buildMapOption(), true);
      }).catch(function () { toast("地图数据加载失败"); });
    } else {
      mapChart.setOption(buildMapOption(), true);
    }
    mapChart.off("click");
    mapChart.on("click", function (p) {
      if (p.data && p.data.cid) showDetail(p.data.cid);
    });
    window.addEventListener("resize", function () {
      if (mapChart) mapChart.resize();
      if (detailChart) detailChart.resize();
    });
  }

  function buildMapOption() {
    var data = Object.keys(resultMap).filter(function (id) { return passesRainFilter(id) && passesRailFilter(id); }).map(function (id) {
      var r = resultMap[id];
      var cityObj = cities.find(function (x) { return x.id === id; });
      return {
        name: r.data.name, value: [cityObj.lon, cityObj.lat, scoreOf(id, sortMode)],
        cid: id, score: scoreOf(id, sortMode), visited: !!visitedSet[id]
      };
    });
    return {
      tooltip: {
        formatter: function (p) {
          if (p.seriesType === "scatter") {
            return "<b>" + esc(p.name) + "</b><br/>" + (sortMode === "tourism" ? "旅游分：" : "综合分：") + p.value[2] + (p.data.visited ? "<br/>✅ 去过" : "");
          }
          return p.name;
        }
      },
      visualMap: {
        min: 0, max: 120, dimension: 2, show: false,
        inRange: { color: ["#ef4444", "#f59e0b", "#22c55e"] },
        seriesIndex: 1
      },
      geo: {
        map: "china", roam: true, zoom: 1.15, scaleLimit: { min: 1, max: 8 },
        label: { show: false },
        itemStyle: { areaColor: "#eef2f7", borderColor: "#c9d4e3", borderWidth: 0.6 },
        emphasis: { itemStyle: { areaColor: "#dbe7ff" }, label: { show: true, color: "#1f2733" } },
        silent: false
      },
      series: [
        {
          type: "scatter", coordinateSystem: "geo", data: data,
          symbolSize: function (v) { return 9 + v[2] / 120 * 14; },
          itemStyle: { color: function (p) { return scoreColor(p.data.score); }, borderColor: function (p) { return p.data.visited ? "#f59e0b" : "#fff"; }, borderWidth: function (p) { return p.data.visited ? 2.4 : 1.4; } },
          label: { show: true, position: "right", formatter: "{b}", fontSize: 11, color: "#1f2733" },
          zlevel: 2
        }
      ]
    };
  }

  /* ---------------- 详情 ---------------- */
  function showDetail(id) {
    activeCityId = id;
    var r = resultMap[id];
    if (!r) return;
    var c = r.data, sc = r.score;
    var cityObj = cities.find(function (x) { return x.id === id; });
    document.querySelectorAll(".rank-item").forEach(function (e) {
      e.classList.toggle("active", e.querySelector(".rank-name").textContent === c.name);
    });

    var head = $("detailTitle");
    head.innerHTML = "📋 城市详情：<span style='color:#2f7cf6'>" + esc(c.name) + "</span>";
    var box = $("detail");
    box.innerHTML = "";

    var dh = el("div", "detail-head");
    dh.innerHTML =
      "<h3>" + esc(c.name) + " <span class='muted' style='font-size:13px'>" + esc(c.province) + "</span></h3>" +
      "<span class='score-pill' style='background:" + scoreColor(sc.overall) + "'>匹配度 " + sc.overall + "</span>" +
      (cityObj.tags ? cityObj.tags.map(function (t) { return "<span class='tag'>" + esc(t) + "</span>"; }).join("") : "") +
      "<button class='my-visited-toggle" + (visitedSet[id] ? " on" : "") + "'>" + (visitedSet[id] ? "✅ 去过" : "☐ 标记去过") + "</button>";
    var vt = dh.querySelector(".my-visited-toggle");
    if (vt) vt.onclick = function () { toggleVisited(id); };
    box.appendChild(dh);

    var ss = el("div", "stat-strip");
    var modeIco = travelMode === "air" ? "✈" : "🚄";
    var stats = [
      ["行程天数", sc.n + " 天"],
      ["天气分", sc.weather],
      ["旅游含量", "★" + sc.tourism],
      ["出行契合", sc.travelFit],
      [modeIco + " 距离", c.dist_km + "km"],
      ["单程耗时", c.travel_h + "h"],
      ["下雨天数", sc.rainy + "/" + sc.n],
      ["平均最高", sc.avgHigh != null ? sc.avgHigh + "°C" : "—"],
      ["平均最低", sc.avgLow != null ? sc.avgLow + "°C" : "—"],
      ["估算天数", sc.estCount ? sc.estCount + " 天" : "0"]
    ];
    stats.forEach(function (s) {
      var st = el("div", "stat");
      st.innerHTML = "<div class='k'>" + s[0] + "</div><div class='v'>" + s[1] + "</div>";
      ss.appendChild(st);
    });
    box.appendChild(ss);

    var scoreNote = el("div", "hint");
    scoreNote.innerHTML =
      "总分 = 天气分 " + sc.weather + " ＋ 旅游含量 +" + Math.round(sc.tourism * 0.1) +
      " ＋ 出行契合 +" + Math.round(sc.travelFit * 0.1) + " = <b>" + sc.overall + "</b>" +
      "　（天气分 = 最高温达标 " + sc.high + "% ＋ 最低温达标 " + sc.low + "% ＋ 下雨达标 " + sc.rainy + "/" + inputs().rainDays + " 天 的平均）";
    box.appendChild(scoreNote);

    var chartDiv = el("div", "chart-box");
    box.appendChild(chartDiv);
    renderDetailChart(chartDiv, c);

    var srcNote = el("div", "hint");
    srcNote.innerHTML = "数据来源：" + c.days.map(function (d) {
      return "<span class='badge-src badge-" + d.source + "'>" + esc(d.source_label) + "</span>";
    }).filter(function (v, i, a) { return a.indexOf(v) === i; }).join(" ");
    box.appendChild(srcNote);

    var idxTitle = el("div", "section-title", "🧥 生活指数");
    box.appendChild(idxTitle);
    var idxBox = el("div", "idx-chips");
    box.appendChild(idxBox);
    APP.getIndices(config, cityObj).then(function (idxArr) {
      var idx = idxArr && idxArr.length ? idxArr : localIndices(c);
      idxBox.innerHTML = "";
      idx.forEach(function (it) {
        var ch = el("div", "idx-chip", "<b>" + esc(it.name) + "</b><span>" + esc(it.category || it.text) + "</span>");
        idxBox.appendChild(ch);
      });
    }).catch(function () {
      var idx = localIndices(c);
      idxBox.innerHTML = "";
      idx.forEach(function (it) {
        var ch = el("div", "idx-chip", "<b>" + esc(it.name) + "</b><span>" + esc(it.text) + "</span>");
        idxBox.appendChild(ch);
      });
    });

    var dt = el("div", "section-title", "📅 逐日天气");
    box.appendChild(dt);
    var wrap = el("div", "day-wrap");
    var table = el("table", "day-table");
    var headRow = "<tr><th>日期</th><th>星期</th><th>天气</th><th>最高</th><th>最低</th><th>降水概率</th><th>来源</th></tr>";
    var rows = c.days.map(function (d) {
      var dt2 = new Date(d.date + "T00:00:00");
      var icon = COND_ICON[d.condition] || "❔";
      var popCell = isRainy(d) ? "有雨" : (d.pop != null ? d.pop + "%" : "—");
      return "<tr class='" + (d.estimated ? "est" : "") + "'>" +
        "<td>" + d.date + "</td>" +
        "<td>" + WEEK[dt2.getDay()] + "</td>" +
        "<td><span class='cond'>" + icon + " " + esc(d.condition) + "</span></td>" +
        "<td>" + (d.tmax != null ? d.tmax + "°" : "—") + "</td>" +
        "<td>" + (d.tmin != null ? d.tmin + "°" : "—") + "</td>" +
        "<td>" + popCell + "</td>" +
        "<td><span class='badge-src badge-" + d.source + "'>" + esc(d.source_label) + "</span></td>" +
        "</tr>";
    }).join("");
    table.innerHTML = headRow + rows;
    wrap.appendChild(table);
    box.appendChild(wrap);

    box.appendChild(el("div", "section-title", "🏞 旅行攻略"));
    var gb = el("div", "guide-box");
    gb.innerHTML =
      "<p><b>简介：</b>" + esc(cityObj.intro) + "</p>" +
      "<p><b>最佳季节：</b>" + esc(cityObj.best_season) + "　<b>建议游玩：</b>" + esc(cityObj.suggested_days) + " 天</p>";
    box.appendChild(gb);

    box.appendChild(el("div", "section-title", "🍜 当地美食"));
    var fc = el("div", "food-chips");
    (cityObj.cuisine || []).forEach(function (f) {
      fc.appendChild(el("span", "food-chip", esc(f)));
    });
    box.appendChild(fc);

    box.appendChild(el("div", "section-title", "📍 必去景点"));
    var poiBox = el("div", "poi-list");
    poiBox.innerHTML = "<div class='hint'>加载中…</div>";
    box.appendChild(poiBox);
    APP.getPoi(config, cityObj).then(function (res) {
      poiBox.innerHTML = "";
      res.pois.forEach(function (p) {
        var it = el("div", "poi-item");
        var rating = p.rating ? "<span class='rating'>★" + esc(p.rating) + "</span>" : "";
        var tel = p.tel ? "<div class='pt'>☎ " + esc(p.tel) + "</div>" : "";
        var addr = p.address ? "<div class='pt'>" + esc(p.address) + "</div>" : "";
        it.innerHTML = "<div class='pn'>" + esc(p.name) + " " + rating + "</div>" +
          (p.type ? "<div class='pt'>" + esc(p.type) + "</div>" : "") + addr + tel;
        poiBox.appendChild(it);
      });
      if (!res.pois.length) poiBox.innerHTML = "<div class='hint'>暂无景点数据</div>";
    }).catch(function () {
      poiBox.innerHTML = "<div class='hint'>景点数据加载失败</div>";
    });

    box.appendChild(el("div", "section-title", "💬 行程小贴士"));
    var tip = el("div", "guide-box");
    tip.innerHTML = buildTips(c, sc, cityObj);
    box.appendChild(tip);
  }

  function renderDetailChart(container, c) {
    var days = c.days;
    var dates = days.map(function (d) { return d.date.slice(5); });
    var inp = inputs();
    var tmaxData = days.map(function (d) { return d.tmax; });
    var tminData = days.map(function (d) { return d.tmin; });
    var markAreas = [];
    var inEst = false, start = 0;
    days.forEach(function (d, i) {
      if (d.estimated && !inEst) { inEst = true; start = i; }
      if (!d.estimated && inEst) { markAreas.push([{ xAxis: dates[start] }, { xAxis: dates[i - 1] }]); inEst = false; }
    });
    if (inEst) markAreas.push([{ xAxis: dates[start] }, { xAxis: dates[dates.length - 1] }]);

    var option = {
      tooltip: { trigger: "axis" },
      legend: { data: ["最高温", "最低温", "期望最高温", "期望最低温"], top: 0 },
      grid: { left: 44, right: 14, top: 34, bottom: 26 },
      xAxis: { type: "category", data: dates, axisLabel: { fontSize: 10.5 } },
      yAxis: { type: "value", scale: true, axisLabel: { formatter: "{value}°" } },
      series: [
        {
          name: "最高温", type: "line", data: tmaxData, symbol: "circle", symbolSize: 5,
          lineStyle: { width: 2.5, color: "#ef4444" }, itemStyle: { color: "#ef4444" },
          markLine: {
            symbol: "none", silent: true,
            lineStyle: { type: "dashed", color: "#f97316", width: 1.5 },
            label: { formatter: "期望最高 {c}°", position: "insideEndTop", color: "#f97316", fontSize: 11 },
            data: [{ yAxis: inp.tmax }]
          },
          markArea: { silent: true, itemStyle: { color: "rgba(249,115,22,0.10)" }, data: markAreas },
          z: 3
        },
        {
          name: "最低温", type: "line", data: tminData, symbol: "circle", symbolSize: 5,
          lineStyle: { width: 2.5, color: "#2f7cf6" }, itemStyle: { color: "#2f7cf6" },
          markLine: {
            symbol: "none", silent: true,
            lineStyle: { type: "dashed", color: "#0ea5e9", width: 1.5 },
            label: { formatter: "期望最低 {c}°", position: "insideEndBottom", color: "#0ea5e9", fontSize: 11 },
            data: [{ yAxis: inp.tmin }]
          },
          z: 3
        }
      ]
    };
    if (detailChart) { detailChart.dispose(); detailChart = null; }
    detailChart = echarts.init(container);
    detailChart.setOption(option);
  }

  function localIndices(c) {
    var days = c.days;
    var tmax = days.reduce(function (a, d) { return a + (d.tmax || 0); }, 0) / Math.max(1, days.length);
    var rainy = days.filter(function (d) { return isRainy(d); }).length;
    var sunny = days.filter(function (d) { return /晴|多云/.test(d.condition || ""); }).length;
    var cloth = tmax > 26 ? "短袖清凉装" : tmax > 18 ? "长袖/薄外套" : tmax > 10 ? "风衣/卫衣" : "棉袄/厚外套";
    var uv = sunny / Math.max(1, days.length) > 0.6 ? "紫外线较强，注意防晒" : "紫外线中等，可涂防晒";
    var travel = rainy / Math.max(1, days.length) > 0.5 ? "多雨，建议备伞并灵活安排行程" : "天气总体适合出游";
    return [
      { name: "穿衣", text: cloth },
      { name: "紫外线", text: uv },
      { name: "出游指数", text: travel },
      { name: "带伞", text: rainy > 0 ? "建议备伞" : "基本无需带伞" }
    ];
  }

  function buildTips(c, sc, cityObj) {
    var tips = [];
    var inp = inputs();
    if (sc.estCount > 0) tips.push("本行程有 " + sc.estCount + " 天超出预报范围，已用该城市气候平均值估算，建议临近出行时再确认。");
    if (sc.hotOver > 0) tips.push("最高温超出期望最多约 " + sc.hotOver + "°C，体感可能偏热，注意防暑。");
    if (sc.coldOver > 0) tips.push("最低温低于期望最多约 " + sc.coldOver + "°C，早晚较凉，记得带件外套。");
    if (sc.rainy > inp.rainDays) tips.push("行程中有 " + sc.rainy + " 天可能下雨，超出你期望的 " + inp.rainDays + " 天，请随身带伞。");
    if (sc.travelFit < 90) {
      if (c.dist_km <= 400) tips.push("此城离出发地较近（约 " + c.dist_km + "km），行程较长时略显太近，可考虑更远的目的地。");
      else tips.push("此城离出发地较远（约 " + c.dist_km + "km，单程 " + c.travel_h + "h），往返交通占比较多，注意时间安排。");
    }
    tips.push("旺季出行建议提前订酒店和景区门票；山区景区（如黄山、峨眉山、张家界）山顶温度比山下低 5~10°C。");
    return tips.map(function (t) { return "<p>• " + esc(t) + "</p>"; }).join("");
  }

  /* ---------------- 软性调整建议 ---------------- */
  function renderSuggestions() {
    var inp = inputs();
    var sugs = [];
    var ids = Object.keys(resultMap);

    function unlock(dim, delta) {
      var test = Object.assign({}, inp);
      if (dim === "tmax") test.tmax += delta;
      if (dim === "tmin") test.tmin -= delta;
      if (dim === "rainDays") test.rainDays += delta;
      var count = 0, names = [];
      ids.forEach(function (id) {
        var r = resultMap[id];
        if (r.score.weather < 80) {
          var s = scoreCity(r.data, test);
          if (s.weather >= 80) { count++; names.push(r.data.name); }
        }
      });
      return { count: count, names: names };
    }

    var bestHigh = { delta: 0, count: 0 };
    for (var d1 = 1; d1 <= 5; d1++) {
      var u = unlock("tmax", d1);
      if (u.count > bestHigh.count) bestHigh = { delta: d1, count: u.count, names: u.names };
    }
    if (bestHigh.count > 0) {
      sugs.push({
        text: "把期望最高温度放宽到 <b>" + (inp.tmax + bestHigh.delta) + "°C</b>（+" + bestHigh.delta + "）",
        apply: function () { $("tmax").value = inp.tmax + bestHigh.delta; $("tmaxVal").textContent = inp.tmax + bestHigh.delta; },
        extra: "天气分可上80：" + bestHigh.names.join("、")
      });
    }

    var bestLow = { delta: 0, count: 0 };
    for (var d2 = 1; d2 <= 5; d2++) {
      var u2 = unlock("tmin", d2);
      if (u2.count > bestLow.count) bestLow = { delta: d2, count: u2.count, names: u2.names };
    }
    if (bestLow.count > 0) {
      sugs.push({
        text: "把期望最低温度放宽到 <b>" + (inp.tmin - bestLow.delta) + "°C</b>（-" + bestLow.delta + "）",
        apply: function () { $("tmin").value = inp.tmin - bestLow.delta; $("tminVal").textContent = inp.tmin - bestLow.delta; },
        extra: "天气分可上80：" + bestLow.names.join("、")
      });
    }

    var bestRain = { delta: 0, count: 0 };
    for (var d3 = 1; d3 <= 3; d3++) {
      var u3 = unlock("rainDays", d3);
      if (u3.count > bestRain.count) bestRain = { delta: d3, count: u3.count, names: u3.names };
    }
    if (bestRain.count > 0) {
      sugs.push({
        text: "把「最多下雨天数」放宽到 <b>" + (inp.rainDays + bestRain.delta) + " 天</b>（+" + bestRain.delta + "）",
        apply: function () { $("rainDays").value = inp.rainDays + bestRain.delta; $("rainVal").textContent = inp.rainDays + bestRain.delta; },
        extra: "天气分可上80：" + bestRain.names.join("、")
      });
    }

    var bar = $("suggestBar");
    var box = $("sugChips");
    box.innerHTML = "";
    if (!sugs.length) { bar.classList.add("hidden"); return; }
    bar.classList.remove("hidden");
    sugs.forEach(function (s) {
      var ch = el("div", "sug-chip", s.text + " <span class='muted'>（" + s.extra + "）</span>");
      ch.onclick = function () { s.apply(); toast("已应用调整，正在重新计算…"); };
      box.appendChild(ch);
    });
  }

  function suggestForCity(c, sc) {
    var inp = inputs();
    var cityObj = cities.find(function (x) { return x.id === c.id; });
    var msgs = [];
    if (sc.hotOver > 0) msgs.push("最高温超出期望最多 " + sc.hotOver + "°C（" + (sc.n - sc.okHigh) + " 天超）");
    if (sc.coldOver > 0) msgs.push("最低温低于期望最多 " + sc.coldOver + "°C（" + (sc.n - sc.okLow) + " 天低）");
    if (sc.rainy > inp.rainDays) msgs.push("下雨 " + sc.rainy + " 天，超过期望的 " + inp.rainDays + " 天");
    if (!msgs.length) { toast(cityObj.name + " 完全符合你的期望 👍"); return; }
    toast(cityObj.name + "：\n" + msgs.join("\n"));
  }

  /* ---------------- 设置 ---------------- */
  function openSettings() {
    config = APP.loadConfig();
    var c = APP.configView(config);
    $("qwKey").value = "";
    $("qwHost").value = "";
    $("amapKey").value = "";
    $("qwHost").placeholder = c.qweather_host ? "已配置（" + c.qweather_host + "），留空则保持不变" : "如 abc1234.re.qweatherapi.com";
    $("qwKey").placeholder = c.qweather_set ? "已配置（" + c.qweather_key + "），留空则保持不变" : "粘贴 QWeather API Key";
    $("amapKey").placeholder = c.amap_set ? "已配置（" + c.amap_key + "），留空则保持不变" : "粘贴高德 Web 服务 Key";
    $("testMsgHost").textContent = c.qweather_host ? "✓ 已配置" : "";
    $("testMsgHost").className = "test-msg ok";
    $("testMsgQw").textContent = c.qweather_set ? "✓ 已配置" : "";
    $("testMsgQw").className = "test-msg ok";
    $("testMsgAmap").textContent = c.amap_set ? "✓ 已配置" : "";
    $("testMsgAmap").className = "test-msg ok";
    $("settingsModal").classList.remove("hidden");
  }

  // 手机版：用输入框当前值直接测试（不依赖后端）
  function testKey(service) {
    var msgEl = service === "qweather" ? $("testMsgQw") : $("testMsgAmap");
    var cfg = APP.loadConfig();
    if (service === "qweather") {
      var qk = $("qwKey").value.trim(), hostVal = $("qwHost").value.trim();
      if (qk) cfg.qweather_key = qk;
      if (hostVal) cfg.qweather_host = hostVal;
    } else {
      var ak = $("amapKey").value.trim();
      if (ak) cfg.amap_key = ak;
    }
    msgEl.className = "test-msg";
    msgEl.textContent = "测试中…";
    var p = service === "qweather" ? APP.testQweather(cfg) : APP.testAmap(cfg);
    p.then(function (r) {
      msgEl.textContent = r.message;
      msgEl.className = "test-msg " + (r.ok ? "ok" : "err");
    }).catch(function () {
      msgEl.textContent = "请求失败";
      msgEl.className = "test-msg err";
    });
  }

  function saveConfig() {
    var cfg = APP.loadConfig();
    var qw = $("qwKey").value.trim(), am = $("amapKey").value.trim(), h = $("qwHost").value.trim();
    if (qw) cfg.qweather_key = qw;
    if (h) cfg.qweather_host = h;
    if (am) cfg.amap_key = am;
    if (!qw && !am && !h) { toast("未填写任何内容"); return; }
    APP.saveConfig(cfg);
    config = cfg;
    updateModeBadge();
    $("settingsModal").classList.add("hidden");
    toast("设置已保存");
  }

  document.addEventListener("DOMContentLoaded", init);
})();
