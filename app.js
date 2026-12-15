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
  var provinceChart = null;
  var province = "";        // 已选省份（""=不限）
  var onlyProvince = false; // 排行是否只看本省
  var chinaGeoPromise = null; // china.json 只拉一次，两个地图共用
  var chinaGeo = null;        // 已解析的 geojson（画省界轮廓用）
  var provinceZoom = 1;       // 省份示意地图的自适应缩放（renderProvinceMap 里按容器算）
  var detailChart = null;
  // 演唱会提醒只在电脑端本地服务（app.py，默认 8327 端口）启用；
  // 手机端是纯静态页面，无法自动刷新，直接不加载该功能。
  var IS_DESKTOP_APP = /^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname) && location.port === "8327";
  var concertEvents = [];   // 演唱会提醒数据（data/concerts.json）
  var concertUpdated = "";  // 快照更新时间，用于提示数据可能过期
  var concertReady = null;  // 加载 Promise，分析前等待，避免首次点击时数据还没到
  var concertAutoState = { tried: false, inFlight: false, supported: true, lastAt: 0, applied: false };
  var currentTrip = null;   // 最近一次分析的起止日期，用于刷新演出数据后重新匹配
  var monthlyPicks = {};    // 12 个月推荐（data/monthly_picks.json）
  var monthlySource = "";
  var monthlyNote = "";
  var monthlyLoaded = false;

  var COND_ICON = {
    "晴": "☀️", "多云": "⛅", "阴": "☁️", "小雨": "🌦️", "阵雨": "🌦️",
    "中雨": "🌧️", "大雨": "🌧️", "雷阵雨": "⛈️", "雪": "🌨️", "雾": "🌫️",
    "冰雹": "🌨️", "有雨": "🌧️", "无数据": "❔"
  };
  var WEEK = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

  /* 行程内气温变化阈值（按日均温 = (最高温+最低温)/2 计算）：
     - 24 小时变化 ≥5°C：明显升温/降温；≥8°C：剧烈升温/降温
     - 昼夜温差 ≥12°C：昼夜温差大
     - 全程日均温最高与最低相差 ≥10°C：行程温差大 */
  var SWING_MIN = 5;
  var SWING_STRONG = 8;
  var DIURNAL_MIN = 12;
  var TRIP_RANGE_MIN = 10;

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

  /* ---------------- 演唱会提醒数据 ---------------- */
  function isISODate(s) {
    return /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
  }

  function expandDateRange(start, end) {
    var out = [];
    var s = new Date(start + "T00:00:00");
    var e = new Date(end + "T00:00:00");
    if (isNaN(s.getTime()) || isNaN(e.getTime())) return out;
    while (s <= e && out.length < 60) {
      var m = ("0" + (s.getMonth() + 1)).slice(-2);
      var d = ("0" + s.getDate()).slice(-2);
      out.push(s.getFullYear() + "-" + m + "-" + d);
      s.setDate(s.getDate() + 1);
    }
    return out;
  }

  function normalizeConcerts(res) {
    var list = (res && res.events) || [];
    var out = [];
    list.forEach(function (e) {
      if (!e) return;
      var dates = Array.isArray(e.dates) ? e.dates.filter(isISODate) : [];
      if (!dates.length && e.start) dates = expandDateRange(e.start, e.end || e.start);
      if (!dates.length) return;
      dates.sort();
      out.push({
        id: String(e.id || ""),
        city: e.city || "",
        artist: e.artist || "",
        name: e.name || "",
        venue: e.venue || "",
        price: e.price || "",
        tier: e.tier || 1,
        url: e.url || "",
        dates: dates,
        start: dates[0],
        end: dates[dates.length - 1]
      });
    });
    return out;
  }

  function loadConcerts() {
    return fetchJSON("data/concerts.json").then(function (res) {
      if (concertAutoState.applied) return;
      concertEvents = normalizeConcerts(res);
      concertUpdated = String((res && res.updated) || "");
    }).catch(function () {
      if (concertAutoState.applied) return;
      concertEvents = [];
      concertUpdated = "";
    });
  }

  function applyConcertPayload(res) {
    if (!res || res.ok === false || !Array.isArray(res.events)) return false;
    concertEvents = normalizeConcerts({ events: res.events });
    if (res.updated != null) concertUpdated = String(res.updated || "");
    concertAutoState.applied = true;
    return true;
  }

  function updateConcertAnnotations() {
    if (!currentTrip || !Object.keys(resultMap).length) return;
    Object.keys(resultMap).forEach(function (id) {
      var r = resultMap[id];
      if (r && r.data) r.concerts = concertsForCity(r.data, currentTrip.start, currentTrip.end);
    });
    renderRanking();
    renderMap();
    if (activeCityId && resultMap[activeCityId]) showDetail(activeCityId);
  }

  /* 电脑端（app.py 本地服务）在选城市/开始分析时自动刷新演出快照；
     手机静态版没有 /api 接口，失败后自动关闭本功能，不影响使用。 */
  function maybeAutoRefreshConcerts() {
    if (!IS_DESKTOP_APP) return;
    var now = Date.now();
    if (!concertAutoState.supported || concertAutoState.inFlight) return;
    if (concertAutoState.tried && now - concertAutoState.lastAt < 6 * 3600 * 1000) return;
    concertAutoState.tried = true;
    concertAutoState.lastAt = now;
    concertAutoState.inFlight = true;
    fetchJSON("/api/concerts/refresh", { method: "POST" })
      .then(function (res) {
        concertAutoState.inFlight = false;
        if (!res || res.ok === false) return;
        if (applyConcertPayload(res) && res.refreshed) updateConcertAnnotations();
      })
      .catch(function () {
        concertAutoState.inFlight = false;
        concertAutoState.supported = false;
      });
  }

  function normCityName(s) {
    return String(s == null ? "" : s).replace(/^中国/, "").replace(/市$/, "").replace(/\s+/g, "").trim();
  }

  function concertsForCity(city, startStr, endStr) {
    var name = normCityName(city.name);
    var hits = [];
    concertEvents.forEach(function (e) {
      if (normCityName(e.city) !== name) return;
      var overlap = e.dates.some(function (d) { return d >= startStr && d <= endStr; });
      if (overlap) hits.push(e);
    });
    hits.sort(function (a, b) { return a.start < b.start ? -1 : a.start > b.start ? 1 : 0; });
    return hits;
  }

  function concertBadgeHtml(list) {
    if (!list || !list.length) return "";
    var first = list[0];
    var label = first.artist || first.name;
    if (label.length > 16) label = label.slice(0, 16) + "…";
    var tip = list.map(function (e) {
      var span = e.start === e.end ? e.start : e.start + " 至 " + e.end;
      return (e.artist || e.name) + "（" + span + "，" + (e.venue || "场馆待定") + "）";
    }).join("；");
    return "<span class='concert-badge' title='" + esc(tip) + "'>🎤 " + esc(label) +
      (list.length > 1 ? " +" + (list.length - 1) : "") + "</span>";
  }

  /* ---------------- 初始化 ---------------- */
  function init() {
    config = APP.loadConfig();
    concertReady = IS_DESKTOP_APP ? loadConcerts() : Promise.resolve();
    if (!IS_DESKTOP_APP) {
      var cg = document.getElementById("concertGuide");
      if (cg) cg.classList.add("hidden");
      var foot = document.getElementById("footSources");
      if (foot) foot.textContent = "数据来源：和风天气 / Open-Meteo / 高德开放平台 ｜ 本应用仅本地运行，数据不出本机";
    }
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
        populateProvinceSelect();
        applyProvince(config.province || "", { noSave: true, noRerender: true });
        loadMonthlyPicks();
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
    parts.push(qwOk ? "和风已接入" : "预览模式");
    if (config.amap_key) parts.push("高德已接入");
    var el = $("modeBadge");
    el.textContent = parts.join(" · ");
    el.title = qwOk
      ? "已接入和风天气与高德开放平台"
      : "预览模式：天气走 Open-Meteo 免费数据，超出预报范围的日期用本地气候平均估算";
  }

  /* ---------------- 城市选择 ---------------- */
  function addCity(c) {
    if (!c) return false;
    if (selectedIds.length >= 6) { toast("最多选择 6 个城市"); return false; }
    if (selectedIds.indexOf(c.id) >= 0) return false;
    selectedIds.push(c.id);
    var search = $("citySearch");
    if (search) search.value = "";
    var drop = $("cityDrop");
    if (drop) drop.classList.add("hidden");
    renderChips();
    maybeAutoRefreshConcerts();
    var hint = $("queryHint");
    if (hint) hint.textContent = "";
    return true;
  }

  function renderChips() {
    var box = $("selectedChips");
    if (!box) return;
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
    renderMonthlyPicks();
    renderProvincePreview();
  }

  /* ---------------- 每月推荐 ---------------- */
  function selectedMonth() {
    var v = $("startDate") ? $("startDate").value : "";
    if (v && v.length >= 7) return parseInt(v.slice(5, 7), 10);
    return new Date().getMonth() + 1;
  }

  function renderMonthlyPicks() {
    var card = $("monthlyCard");
    if (!card) return;
    if (!monthlyLoaded || !cities.length) { card.classList.add("hidden"); return; }
    var month = selectedMonth();
    var picks = monthlyPicks[String(month)] || [];
    var title = $("monthlyTitle");
    if (title) title.textContent = "📅 " + month + " 月推荐";
    var grid = $("monthlyGrid");
    if (!grid) return;
    grid.innerHTML = "";
    var valid = [];
    picks.forEach(function (p) {
      var city = cities.find(function (c) { return c.name === p.city; });
      if (!city) return;
      valid.push({ city: city, pick: p });
      var chosen = selectedIds.indexOf(city.id) >= 0;
      var item = el("div", "monthly-item" + (chosen ? " selected" : ""));
      item.innerHTML =
        "<div class='mi-top'><span class='mi-name'>" + esc(city.name) + "</span>" +
        "<span class='mi-tag'>" + esc((city.tags || [])[0] || "") + "</span></div>" +
        "<div class='mi-reason'>" + esc(p.reason || "") + "</div>" +
        (chosen ? "<div class='mi-selected'>✓ 已加入</div>" : "");
      item.onclick = function () { addCity(city); };
      grid.appendChild(item);
    });
    var btn = $("btnMonthlyAnalyze");
    if (btn) {
      btn.disabled = !valid.length;
      btn.onclick = function () {
        selectedIds = valid.map(function (x) { return x.city.id; }).slice(0, 6);
        renderChips();
        analyze(false);
      };
    }
    var source = $("monthlySource");
    if (source) source.textContent = monthlySource;
    var hint = $("monthlyHint");
    if (hint) hint.textContent = monthlyNote || "点击城市卡片加入选择，最多 6 个";
    card.classList.remove("hidden");
  }

  function loadMonthlyPicks() {
    return fetchJSON("data/monthly_picks.json").then(function (res) {
      monthlyPicks = (res && res.months) || {};
      monthlySource = (res && res.source) || "参考国家地理等旅行榜单与季节气候数据整理";
      monthlyNote = (res && res.note) || "";
      monthlyLoaded = true;
      renderMonthlyPicks();
    }).catch(function () {
      monthlyLoaded = false;
      var card = $("monthlyCard");
      if (card) card.classList.add("hidden");
    });
  }

  /* ---------------- 省份选择 / 省份示意地图 ---------------- */
  function provinceCities() {
    if (!province) return [];
    return cities.filter(function (c) { return c.province === province; });
  }

  function provinceCityIds() {
    return provinceCities().map(function (c) { return c.id; });
  }

  function populateProvinceSelect() {
    var sel = $("provinceSel");
    if (!sel) return;
    var seen = {}, list = [];
    cities.forEach(function (c) {
      if (!c.province || seen[c.province]) return;
      seen[c.province] = 1;
      list.push(c.province);
    });
    sel.innerHTML = "<option value=''>不限（只分析已选城市）</option>" +
      list.map(function (p) {
        return "<option value='" + esc(p) + "'>" + esc(p) + "（" + cities.filter(function (c) { return c.province === p; }).length + " 城）</option>";
      }).join("");
    sel.value = province;
  }

  function applyProvince(name, opts) {
    opts = opts || {};
    province = name || "";
    if (!province) onlyProvince = false;
    var sel = $("provinceSel");
    if (sel && sel.value !== province) sel.value = province;

    var hint = $("provinceHint");
    if (hint) {
      if (!province) {
        hint.textContent = "选省份后，分析时自动纳入本省全部候选城市";
      } else {
        var names = provinceCities().map(function (c) { return c.name; });
        var brief = names.slice(0, 8).join("、") + (names.length > 8 ? " 等" : "");
        hint.textContent = province + " 共 " + names.length + " 个候选城市：" + brief +
          "。分析时全部纳入，示意图见下方。";
      }
    }

    var btn = $("btnOnlyProv");
    if (btn) {
      btn.classList.toggle("hidden", !province);
      btn.classList.toggle("on", onlyProvince);
      btn.textContent = onlyProvince ? "✓ 只看本省" : "只看本省";
    }

    renderProvincePreview();
    renderProvinceMap();

    if (!opts.noSave) {
      config = APP.loadConfig();
      config.province = province;
      APP.saveConfig(config);
    }
    if (!opts.noRerender && Object.keys(resultMap).length) {
      renderRanking();
      if (!$("results").classList.contains("hidden")) renderMap();
      var missing = province ? provinceCityIds().filter(function (id) { return !resultMap[id]; }).length : 0;
      var qh = $("queryHint");
      if (qh) {
        qh.textContent = missing
          ? "本省还有 " + missing + " 个城市未分析，点「开始分析」一并纳入"
          : "";
      }
    }
  }

  function renderProvincePreview() {
    var box = $("provincePreview");
    if (!box) return;
    var cnt = $("provinceCount");
    box.innerHTML = "";
    if (!province) {
      if (cnt) cnt.textContent = "";
      box.innerHTML = "<span class='hint'>未选择省份</span>";
      return;
    }
    var list = provinceCities();
    if (cnt) cnt.textContent = "（" + list.length + " 个，点击加入/移出）";
    list.forEach(function (c) {
      var on = selectedIds.indexOf(c.id) >= 0;
      var r = resultMap[c.id];
      var label = esc(c.name) + (r
        ? " <b style='color:" + scoreColor(r.score.overall) + "'>" + r.score.overall + "</b>"
        : "");
      var chip = el("button", "prov-chip" + (on ? " on" : ""), label);
      chip.type = "button";
      chip.title = c.name + " · " + (c.tags || []).slice(0, 2).join(" / ") +
        (r ? " · 综合 " + r.score.overall + " / 天气 " + r.score.weather : " · 未分析");
      chip.onclick = function () {
        if (on) {
          selectedIds = selectedIds.filter(function (x) { return x !== c.id; });
          renderChips();
        } else {
          addCity(c);
        }
      };
      box.appendChild(chip);
    });
    renderProvinceSummary(list);
  }

  /* 右侧结论区：把本省已分析的城市压成几句话，省得用户自己在排行里翻 */
  function renderProvinceSummary(list) {
    var box = $("provinceSummary");
    if (!box) return;
    box.innerHTML = "";
    if (!province || !list || !list.length) return;
    var scored = list.filter(function (c) { return !!resultMap[c.id]; })
      .map(function (c) { return resultMap[c.id]; });
    if (!scored.length) {
      box.innerHTML = "<span class='hint'>点「开始分析」后，这里给出本省结论（最匹配 / 雨天最少 / 平均分）。</span>";
      return;
    }
    var byScore = scored.slice().sort(function (a, b) { return b.score.overall - a.score.overall; });
    var best = byScore[0];
    var byRain = scored.slice().sort(function (a, b) {
      return a.score.rainy - b.score.rainy || b.score.overall - a.score.overall;
    })[0];
    var avg = Math.round(scored.reduce(function (s, r) { return s + r.score.overall; }, 0) / scored.length);
    var rains = scored.map(function (r) { return r.score.rainy; });
    var minRain = Math.min.apply(null, rains), maxRain = Math.max.apply(null, rains);
    var rows = [
      "已分析 <b>" + scored.length + " / " + list.length + "</b> 城 · 平均综合分 <b>" + avg + "</b>",
      "最匹配：<b>" + esc(best.data.name) + " " + best.score.overall + "</b>" +
        "（天气 " + best.score.weather + " · 雨 " + best.score.rainy + " 天 · 单程 " + best.data.travel_h + "h）"
    ];
    if (maxRain > minRain) {
      rows.push("雨天最少：<b>" + esc(byRain.data.name) + " " + byRain.score.rainy + " 天</b>" +
        "（综合 " + byRain.score.overall + "）");
    }
    box.innerHTML = rows.map(function (t) { return "<div>" + t + "</div>"; }).join("");
  }

  function ensureChinaGeo() {
    if (!chinaGeoPromise) {
      chinaGeoPromise = fetch("china.json")
        .then(function (r) { return r.json(); })
        .then(function (geo) {
          chinaGeo = geo;
          echarts.registerMap("china", geo);
          return geo;
        })
        .catch(function () {
          chinaGeoPromise = null;
          toast("地图数据加载失败");
          return null;
        });
    }
    return chinaGeoPromise;
  }

  /* 省界轮廓画在最上层：省内城市点密集时，底下的区域高亮会被盖住，靠这层蓝线保证「标亮省份」看得见 */
  function provinceOutlineSeries() {
    if (!chinaGeo || !province) return null;
    var feat = (chinaGeo.features || []).filter(function (f) {
      return f.properties && f.properties.name === province;
    })[0];
    if (!feat || !feat.geometry) return null;
    var g = feat.geometry;
    var polys = g.type === "Polygon" ? [g.coordinates] : (g.coordinates || []);
    var rings = [];
    polys.forEach(function (poly) {
      (poly || []).forEach(function (ring) {
        if (!ring || ring.length < 3) return;
        var coords = ring.map(function (pt) { return [pt[0], pt[1]]; });
        var a = coords[0], b = coords[coords.length - 1];
        if (a[0] !== b[0] || a[1] !== b[1]) coords.push([a[0], a[1]]);
        rings.push({ coords: coords });
      });
    });
    if (!rings.length) return null;
    return {
      type: "lines", coordinateSystem: "geo", polyline: true, silent: true,
      zlevel: 4,
      lineStyle: { color: "#1d4fd7", width: 2, opacity: 0.95 },
      data: rings
    };
  }

  /* 省份名标在省份中心（白底蓝字）：省内城市点密集时，光靠浅蓝填充看不出高亮的是哪块 */
  function provinceNameSeries() {
    if (!chinaGeo || !province) return null;
    var feat = (chinaGeo.features || []).filter(function (f) {
      return f.properties && f.properties.name === province;
    })[0];
    if (!feat || !feat.geometry) return null;
    var g = feat.geometry;
    var polys = g.type === "Polygon" ? [g.coordinates] : (g.coordinates || []);
    var best = null;
    polys.forEach(function (poly) {
      (poly || []).forEach(function (ring) {
        if (ring && ring.length > 3 && (!best || ring.length > best.length)) best = ring;
      });
    });
    if (!best) return null;
    var sx = 0, sy = 0;
    best.forEach(function (pt) { sx += pt[0]; sy += pt[1]; });
    var cx = sx / best.length, cy = sy / best.length;
    return {
      type: "scatter", coordinateSystem: "geo", silent: true, zlevel: 5,
      symbolSize: 0,
      data: [{ name: province, value: [cx, cy] }],
      label: {
        show: true, position: "bottom", distance: 6, formatter: "{b}",
        color: "#1d4fd7", fontSize: 12, fontWeight: 700,
        backgroundColor: "rgba(255,255,255,0.9)", padding: [2, 7], borderRadius: 4
      }
    };
  }

  function renderProvinceMap() {
    var card = $("provinceCard");
    if (!card) return;
    if (!province) { card.classList.add("hidden"); return; }
    card.classList.remove("hidden");

    var title = $("provinceTitle");
    if (title) title.textContent = "🗺 " + province + " · 省份示意";
    var legend = $("provinceLegend");
    if (legend) legend.textContent = "蓝色高亮为本省 · 圆点为候选城市（悬停看名字，点击加入选择）";

    if (provinceChart) {
      provinceChart.setOption(buildProvinceOption(), true);
      provinceChart.resize();
      fitProvinceZoom();
      return;
    }
    ensureChinaGeo().then(function (geo) {
      if (!geo || !province) return;
      var box = $("provinceMap");
      if (!box) return;
      provinceChart = echarts.init(box);
      provinceChart.setOption(buildProvinceOption(), true);
      provinceChart.off("click");
      provinceChart.on("click", onProvinceMapClick);
      fitProvinceZoom();
    });
  }

  /* 全国地图在大屏/小屏上的合适缩放差很多：按实际占位算一次，留 6% 边距后写回 zoom */
  function fitProvinceZoom() {
    if (!provinceChart) return;
    var z = provinceChart.getModel().getComponent("geo").option.zoom || 1;
    var fit = z;
    try {
      var cs = provinceChart.getModel().getComponent("geo").coordinateSystem;
      var bb = cs.getBoundingRect();
      var p1 = cs.dataToPoint([bb.x, bb.y]);
      var p2 = cs.dataToPoint([bb.x + bb.width, bb.y + bb.height]);
      var w = Math.abs(p2[0] - p1[0]), h = Math.abs(p2[1] - p1[1]);
      if (w > 0 && h > 0) {
        fit = Math.min(provinceChart.getWidth() * 0.94 / w, provinceChart.getHeight() * 0.94 / h) * z;
      }
    } catch (e) { fit = z; }
    fit = Math.max(1, Math.min(4, Math.round(fit * 100) / 100));
    if (Math.abs(fit - z) > 0.02) {
      provinceZoom = fit;
      provinceChart.setOption({ geo: { zoom: fit } });
    }
  }

  function onProvinceMapClick(p) {
    var cid = p && p.data && p.data.cid;
    if (!cid) return;
    var city = cities.find(function (x) { return x.id === cid; });
    if (!city) return;
    if (resultMap[cid]) {
      showDetail(cid);
      var d = $("detail");
      if (d && d.scrollIntoView) d.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (selectedIds.indexOf(cid) >= 0) { toast(city.name + " 已在选择中"); return; }
    if (addCity(city)) toast("已加入选择：" + city.name);
  }

  /* 城市挨得太近时标签会糊成一团：按重要度保留，太近的只留圆点（悬停/点击看名字） */
  function spreadPointLabels(list, keyFn) {
    var kept = [];
    list.slice().sort(function (a, b) { return keyFn(b) - keyFn(a); }).forEach(function (d) {
      var clash = kept.some(function (k) {
        return Math.abs(k.value[1] - d.value[1]) < 1.3 && Math.abs(k.value[0] - d.value[0]) < 5.5;
      });
      d.label = { show: !clash };
      if (!clash) kept.push(d);
    });
    return list;
  }

  function buildProvinceOption() {
    var data = provinceCities().map(function (c) {
      var r = resultMap[c.id];
      var scored = !!r;
      var sc = scored ? scoreOf(c.id, sortMode) : null;
      return {
        name: c.name, cid: c.id, scored: scored, score: sc,
        chosen: selectedIds.indexOf(c.id) >= 0,
        tourism: c.tourism != null ? c.tourism : 80,
        value: [c.lon, c.lat, scored ? sc : 0]
      };
    });
    // 省内城市多时（如浙江 11 城）标签会糊成一团：只画圆点，名字靠悬停提示 + 右侧城市列表
    var showCityLabels = data.length <= 6;
    if (showCityLabels) spreadPointLabels(data, function (d) { return d.tourism; });
    else data.forEach(function (d) { d.label = { show: false }; });
    return {
      tooltip: {
        formatter: function (p) {
          if (p.seriesType !== "scatter") return p.name;
          var d = p.data;
          var lines = ["<b>" + esc(p.name) + "</b>"];
          if (d.scored) {
            var r = resultMap[d.cid];
            lines.push((sortMode === "tourism" ? "旅游分：" : "综合分：") + d.score);
            lines.push("天气分 " + r.score.weather + " · 雨 " + r.score.rainy + " 天 · 单程 " +
              r.data.travel_h + "h");
          } else {
            lines.push("尚未分析");
          }
          if (d.chosen) lines.push("✓ 已加入选择");
          return lines.join("<br/>");
        }
      },
      geo: {
        map: "china", roam: true, zoom: provinceZoom, scaleLimit: { min: 1, max: 10 },
        label: { show: false },
        itemStyle: { areaColor: "#f6f8fc", borderColor: "#e3e9f2", borderWidth: 0.6 },
        emphasis: { itemStyle: { areaColor: "#e8effb" }, label: { show: true, color: "#1f2733" } },
        regions: [{
          name: province,
          itemStyle: { areaColor: "#a9c9ff", borderColor: "#1d4fd7", borderWidth: 2.2 },
          label: { show: false },
          emphasis: { itemStyle: { areaColor: "#8fb8ff" }, label: { show: true, color: "#1d4fd7", fontSize: 12, fontWeight: 700 } }
        }]
      },
      series: [{
        type: "scatter", coordinateSystem: "geo", data: data,
        symbolSize: function (v) { return v[2] ? 5 + v[2] / 120 * 4 : 5; },
        itemStyle: {
          color: function (p) {
            if (p.data.scored) return scoreColor(p.data.score);
            return p.data.chosen ? "#2f7cf6" : "#94a3b8";
          },
          borderColor: function (p) { return p.data.chosen ? "#f59e0b" : "#fff"; },
          borderWidth: function (p) { return p.data.chosen ? 2.2 : 1.2; }
        },
        label: {
          show: showCityLabels, position: "right", fontSize: 10.5, color: "#1f2733", formatter: "{b}",
          // 逐项覆盖：距离太近的城市不显示名字
        },
        labelLayout: { hideOverlap: true },
        zlevel: 2
      }].concat(provinceOutlineSeries() ? [provinceOutlineSeries()] : [])
        .concat(provinceNameSeries() ? [provinceNameSeries()] : [])
    };
  }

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
    var startEl = $("startDate");
    if (startEl) startEl.addEventListener("change", renderMonthlyPicks);
    document.addEventListener("click", function (e) {
      if (!e.target.closest(".city-picker")) drop.classList.add("hidden");
    });

    $("btnAll").onclick = function () {
      if (!cities.length) { toast("城市数据未加载完成，请稍候"); return; }
      rankShowAll = false;
      rankFilter = "";
      $("rankFilter").value = "";
      analyze(true);
    };

    // 省份选择
    var provSel = $("provinceSel");
    if (provSel) {
      provSel.addEventListener("change", function () { applyProvince(provSel.value); });
    }

    // 只看本省
    var provBtn = $("btnOnlyProv");
    if (provBtn) {
      provBtn.addEventListener("click", function () {
        if (!province) return;
        onlyProvince = !onlyProvince;
        provBtn.classList.toggle("on", onlyProvince);
        provBtn.textContent = onlyProvince ? "✓ 只看本省" : "只看本省";
        rankShowAll = false;
        renderRanking();
      });
    }

    window.addEventListener("resize", function () {
      if (provinceChart) provinceChart.resize();
    });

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

    maybeShowKeyTip();
  }

  /* 首次使用提示：没配 Key 且用户没点过「知道了」时显示一次 */
  function maybeShowKeyTip() {
    var box = $("keyTip");
    if (!box) return;
    var cfg = APP.loadConfig();
    var dismissed = false;
    try { dismissed = localStorage.getItem("tourWeatherKeyTipDismissed") === "1"; } catch (e) {}
    if (cfg.qweather_key || cfg.amap_key || dismissed) { box.classList.add("hidden"); return; }
    box.classList.remove("hidden");
    $("btnKeyTipSet").onclick = function () { openSettings(); };
    $("btnKeyTipClose").onclick = function () {
      box.classList.add("hidden");
      try { localStorage.setItem("tourWeatherKeyTipDismissed", "1"); } catch (e) {}
    };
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
    if (!all && !selectedIds.length && !province) {
      toast("请先选择至少一个城市，或选择一个省份（也可用「分析全部城市」）");
      return;
    }
    if (!start || !end) { toast("请选择出发和返回日期"); return; }
    if (start > end) { toast("返回日期不能早于出发日期"); return; }

    currentTrip = { start: start, end: end };
    maybeAutoRefreshConcerts();
    allMode = !!all;
    $("btnAnalyze").disabled = true;
    $("btnAll").disabled = true;
    var ids = all ? cities.map(function (c) { return c.id; }) : selectedIds.slice();
    if (!all && province) {
      // 省份模式：本省全部候选城市 + 手动选中的城市（去重）
      provinceCityIds().forEach(function (id) { if (ids.indexOf(id) < 0) ids.push(id); });
    }
    var label = all ? ("正在分析全部 " + cities.length + " 个城市，首次约需 1-2 分钟…")
      : (province ? ("正在分析 " + province + " " + ids.length + " 个候选城市…") : "分析中…");
    $("btnAnalyze").textContent = label;
    resultMap = {};
    activeCityId = null;

    var weatherP = APP.getWeather(config, ids, cities, start, end, origin, travelMode, function (done, total) {
      if (all || total > 6) {
        $("btnAnalyze").textContent = "分析中… " + done + "/" + total;
      }
    });
    Promise.all([weatherP, concertReady || Promise.resolve()])
      .then(function (res) {
        var data = res[0];
        $("btnAnalyze").disabled = false;
        $("btnAll").disabled = false;
        $("btnAnalyze").textContent = "🔍 开始分析";
        if (!data.cities || !data.cities.length) { toast("未获取到数据"); return; }

        var anyEst = data.cities.some(function (c) {
          return c.days.some(function (d) { return d.estimated; });
        });

        data.cities.forEach(function (c) {
          resultMap[c.id] = {
            data: c,
            swing: analyzeTempSwing(c.days),
            concerts: concertsForCity(c, start, end)
          };
        });
        // 先显示结果区再渲染：地图/详情图在隐藏容器里初始化会拿到 0 宽度，画不出来
        $("results").classList.remove("hidden");
        computeAllScores();
        if (mapChart) mapChart.resize();
        if (detailChart) detailChart.resize();
        var msg = all ? ("已分析全部 " + data.cities.length + " 个城市，按匹配度排行")
          : province ? ("已分析 " + province + " " + data.cities.length + " 个候选城市" +
              (anyEst ? "，部分日期为气候估算" : ""))
          : (anyEst ? "行程部分超出预报范围，相关日期以「气候估算」展示（橙色标注）" : "");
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
    if (province) { renderProvincePreview(); renderProvinceMap(); }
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

  /* ---------------- 行程气温变化 ---------------- */
  function dayMean(d) {
    if (d.tmax != null && d.tmin != null) return (d.tmax + d.tmin) / 2;
    if (d.tmax != null) return d.tmax;
    if (d.tmin != null) return d.tmin;
    return null;
  }

  function analyzeTempSwing(days) {
    var changes = [], diurnal = [], means = [];
    var prev = null;
    (days || []).forEach(function (d) {
      var mean = dayMean(d);
      if (mean != null) {
        means.push({ date: d.date, mean: mean, estimated: !!d.estimated });
        if (prev) {
          var delta = mean - prev.mean;
          if (Math.abs(delta) >= SWING_MIN) {
            changes.push({
              date: d.date,
              from: prev.date,
              delta: Math.round(delta * 10) / 10,
              type: delta < 0 ? "drop" : "rise",
              strong: Math.abs(delta) >= SWING_STRONG,
              estimated: !!(d.estimated || prev.estimated)
            });
          }
        }
      }
      if (d.tmax != null && d.tmin != null && d.tmax - d.tmin >= DIURNAL_MIN) {
        diurnal.push({
          date: d.date,
          range: Math.round((d.tmax - d.tmin) * 10) / 10,
          estimated: !!d.estimated
        });
      }
      prev = mean != null ? { date: d.date, mean: mean } : null;
    });

    var maxUp = 0, maxDown = 0;
    changes.forEach(function (c) {
      if (c.delta > 0) maxUp = Math.max(maxUp, c.delta);
      else maxDown = Math.min(maxDown, c.delta);
    });
    var tripRange = 0;
    if (means.length > 1) {
      var vals = means.map(function (x) { return x.mean; });
      tripRange = Math.max.apply(null, vals) - Math.min.apply(null, vals);
    }

    var hasUp = maxUp >= SWING_MIN;
    var hasDown = maxDown <= -SWING_MIN;
    var kind = null, value = 0;
    if (hasUp && hasDown) {
      kind = "swing"; value = Math.max(maxUp, -maxDown);
    } else if (hasDown) {
      kind = "cool"; value = -maxDown;
    } else if (hasUp) {
      kind = "warm"; value = maxUp;
    } else if (diurnal.length) {
      kind = "diurnal"; value = Math.max.apply(null, diurnal.map(function (x) { return x.range; }));
    } else if (tripRange >= TRIP_RANGE_MIN) {
      kind = "range"; value = tripRange;
    }

    var summary = {
      cool: "降温", warm: "升温", swing: "气温波动",
      diurnal: "昼夜温差", range: "行程温差"
    }[kind] || "";

    var estimated = changes.some(function (c) { return c.estimated; }) ||
      diurnal.some(function (d) { return d.estimated; });

    return {
      flagged: !!kind,
      kind: kind,
      summary: summary,
      value: Math.round(value * 10) / 10,
      changes: changes,
      diurnal: diurnal,
      tripRange: Math.round(tripRange * 10) / 10,
      estimated: estimated
    };
  }

  function swingMeta(sw) {
    if (!sw || !sw.flagged) return null;
    var map = {
      cool: { cls: "swing-cool", advice: "降温明显，建议带一件厚外套，早晚注意保暖。" },
      warm: { cls: "swing-warm", advice: "升温明显，注意防暑补水，户外活动尽量避开正午。" },
      swing: { cls: "swing-mix", advice: "气温起伏大，建议分层穿衣（短袖＋外套），方便随时增减。" },
      diurnal: { cls: "swing-diurnal", advice: "昼夜温差大，早晚加衣，白天注意防晒。" },
      range: { cls: "swing-range", advice: "行程内冷暖差异较大，建议同时准备薄外套和保暖衣物。" }
    };
    return map[sw.kind] || map.range;
  }

  function swingBadgeHtml(sw) {
    var meta = swingMeta(sw);
    if (!meta) return "";
    return "<span class='swing-badge " + meta.cls + "'>🌡 " +
      esc(sw.summary) + " " + sw.value + "°</span>";
  }

  function swingPanelHtml(sw) {
    var meta = swingMeta(sw);
    if (!meta) return "";
    var rows = [];
    sw.changes.forEach(function (c) {
      var level = c.strong ? "剧烈" : "明显";
      rows.push("• " + c.from.slice(5) + " → " + c.date.slice(5) + " 日均温" +
        (c.delta < 0 ? "下降 " : "上升 ") + Math.abs(c.delta) + "°C（" + level + (c.delta < 0 ? "降温" : "升温") + "）");
    });
    sw.diurnal.slice(0, 4).forEach(function (d) {
      rows.push("• " + d.date.slice(5) + " 昼夜温差 " + d.range + "°C");
    });
    if (sw.diurnal.length > 4) {
      rows.push("• 另有 " + (sw.diurnal.length - 4) + " 天昼夜温差超过 " + DIURNAL_MIN + "°C");
    }
    if (!rows.length) rows.push("• 全程日均温最高与最低相差 " + sw.tripRange + "°C");
    var note = sw.estimated ? "<div class='swing-note'>部分日期为气候估算值，临近出行请再确认。</div>" : "";
    return "<div class='swing-panel " + meta.cls + "'>" +
      "<div class='swing-title'>🌡 行程气温变化提醒</div>" +
      "<div class='swing-list'>" + rows.map(esc).join("") + "</div>" +
      "<div class='swing-advice'>" + esc(meta.advice) + "</div>" + note + "</div>";
  }

  function concertPanelHtml(list) {
    if (!list || !list.length) return "";
    var html = "<div class='concert-panel'>";
    list.forEach(function (e) {
      var span = e.start === e.end ? e.start : e.start + " 至 " + e.end;
      var safeUrl = /^https?:\/\//i.test(e.url || "") ? e.url : "";
      html += "<div class='concert-item'>" +
        "<div class='concert-name'>🎤 " + esc(e.artist || e.name) + "</div>" +
        "<div class='concert-meta'>" + esc(span) + " · " + esc(e.venue || "场馆待定") +
        (e.price ? " · ¥" + esc(e.price) + " 起" : "") + "</div>" +
        (safeUrl ? "<a class='concert-link' href='" + esc(safeUrl) + "' target='_blank' rel='noopener'>大麦详情</a>" : "") +
        "</div>";
    });
    html += "<div class='concert-tip'>大型演出期间，场馆周边酒店入住率和房价通常会明显上涨，建议尽早订房，并给往返场馆的交通多留时间。</div>";
    if (concertUpdated) {
      html += "<div class='concert-updated'>数据快照：" + esc(concertUpdated.slice(0, 10)) + "（演出信息可能变动，请以购票平台为准）</div>";
    }
    html += "</div>";
    return html;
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
      if (onlyProvince && province && resultMap[id].data.province !== province) return false;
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
    item.setAttribute("data-cid", id);
    var modeIco = travelMode === "air" ? "✈" : "🚄";
    var isVisited = !!visitedSet[id];
    var otherMetric = sortMode === "tourism" ? ("综合" + sc.overall) : ("★旅游" + sc.tourism);
    item.innerHTML =
      "<span class='rank-idx' style='background:" + color + "'>" + (i + 1) + "</span>" +
      "<div class='rank-body'>" +
        "<div class='rank-top'><span class='rank-title'><span class='rank-name'>" + esc(c.name) +
          "</span>" + (province && c.province === province ? "<span class='prov-tag'>本省</span>" : "") +
          swingBadgeHtml(r.swing) + concertBadgeHtml(r.concerts) + "</span>" +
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
    renderAlerts();
  }

  /* ---------------- 地图 ---------------- */
  function renderMap() {
    var el0 = $("map");
    if (mapChart) mapChart.resize();
    if (!mapChart) {
      mapChart = echarts.init(el0);
      ensureChinaGeo().then(function (geo) {
        if (!geo || !mapChart) return;
        mapChart.setOption(buildMapOption(), true);
      });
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
        cid: id, score: scoreOf(id, sortMode), visited: !!visitedSet[id],
        swing: r.swing, concerts: r.concerts || []
      };
    });
    spreadPointLabels(data, function (d) { return d.score; });
    return {
      tooltip: {
        formatter: function (p) {
          if (p.seriesType === "scatter") {
            var extra = "";
            if (p.data.swing && p.data.swing.flagged) {
              extra += "<br/>🌡 " + esc(p.data.swing.summary) + " " + p.data.swing.value + "°";
            }
            if (p.data.concerts && p.data.concerts.length) {
              extra += "<br/>🎤 " + esc(p.data.concerts.map(function (e) {
                return e.artist || e.name;
              }).join("、"));
            }
            return "<b>" + esc(p.name) + "</b><br/>" + (sortMode === "tourism" ? "旅游分：" : "综合分：") +
              p.value[2] + extra + (p.data.visited ? "<br/>✅ 去过" : "");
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
        regions: province ? [{
          name: province,
          itemStyle: { areaColor: "#8fb8ff", borderColor: "#1d4fd7", borderWidth: 2.4 },
          label: { show: false },
          emphasis: { itemStyle: { areaColor: "#6fa2ff" }, label: { show: true, color: "#1d4fd7", fontSize: 11, fontWeight: 700 } }
        }] : [],
        silent: false
      },
      series: [
        {
          type: "scatter", coordinateSystem: "geo", data: data,
          symbolSize: function (v) { return 6 + v[2] / 120 * 9; },
          itemStyle: { color: function (p) { return scoreColor(p.data.score); }, opacity: 0.82, borderColor: function (p) { return p.data.visited ? "#f59e0b" : "#fff"; }, borderWidth: function (p) { return p.data.visited ? 2 : 1; } },
          label: {
            show: true, position: "right", fontSize: 11, color: "#1f2733",
            formatter: function (p) {
              return p.name +
                (p.data.swing && p.data.swing.flagged ? " 🌡" : "") +
                (p.data.concerts && p.data.concerts.length ? " 🎤" : "");
            }
          },
          zlevel: 2
        }
      ].concat(provinceOutlineSeries() ? [provinceOutlineSeries()] : [])
    };
  }

  /* ---------------- 详情 ---------------- */
  function showDetail(id) {
    activeCityId = id;
    var r = resultMap[id];
    if (!r) return;
    var c = r.data, sc = r.score;
    var sw = r.swing || analyzeTempSwing(c.days);
    var ccs = r.concerts || [];
    var cityObj = cities.find(function (x) { return x.id === id; });
    document.querySelectorAll(".rank-item").forEach(function (e) {
      e.classList.toggle("active", e.getAttribute("data-cid") === c.id);
    });

    var head = $("detailTitle");
    head.innerHTML = "📋 城市详情：<span style='color:#2f7cf6'>" + esc(c.name) + "</span>";
    var box = $("detail");
    box.innerHTML = "";

    var dh = el("div", "detail-head");
    dh.innerHTML =
      "<h3>" + esc(c.name) + " <span class='muted' style='font-size:13px'>" + esc(c.province) + "</span></h3>" +
      "<span class='score-pill' style='background:" + scoreColor(sc.overall) + "'>匹配度 " + sc.overall + "</span>" +
      swingBadgeHtml(sw) + concertBadgeHtml(ccs) +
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

    var swingHtml = swingPanelHtml(sw);
    if (swingHtml) {
      var swingBox = el("div");
      swingBox.innerHTML = swingHtml;
      box.appendChild(swingBox);
    }

    if (ccs.length) {
      box.appendChild(el("div", "section-title", "🎤 演唱会 / 演出提醒"));
      var concertBox = el("div");
      concertBox.innerHTML = concertPanelHtml(ccs);
      box.appendChild(concertBox);
    }

    var chartDiv = el("div", "chart-box");
    box.appendChild(chartDiv);
    renderDetailChart(chartDiv, c, sw);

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
    tip.innerHTML = buildTips(c, sc, cityObj, sw, ccs);
    box.appendChild(tip);
  }

  function renderDetailChart(container, c, sw) {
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

    var swingPoints = [];
    if (sw && sw.changes && sw.changes.length) {
      var dayMap = {};
      days.forEach(function (d) { dayMap[d.date] = d; });
      sw.changes.forEach(function (ev) {
        var d = dayMap[ev.date];
        if (!d || d.tmax == null) return;
        swingPoints.push({
          coord: [ev.date.slice(5), d.tmax],
          value: (ev.delta > 0 ? "+" : "") + ev.delta,
          itemStyle: { color: ev.delta < 0 ? "#2563eb" : "#dc2626" },
          label: {
            formatter: (ev.delta < 0 ? "↓" : "↑") + Math.abs(ev.delta) + "°",
            color: ev.delta < 0 ? "#2563eb" : "#dc2626"
          }
        });
      });
    }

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
          markPoint: swingPoints.length ? {
            symbol: "circle", symbolSize: 8, silent: true,
            label: { show: true, position: "top", fontSize: 10, fontWeight: 700 },
            data: swingPoints
          } : undefined,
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

  function buildTips(c, sc, cityObj, sw, ccs) {
    var tips = [];
    var inp = inputs();
    if (sc.estCount > 0) tips.push("本行程有 " + sc.estCount + " 天超出预报范围，已用该城市气候平均值估算，建议临近出行时再确认。");
    if (sc.hotOver > 0) tips.push("最高温超出期望最多约 " + sc.hotOver + "°C，体感可能偏热，注意防暑。");
    if (sc.coldOver > 0) tips.push("最低温低于期望最多约 " + sc.coldOver + "°C，早晚较凉，记得带件外套。");
    if (sc.rainy > inp.rainDays) tips.push("行程中有 " + sc.rainy + " 天可能下雨，超出你期望的 " + inp.rainDays + " 天，请随身带伞。");
    if (sw && sw.flagged) {
      var swTip = {
        cool: "行程内出现明显降温，建议带厚外套，早晚注意保暖。",
        warm: "行程内出现明显升温，注意防暑补水，户外活动避开正午。",
        swing: "行程内气温起伏较大，建议分层穿衣，方便随时增减。",
        diurnal: "昼夜温差较大，早晚加衣，白天注意防晒。",
        range: "行程内冷暖差异较大，建议同时准备薄外套和保暖衣物。"
      }[sw.kind];
      if (swTip) tips.push(swTip);
    }
    if (ccs && ccs.length) {
      var names = ccs.map(function (e) { return e.artist || e.name; }).join("、");
      tips.push("行程期间当地有 " + names + " 的演出，场馆周边酒店房价和入住率可能上涨，建议尽早订房。");
    }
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

  function renderAlerts() {
    var bar = $("alertBar");
    if (!bar) return;
    var items = [];
    filteredIds().forEach(function (id) {
      var r = resultMap[id];
      if (!r) return;
      var name = r.data.name;
      if (r.swing && r.swing.flagged) {
        items.push({
          id: id, sort: 50 + (r.swing.value || 0), cls: "alert-swing",
          html: "🌡 " + esc(name) + " " + esc(r.swing.summary) + " " + r.swing.value + "°"
        });
      }
      if (r.concerts && r.concerts.length) {
        var names = r.concerts.map(function (e) { return e.artist || e.name; });
        items.push({
          id: id, sort: 100 + names.length, cls: "alert-concert",
          html: "🎤 " + esc(name) + " " + esc(names[0]) +
            (names.length > 1 ? " 等 " + names.length + " 场" : "")
        });
      }
    });
    var legend = $("mapLegend");
    if (legend) {
      var legendParts = [];
      if (items.some(function (x) { return x.cls === "alert-swing"; })) legendParts.push("🌡 气温变化");
      if (items.some(function (x) { return x.cls === "alert-concert"; })) legendParts.push("🎤 演唱会");
      legend.textContent = legendParts.join(" · ");
    }
    bar.innerHTML = "";
    if (!items.length) { bar.classList.add("hidden"); return; }
    items.sort(function (a, b) { return b.sort - a.sort; });
    var shown = items.slice(0, 10);
    bar.classList.remove("hidden");
    bar.appendChild(el("div", "alert-title", "⚠ 行程提醒 <span class='alert-sub'>共 " + items.length + " 条</span>"));
    var chips = el("div", "alert-chips");
    shown.forEach(function (it) {
      var chip = el("span", "alert-chip " + it.cls, it.html);
      chip.title = "点击查看该城市详情";
      chip.onclick = function () {
        showDetail(it.id);
        var d = $("detail");
        if (d && d.scrollIntoView) d.scrollIntoView({ behavior: "smooth", block: "start" });
      };
      chips.appendChild(chip);
    });
    if (items.length > shown.length) {
      chips.appendChild(el("span", "alert-more", "还有 " + (items.length - shown.length) + " 条，详见下方排行标注"));
    }
    bar.appendChild(chips);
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
    maybeShowKeyTip();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
