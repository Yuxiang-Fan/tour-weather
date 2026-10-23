/* lib.js — 手机独立版数据层（纯前端，无后端）
   移植自电脑版 app.py 的全部逻辑：和风直连 / Open-Meteo / 高德 / 地理编码 / 气候估算合并 / 距离与出行契合度。
   所有 API 均支持浏览器直连（CORS 已验证）。 */
(function () {
  "use strict";

  var CFG_KEY = "tourWeatherConfigV1";

  /* 默认配置（可在设置页修改，保存到本机 localStorage）。
     注意：手机版会把以下 Key 编译进网页里，发布到公开网址后理论上可被他人看到。
     如介意，可在设置页清空后重新输入，或到各平台控制台重新生成 Key。 */
  var DEFAULTS = {
    qweather_host: "",
    qweather_key: "",
    amap_key: "",
    travel_mode: "rail",
    origin: { name: "浙江德清", lat: 30.52, lon: 119.98 },
    visited: []
  };

  var WMO_CATEGORY = {
    0: "晴", 1: "晴", 2: "多云", 3: "阴",
    45: "雾", 48: "雾",
    51: "小雨", 53: "小雨", 55: "小雨", 56: "小雨", 57: "小雨",
    61: "小雨", 63: "中雨", 65: "大雨", 66: "小雨", 67: "中雨",
    71: "雪", 73: "雪", 75: "雪", 77: "雪",
    80: "阵雨", 81: "中雨", 82: "大雨",
    85: "雪", 86: "雪",
    95: "雷阵雨", 96: "雷阵雨", 99: "雷阵雨"
  };

  /* 单次 fetch 带超时（防止代理/网络挂起导致分析卡死） */
  function fetchOnce(url, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var timer = null;
      var ctrl = null;
      try { ctrl = new AbortController(); } catch (e) { ctrl = null; }
      timer = setTimeout(function () {
        if (ctrl) { try { ctrl.abort(); } catch (e) {} }
        reject(new Error("请求超时"));
      }, timeoutMs || 10000);
      var opts = ctrl ? { signal: ctrl.signal } : undefined;
      fetch(url, opts).then(function (r) {
        clearTimeout(timer);
        resolve(r);
      }).catch(function (e) {
        clearTimeout(timer);
        reject(e);
      });
    });
  }

  function fetchJSON(url, retries) {
    retries = retries || 2;
    var attempt = 0;
    return new Promise(function (resolve, reject) {
      var run = function () {
        fetchOnce(url, 10000).then(function (r) { return r.json(); })
          .then(resolve)
          .catch(function (e) {
            attempt++;
            if (attempt < retries) { setTimeout(run, 500 * attempt); } else { reject(e); }
          });
      };
      run();
    });
  }

  /* ---------------- 缓存 ----------------
     - 城市地理编码：localStorage 永久缓存（省重复请求）
     - 天气预报(和风7天/Open-Meteo16天)：本会话内存缓存，30 分钟有效 */
  var GEO_LS_KEY = "tourWeatherGeoCacheV1";
  var geoMem = null;
  function geoCacheGet(name) {
    if (!geoMem) {
      try { geoMem = JSON.parse(localStorage.getItem(GEO_LS_KEY) || "{}"); } catch (e) { geoMem = {}; }
    }
    return geoMem[name] || null;
  }
  function geoCacheSet(name, val) {
    if (!geoMem) geoCacheGet("");
    geoMem[name] = val;
    try { localStorage.setItem(GEO_LS_KEY, JSON.stringify(geoMem)); } catch (e) {}
  }

  var memCache = {};
  function cached(key, ttlMs, fetcher) {
    var hit = memCache[key];
    var now = Date.now();
    if (hit && now - hit.t < ttlMs) return Promise.resolve(hit.v);
    return fetcher().then(function (v) {
      if (v != null) memCache[key] = { t: now, v: v };
      return v;
    });
  }

  /* ---------------- 配置（localStorage） ---------------- */
  function loadConfig() {
    var cfg = {};
    try {
      var saved = JSON.parse(localStorage.getItem(CFG_KEY) || "{}");
      cfg = saved;
    } catch (e) { cfg = {}; }
    // 合并默认
    Object.keys(DEFAULTS).forEach(function (k) {
      if (cfg[k] === undefined) cfg[k] = DEFAULTS[k];
    });
    if (!cfg.origin || !cfg.origin.lat) cfg.origin = DEFAULTS.origin;
    if (cfg.travel_mode !== "air") cfg.travel_mode = "rail";
    if (!Array.isArray(cfg.visited)) cfg.visited = [];
    return cfg;
  }

  function saveConfig(cfg) {
    try { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); } catch (e) {}
  }

  function configView(cfg) {
    var mask = function (k) {
      return k ? (k.length > 8 ? k.slice(0, 3) + "****" + k.slice(-3) : "****") : "";
    };
    return {
      qweather_set: !!(cfg.qweather_key && cfg.qweather_host),
      qweather_host: cfg.qweather_host || "",
      amap_set: !!cfg.amap_key,
      qweather_key: mask(cfg.qweather_key),
      amap_key: mask(cfg.amap_key),
      travel_mode: cfg.travel_mode,
      origin: { name: cfg.origin.name, lat: cfg.origin.lat, lon: cfg.origin.lon }
    };
  }

  /* ---------------- 和风直连 ---------------- */
  function qwBase(cfg) {
    var h = (cfg.qweather_host || "").trim().toLowerCase();
    if (!h) return null;
    if (!/^https?:/.test(h)) h = "https://" + h;
    return h.replace(/\/+$/, "");
  }

  /* 用经纬度作为和风位置（lon,lat 两位小数），省去地理编码请求 */
  function qwLoc(city) {
    return (+city.lon).toFixed(2) + "," + (+city.lat).toFixed(2);
  }

  function qw7d(cfg, loc) {
    var base = qwBase(cfg);
    if (!base) return Promise.resolve(null);
    return cached("qw7d:" + loc, 30 * 60 * 1000, function () {
      var url = base + "/v7/weather/7d?location=" + encodeURIComponent(loc) +
                "&key=" + encodeURIComponent(cfg.qweather_key);
      return fetchJSON(url).then(function (resp) {
        return resp.code === "200" && resp.daily ? resp.daily : null;
      }).catch(function () { return null; });
    });
  }

  function qwIndices(cfg, loc) {
    var base = qwBase(cfg);
    if (!base) return Promise.resolve(null);
    var url = base + "/v7/indices/1d?location=" + encodeURIComponent(loc) +
              "&type=0&key=" + encodeURIComponent(cfg.qweather_key);
    return fetchJSON(url).then(function (resp) {
      return resp.code === "200" && resp.daily ? resp.daily : null;
    }).catch(function () { return null; });
  }

  /* ---------------- Open-Meteo ---------------- */
  function om16d(lat, lon) {
    return cached("om16:" + (+lat).toFixed(3) + "," + (+lon).toFixed(3), 30 * 60 * 1000, function () {
      var url = "https://api.open-meteo.com/v1/forecast?latitude=" + lat + "&longitude=" + lon +
                "&daily=weathercode,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max" +
                "&timezone=Asia%2FShanghai&forecast_days=16";
      return fetchJSON(url).then(function (resp) {
        var daily = resp.daily;
        if (!daily) return [];
        var out = [];
        for (var i = 0; i < daily.time.length; i++) {
          out.push({
            date: daily.time[i], code: daily.weathercode[i],
            tmax: daily.temperature_2m_max[i], tmin: daily.temperature_2m_min[i],
            precip: daily.precipitation_sum[i] || 0,
            pop: daily.precipitation_probability_max[i]
          });
        }
        return out;
      }).catch(function () { return []; });
    });
  }

  function geocode(name) {
    var url = "https://geocoding-api.open-meteo.com/v1/search?name=" + encodeURIComponent(name) +
              "&count=1&language=zh&format=json";
    return fetchJSON(url).then(function (resp) {
      if (resp.results && resp.results.length) {
        return { name: name, lat: resp.results[0].latitude, lon: resp.results[0].longitude };
      }
      return null;
    }).catch(function () { return null; });
  }

  /* ---------------- 高德 POI ---------------- */
  function amapPoi(cfg, cityName, keywords) {
    if (!cfg.amap_key) return Promise.resolve(null);
    var url = "https://restapi.amap.com/v3/place/text?key=" + encodeURIComponent(cfg.amap_key) +
              "&city=" + encodeURIComponent(cityName) + "&citylimit=true&types=110000&offset=15&page=1" +
              "&keywords=" + encodeURIComponent(keywords || "景点");
    return fetchJSON(url).then(function (resp) {
      if (resp.status !== "1" || !resp.pois) return null;
      return resp.pois.slice(0, 12).map(function (p) {
        var loc = (p.location || "").split(",");
        var ext = p.biz_ext || {};
        return {
          name: p.name,
          type: (p.type || "").split(";").pop(),
          address: p.address || p.adname || "",
          tel: p.tel || "",
          rating: ext.rating || "",
          lng: loc.length > 1 ? +loc[0] : null,
          lat: loc.length > 1 ? +loc[1] : null
        };
      });
    }).catch(function () { return null; });
  }

  /* ---------------- 天气文案归一 ---------------- */
  function normalizeCondition(text) {
    var t = text || "";
    if (t.indexOf("雷") >= 0) return "雷阵雨";
    if (t.indexOf("雪") >= 0) return "雪";
    if (t.indexOf("雹") >= 0 || t.indexOf("冰") >= 0) return "冰雹";
    if (t.indexOf("雨") >= 0 || t.indexOf("阵水") >= 0) {
      if (t.indexOf("暴") >= 0 || t.indexOf("大") >= 0) return "大雨";
      if (t.indexOf("中") >= 0) return "中雨";
      if (t.indexOf("阵") >= 0) return "阵雨";
      return "小雨";
    }
    if (t.indexOf("雾") >= 0) return "雾";
    if (t.indexOf("阴") >= 0) return "阴";
    if (t.indexOf("多云") >= 0) return "多云";
    if (t.indexOf("晴") >= 0) return "晴";
    return "多云";
  }

  /* ---------------- 距离与出行契合度（移植自 app.py） ---------------- */
  function haversineKm(lat1, lon1, lat2, lon2) {
    var R = 6371, rad = Math.PI / 180;
    var p1 = lat1 * rad, p2 = lat2 * rad;
    var dp = (lat2 - lat1) * rad, dl = (lon2 - lon1) * rad;
    var a = Math.sin(dp / 2) * Math.sin(dp / 2) +
            Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  /* 高铁单程耗时估算（校准版）：
     - 直线距离折算为铁路里程（约 ×1.2）
     - 按距离分档的平均旅行速度（含沿途停站）
     - 计入进出站、换乘、候车时间（按上午10-11点代表性班次的典型用时口径） */
  function railHours(distKm) {
    var railKm = distKm * 1.2;
    var speed;
    if (distKm < 200) speed = 160;
    else if (distKm < 800) speed = 200;
    else if (distKm < 1600) speed = 250;
    else speed = 220;
    var overhead = 0.7 + Math.min(1.0, distKm / 1000);
    return railKm / speed + overhead;
  }

  function travelInfo(distKm, mode) {
    if (mode === "air") {
      if (distKm >= 350) {
        return { oneWayH: distKm / 750 + 2.2, feasible: true };
      }
      return { oneWayH: railHours(distKm), feasible: false };
    }
    if (distKm <= 2200) {
      return { oneWayH: railHours(distKm), feasible: true };
    }
    return { oneWayH: distKm / 180 + 2.0, feasible: false };
  }

  function travelFit(distKm, mode, tripDays) {
    var info = travelInfo(distKm, mode);
    var roundTripH = 2 * info.oneWayH;
    var ratio = roundTripH / (tripDays * 24);
    var score;
    if (ratio > 0.45) {
      score = Math.max(0, 100 - (ratio - 0.45) / 0.30 * 100);
    } else if (ratio < 0.05 && tripDays >= 5) {
      score = 60 + (ratio / 0.05) * 40;
    } else {
      score = 100;
    }
    if (tripDays <= 4 && distKm > 1500) score = Math.min(score, 75);
    if (!info.feasible) score = Math.min(score, 60);
    return { fit: Math.round(score), oneWayH: Math.round(info.oneWayH * 10) / 10, roundTripH: Math.round(roundTripH * 10) / 10 };
  }

  /* ---------------- 逐日合并（移植自 app.py build_city_series） ---------------- */
  function fmtDate(d) {
    var m = ("0" + (d.getMonth() + 1)).slice(-2);
    var day = ("0" + d.getDate()).slice(-2);
    return d.getFullYear() + "-" + m + "-" + day;
  }

  function parseDate(s) {
    var p = s.split("-");
    return new Date(+p[0], +p[1] - 1, +p[2]);
  }

  function daysInMonth(y, m) { return new Date(y, m, 0).getDate(); }

  function climateDay(cityId, d, months) {
    var cm = months[String(d.getMonth() + 1)];
    if (!cm) return null;
    var dim = daysInMonth(d.getFullYear(), d.getMonth() + 1);
    var rainProb = Math.round(cm.rain_days_ge1 / (dim * 10) * 100);
    var cat = rainProb >= 55 ? "有雨" : (rainProb >= 30 ? "多云" : "晴");
    return {
      date: fmtDate(d), source: "climate", source_label: "气候估算",
      condition: cat, tmax: cm.tmax, tmin: cm.tmin,
      precip: cm.precip_avg, pop: rainProb, estimated: true
    };
  }

  function buildCitySeries(cfg, city, startDate, endDate, climateData) {
    var loc = qwLoc(city);
    var qwP = (cfg.qweather_key && cfg.qweather_host) ? qw7d(cfg, loc) : Promise.resolve(null);
    var omP = om16d(city.lat, city.lon);
    return Promise.all([qwP, omP]).then(function (res) {
      var qw7 = res[0], om = res[1];
      {
        var qw7Map = {};
        (qw7 || []).forEach(function (d) { qw7Map[d.fxDate] = d; });
        var omMap = {};
        (om || []).forEach(function (d) { omMap[d.date] = d; });
        var months = null;
        if (climateData && climateData.cities && climateData.cities[city.id]) {
          months = climateData.cities[city.id].months;
        }
        var days = [];
        var d = new Date(startDate.getTime());
        while (d <= endDate) {
          var iso = fmtDate(d);
          if (qw7Map[iso]) {
            var qd = qw7Map[iso];
            days.push({
              date: iso, source: "qweather", source_label: "和风预报",
              condition: normalizeCondition(qd.textDay), condition_text: qd.textDay,
              tmax: +qd.tempMax, tmin: +qd.tempMin,
              precip: +qd.precip, pop: +qd.pop, estimated: false
            });
          } else if (omMap[iso]) {
            var od = omMap[iso];
            var cat = WMO_CATEGORY[od.code] || "阴";
            days.push({
              date: iso, source: "openmeteo", source_label: "综合预报",
              condition: cat, condition_text: cat,
              tmax: od.tmax, tmin: od.tmin, precip: od.precip,
              pop: od.pop != null ? od.pop : (od.precip > 0.2 ? 100 : 0),
              estimated: false
            });
          } else if (months) {
            var cd = climateDay(city.id, d, months);
            if (cd) { days.push(cd); } else { days.push(emptyDay(iso)); }
          } else {
            days.push(emptyDay(iso));
          }
          d.setDate(d.getDate() + 1);
        }
        return days;
      }
    });
  }

  function emptyDay(iso) {
    return { date: iso, source: "none", source_label: "暂无数据", condition: "无数据",
             tmax: null, tmin: null, precip: null, pop: null, estimated: true };
  }

  /* 并发池：限制同时进行的请求数，避免 337 城全量分析时触发 API 限流 */
  function mapPool(items, limit, fn, onProgress) {
    return new Promise(function (resolve) {
      var results = new Array(items.length);
      var nextIdx = 0, active = 0, done = 0;
      if (!items.length) return resolve(results);
      function next() {
        while (active < limit && nextIdx < items.length) {
          (function (idx) {
            active++;
            Promise.resolve(fn(items[idx])).then(function (r) { results[idx] = r; })
              .catch(function () { results[idx] = null; })
              .then(function () {
                active--; done++;
                if (onProgress) { try { onProgress(done, items.length); } catch (e) {} }
                if (done === items.length) resolve(results);
                else next();
              });
          })(nextIdx++);
        }
      }
      next();
    });
  }

  /* ---------------- 对外主接口：一次拉取多个城市 ---------------- */
  function getWeather(cfg, cityIds, cities, startStr, endStr, origin, mode, onProgress) {
    var startDate = parseDate(startStr), endDate = parseDate(endStr);
    var tripDays = Math.round((endDate - startDate) / 86400000) + 1;
    var cityById = {};
    cities.forEach(function (c) { cityById[c.id] = c; });
    var climateP = fetchJSON("data/climate.json").catch(function () { return null; });
    return climateP.then(function (climateData) {
      return mapPool(cityIds, 8, function (cid) {
        var city = cityById[cid];
        if (!city) return null;
        return buildCitySeries(cfg, city, startDate, endDate, climateData).then(function (days) {
          var dist = haversineKm(origin.lat, origin.lon, city.lat, city.lon);
          var tf = travelFit(dist, mode, tripDays);
          var srcs = [];
          days.forEach(function (d) { if (srcs.indexOf(d.source) < 0) srcs.push(d.source); });
          return {
            id: cid, name: city.name, province: city.province, days: days, sources: srcs,
            tourism: city.tourism != null ? city.tourism : 80,
            dist_km: Math.round(dist),
            travel_h: tf.oneWayH, travel_fit: tf.fit
          };
        });
      }, onProgress).then(function (results) {
        return {
          cities: results.filter(function (r) { return !!r; }),
          trip_days: tripDays
        };
      });
    });
  }

  /* ---------------- 设置页测试 ---------------- */
  function testQweather(cfg) {
    var base = qwBase(cfg);
    if (!base) return Promise.resolve({ ok: false, message: "未设置 API Host（控制台→设置 查看）" });
    if (!cfg.qweather_key) return Promise.resolve({ ok: false, message: "未填写和风 Key" });
    var url = base + "/geo/v2/city/lookup?location=" + encodeURIComponent("北京") +
              "&number=1&key=" + encodeURIComponent(cfg.qweather_key);
    return fetchJSON(url).then(function (resp) {
      if (resp.code === "200" && resp.location && resp.location.length) {
        return { ok: true, message: "连接成功（Host=" + base + "），北京 LocationID=" + resp.location[0].id };
      }
      return { ok: false, message: "Key 无效或权限不足（code=" + resp.code + "）" };
    }).catch(function (e) { return { ok: false, message: "请求失败：" + e }; });
  }

  function testAmap(cfg) {
    if (!cfg.amap_key) return Promise.resolve({ ok: false, message: "未填写高德 Key" });
    var url = "https://restapi.amap.com/v3/place/text?key=" + encodeURIComponent(cfg.amap_key) +
              "&keywords=" + encodeURIComponent("故宫") + "&city=" + encodeURIComponent("北京") +
              "&citylimit=true&offset=1";
    return fetchJSON(url).then(function (resp) {
      if (resp.status === "1") return { ok: true, message: "连接成功，示例检索「故宫」返回 " + resp.count + " 条" };
      return { ok: false, message: "Key 无效或权限不足：" + (resp.info || "") };
    }).catch(function (e) { return { ok: false, message: "请求失败：" + e }; });
  }

  /* 导出 */
  var APP = {
    DEFAULTS: DEFAULTS,
    loadConfig: loadConfig,
    saveConfig: saveConfig,
    configView: configView,
    getWeather: getWeather,
    getIndices: function (cfg, city) {
      if (!cfg.qweather_key || !cfg.qweather_host) return Promise.resolve(null);
      return qwIndices(cfg, qwLoc(city)).then(function (daily) {
        if (!daily) return null;
        return daily.slice(0, 6).map(function (i) {
          return { name: i.name, category: i.category, text: (i.text || "").split("。")[0] };
        });
      });
    },
    getPoi: function (cfg, city) {
      return amapPoi(cfg, city.name, (city.poi_keywords || ["景点"]).join(",")).then(function (pois) {
        if (pois && pois.length) return { source: "amap", ok: true, pois: pois };
        return { source: "curated", ok: false, pois: (city.highlights || []).map(function (h) {
          return { name: h, type: "精选推荐", address: "", tel: "", rating: "", lng: null, lat: null };
        }) };
      });
    },
    geocode: geocode,
    testQweather: testQweather,
    testAmap: testAmap,
    haversineKm: haversineKm
  };

  window.APP = APP;
})();