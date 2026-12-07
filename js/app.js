(function () {
  "use strict";

  var SCROLL = window.QL_SCROLL;
  var CONTENT = window.QL_CONTENT;
  if (!SCROLL || !CONTENT) return;

  var IMG_W = SCROLL.width;
  var IMG_H = SCROLL.height;
  var TILES = SCROLL.tiles;

  var prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var HINT_DEFAULT = "按住左右两侧按钮持续展卷；点击朱点查看细节";
  var HINT_PICK = "点击画面取色；再次点击「取色」退出";
  var PAN_DURATION = 560;

  function $(id) {
    return document.getElementById(id);
  }

  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  var nav = $("nav");
  function onNavScroll() {
    nav.classList.toggle("is-scrolled", window.scrollY > 40);
  }
  window.addEventListener("scroll", onNavScroll, { passive: true });
  onNavScroll();

  var stage = $("scrollStage");
  var track = $("scrollTrack");
  var loupe = $("loupe");
  var pickCard = $("pickCard");
  var hotspotCard = $("hotspotCard");
  var loading = $("scrollLoading");
  var readoutPos = $("readoutPos");
  var readoutName = $("readoutName");
  var minimap = $("minimap");
  var minimapView = $("minimapView");
  var minimapTicks = $("minimapTicks");
  var btnPrev = $("btnPrev");
  var btnNext = $("btnNext");
  var btnLoupe = $("btnLoupe");
  var btnPick = $("btnPick");
  var btnAuto = $("btnAuto");
  var edgeLeft = $("edgeLeft");
  var edgeRight = $("edgeRight");
  var hint = $("scrollHint");

  var detailByKey = {};
  SCROLL.details.forEach(function (d) {
    detailByKey[d.key] = d;
  });

  var hotspots = CONTENT.hotspots.slice().sort(function (a, b) {
    return b.x - a.x;
  });

  var state = {
    scale: 1,
    trackW: 0,
    stageW: 0,
    stageH: 0,
    p: 0,
    targetP: 0,
    animating: false,
    animRaf: 0,
    loupeOn: false,
    pickOn: false,
    autoOn: false,
    autoRaf: 0,
    activeHotspot: null
  };

  var tileEls = [];
  var tileLoaded = [];

  function buildTrack() {
    track.innerHTML = "";
    tileEls = [];
    tileLoaded = [];
    TILES.forEach(function (t, i) {
      var img = el("img", "tile");
      img.alt = "";
      img.decoding = "async";
      img.dataset.src = t.src;
      img.dataset.index = String(i);
      img.addEventListener("load", function () {
        img.classList.add("is-loaded");
      });
      track.appendChild(img);
      tileEls.push(img);
      tileLoaded.push(false);
    });
    hotspots.forEach(function (h) {
      var btn = el("button", "hotspot");
      btn.type = "button";
      btn.setAttribute("aria-label", "查看：" + h.title);
      btn.dataset.id = h.id;
      btn.appendChild(el("span", "hotspot-dot"));
      btn.appendChild(el("span", "hotspot-label", h.title));
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        openHotspot(h, true);
      });
      track.appendChild(btn);
      h.el = btn;
    });
    minimapTicks.innerHTML = "";
    hotspots.forEach(function (h) {
      var tick = el("span", "minimap-tick");
      tick.style.left = (h.x / IMG_W) * 100 + "%";
      minimapTicks.appendChild(tick);
    });
  }

  function loadTile(i) {
    if (i < 0 || i >= tileEls.length || tileLoaded[i]) return;
    tileLoaded[i] = true;
    tileEls[i].src = tileEls[i].dataset.src;
  }

  function loadTilesAround(centerIndex, radius) {
    for (var i = centerIndex - radius; i <= centerIndex + radius; i++) loadTile(i);
  }

  function loadRemainingTiles() {
    var pending = [];
    for (var i = 0; i < tileEls.length; i++) {
      if (!tileLoaded[i]) pending.push(i);
    }
    if (!pending.length) return;
    var next = pending.shift();
    loadTile(next);
    window.setTimeout(loadRemainingTiles, 180);
  }

  function tileIndexAt(ox) {
    for (var i = 0; i < TILES.length; i++) {
      if (ox >= TILES[i].x && ox < TILES[i].x + TILES[i].w) return i;
    }
    return TILES.length - 1;
  }

  function measure() {
    state.stageW = stage.clientWidth;
    state.stageH = stage.clientHeight;
    state.scale = state.stageH / IMG_H;
    state.trackW = IMG_W * state.scale;
    track.style.width = state.trackW + "px";
    track.style.height = state.stageH + "px";

    TILES.forEach(function (t, i) {
      var img = tileEls[i];
      img.style.left = t.x * state.scale + "px";
      img.style.width = t.w * state.scale + "px";
      img.style.height = state.stageH + "px";
    });
    hotspots.forEach(function (h) {
      h.el.style.left = h.x * state.scale + "px";
      h.el.style.top = h.y * state.scale + "px";
    });

    setP(state.p);
  }

  function txFromP(p) {
    return -(state.trackW - state.stageW) * (1 - p);
  }

  function panSpan() {
    return Math.max(1, state.trackW - state.stageW);
  }

  function setP(p) {
    state.p = clamp(p, 0, 1);
    track.style.transform = "translate3d(" + txFromP(state.p) + "px,0,0)";
    updateHud();
    syncCard();
    edgeLeft.disabled = state.p >= 0.999;
    edgeRight.disabled = state.p <= 0.001;
  }

  function oxFromP(p) {
    return (state.stageW / 2 - txFromP(p)) / state.scale;
  }

  function currentTargetP() {
    return state.animating ? state.targetP : state.p;
  }

  function cancelAnim() {
    window.cancelAnimationFrame(state.animRaf);
    state.animating = false;
  }

  function animateTo(p, done) {
    var target = clamp(p, 0, 1);
    state.targetP = target;
    if (prefersReduced || Math.abs(target - state.p) < 0.0005) {
      cancelAnim();
      setP(target);
      if (done) done();
      return;
    }
    window.cancelAnimationFrame(state.animRaf);
    state.animating = true;
    var startP = state.p;
    var startT = performance.now();
    function step(now) {
      var t = clamp((now - startT) / PAN_DURATION, 0, 1);
      var eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      setP(startP + (target - startP) * eased);
      if (t < 1) {
        state.animRaf = window.requestAnimationFrame(step);
      } else {
        state.animating = false;
        if (done) done();
      }
    }
    state.animRaf = window.requestAnimationFrame(step);
  }

  function partAt(ox) {
    for (var i = 0; i < CONTENT.parts.length; i++) {
      var part = CONTENT.parts[i];
      if (ox >= part.from && ox <= part.to) return part;
    }
    return CONTENT.parts[0];
  }

  function metersAt(ox) {
    if (ox > CONTENT.paintEnd || ox < CONTENT.paintStart) return null;
    return ((CONTENT.paintEnd - ox) / (CONTENT.paintEnd - CONTENT.paintStart)) * (CONTENT.paintLengthCm / 100);
  }

  function nearestHotspot(ox) {
    var best = null;
    var bestD = Infinity;
    hotspots.forEach(function (h) {
      var d = Math.abs(h.x - ox);
      if (d < bestD) {
        bestD = d;
        best = h;
      }
    });
    return best;
  }

  function updateHud() {
    var ox = oxFromP(state.p);
    var part = partAt(ox);
    var m = metersAt(ox);
    var posText = part.name;
    if (m != null) posText += " · 已展 " + m.toFixed(1) + " 米 / 11.9 米";
    readoutPos.textContent = posText;

    var near = nearestHotspot(ox);
    if (near) readoutName.textContent = near.title;

    var viewW = state.stageW / state.trackW;
    var left = 1 - state.p - viewW;
    minimapView.style.width = viewW * 100 + "%";
    minimapView.style.left = clamp(left, 0, 1 - viewW) * 100 + "%";

    loadTilesAround(tileIndexAt(ox), 2);
  }

  function pForTrackX(ox, screenOffset) {
    return clamp(1 - (ox * state.scale - screenOffset) / panSpan(), 0, 1);
  }

  function syncCard() {
    if (!state.activeHotspot || !hotspotCard.classList.contains("is-open")) return;
    var h = state.activeHotspot;
    var sx = h.x * state.scale + txFromP(state.p);
    if (sx < -30 || sx > state.stageW + 30) {
      closeHotspot();
      return;
    }
    positionCard();
  }

  function openHotspot(h, recenter) {
    state.activeHotspot = h;
    hotspots.forEach(function (o) {
      o.el.classList.toggle("is-active", o === h);
    });

    var d = detailByKey[h.detail];
    hotspotCard.innerHTML = "";
    var close = el("button", "card-close", "×");
    close.type = "button";
    close.setAttribute("aria-label", "关闭");
    close.addEventListener("click", closeHotspot);
    hotspotCard.appendChild(close);

    if (d) {
      var fig = el("figure", "card-fig");
      var img = el("img");
      img.src = d.src;
      img.alt = h.title;
      img.loading = "lazy";
      fig.appendChild(img);
      var zoom = el("button", "card-zoom", "放大查看");
      zoom.type = "button";
      zoom.addEventListener("click", function () {
        openLightbox(d.src, h.title + " · " + d.note);
      });
      fig.appendChild(zoom);
      hotspotCard.appendChild(fig);
    }
    hotspotCard.appendChild(el("h3", "card-title", h.title));
    hotspotCard.appendChild(el("p", "card-text", h.text));
    hotspotCard.classList.add("is-open");

    if (recenter) {
      setAuto(false);
      animateTo(pForTrackX(h.x, state.stageW * 0.5));
    }
    positionCard();
  }

  function closeHotspot() {
    hotspotCard.classList.remove("is-open");
    hotspots.forEach(function (o) {
      o.el.classList.remove("is-active");
    });
    state.activeHotspot = null;
  }

  function positionCard() {
    if (!state.activeHotspot || !hotspotCard.classList.contains("is-open")) return;
    var h = state.activeHotspot;
    var tx = txFromP(state.p);
    var sx = h.x * state.scale + tx;
    var sy = h.y * state.scale;
    var cardW = hotspotCard.offsetWidth || 300;
    var cardH = hotspotCard.offsetHeight || 220;
    var bottomInset = 96;
    var left = clamp(sx - cardW / 2, 12, state.stageW - cardW - 12);
    var top = sy + 26;
    if (top + cardH > state.stageH - bottomInset) top = Math.max(12, sy - cardH - 26);
    hotspotCard.style.left = left + "px";
    hotspotCard.style.top = top + "px";
  }

  function stepHotspot(dir) {
    var ox = oxFromP(currentTargetP());
    var list = hotspots;
    var target = null;
    if (dir > 0) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].x < ox - 60) {
          target = list[i];
          break;
        }
      }
      if (!target) target = list[list.length - 1];
    } else {
      for (var j = list.length - 1; j >= 0; j--) {
        if (list[j].x > ox + 60) {
          target = list[j];
          break;
        }
      }
      if (!target) target = list[0];
    }
    closeHotspot();
    setAuto(false);
    animateTo(pForTrackX(target.x, state.stageW * 0.5), function () {
      openHotspot(target, false);
    });
  }

  btnPrev.addEventListener("click", function () {
    stepHotspot(-1);
  });
  btnNext.addEventListener("click", function () {
    stepHotspot(1);
  });

  function setLoupe(on) {
    state.loupeOn = on;
    btnLoupe.setAttribute("aria-pressed", String(on));
    stage.classList.toggle("has-loupe", on);
    if (!on) loupe.classList.remove("is-on");
    if (on && state.pickOn) setPick(false);
  }

  function setPick(on) {
    state.pickOn = on;
    btnPick.setAttribute("aria-pressed", String(on));
    stage.classList.toggle("has-pick", on);
    if (!on) pickCard.classList.remove("is-on");
    if (on && state.loupeOn) setLoupe(false);
    hint.textContent = on ? HINT_PICK : HINT_DEFAULT;
  }

  btnLoupe.addEventListener("click", function () {
    setLoupe(!state.loupeOn);
  });
  btnPick.addEventListener("click", function () {
    setPick(!state.pickOn);
  });

  function setAuto(on) {
    state.autoOn = on;
    btnAuto.setAttribute("aria-pressed", String(on));
    if (!on) {
      window.cancelAnimationFrame(state.autoRaf);
      return;
    }
    cancelAnim();
    var last = performance.now();
    function tick(now) {
      if (!state.autoOn) return;
      var dt = now - last;
      last = now;
      setP(state.p + dt * 0.000018);
      if (state.p >= 1) {
        setAuto(false);
        return;
      }
      state.autoRaf = window.requestAnimationFrame(tick);
    }
    state.autoRaf = window.requestAnimationFrame(tick);
  }

  btnAuto.addEventListener("click", function () {
    setAuto(!state.autoOn);
  });

  function bindEdge(btn, dir) {
    var repeatRaf = 0;
    var active = false;
    var usedPointer = false;
    var startT = 0;
    var lastT = 0;
    var resetTimer = 0;

    function stop() {
      if (!active) return;
      active = false;
      window.cancelAnimationFrame(repeatRaf);
      window.clearTimeout(resetTimer);
      resetTimer = window.setTimeout(function () {
        usedPointer = false;
      }, 400);
    }

    function loop(now) {
      if (!active) return;
      var dt = now - lastT;
      lastT = now;
      var ramp = Math.min(1, (now - startT) / 120);
      setP(state.p + dir * (state.stageW / panSpan()) * (dt / 2200) * ramp);
      if ((dir > 0 && state.p >= 1) || (dir < 0 && state.p <= 0)) {
        stop();
        return;
      }
      repeatRaf = window.requestAnimationFrame(loop);
    }

    btn.addEventListener("pointerdown", function (ev) {
      if (ev.button != null && ev.button !== 0) return;
      if (btn.setPointerCapture) {
        try {
          btn.setPointerCapture(ev.pointerId);
        } catch (err) {
          /* 忽略不支持指针捕获的环境 */
        }
      }
      usedPointer = true;
      active = true;
      setAuto(false);
      cancelAnim();
      startT = performance.now();
      lastT = startT;
      repeatRaf = window.requestAnimationFrame(loop);
    });

    ["pointerup", "pointercancel", "lostpointercapture"].forEach(function (name) {
      btn.addEventListener(name, stop);
    });

    btn.addEventListener("click", function () {
      if (usedPointer) {
        usedPointer = false;
        window.clearTimeout(resetTimer);
        return;
      }
      setAuto(false);
      animateTo(currentTargetP() + dir * (state.stageW / panSpan()) * 0.25);
    });
  }

  bindEdge(edgeLeft, 1);
  bindEdge(edgeRight, -1);

  window.addEventListener("resize", function () {
    measure();
    positionCard();
  });

  stage.addEventListener("mousemove", function (ev) {
    if (!state.loupeOn) return;
    var rect = stage.getBoundingClientRect();
    var sx = ev.clientX - rect.left;
    var sy = ev.clientY - rect.top;
    if (sy < 0 || sy > state.stageH) return;
    var tx = txFromP(state.p);
    var ox = (sx - tx) / state.scale;
    var oy = sy / state.scale;
    if (ox < 0 || ox > IMG_W) return;
    var idx = tileIndexAt(ox);
    var tile = TILES[idx];
    loadTile(idx);
    var M = 4;
    var L = loupe.offsetWidth || 200;
    loupe.style.backgroundImage = "url(" + tile.src + ")";
    loupe.style.backgroundSize = tile.w * state.scale * M + "px " + IMG_H * state.scale * M + "px";
    loupe.style.backgroundPosition =
      -((ox - tile.x) * state.scale * M - L / 2) + "px " + -(oy * state.scale * M - L / 2) + "px";
    loupe.style.transform = "translate3d(" + (sx - L / 2) + "px," + (sy - L / 2) + "px,0)";
    loupe.classList.add("is-on");
  });

  stage.addEventListener("mouseleave", function () {
    loupe.classList.remove("is-on");
  });

  var gridBytes = null;
  function gridIndexAt(ox, oy) {
    if (!gridBytes) {
      var bin = window.atob(SCROLL.grid);
      gridBytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) gridBytes[i] = bin.charCodeAt(i);
    }
    var col = clamp(Math.floor((ox / IMG_W) * SCROLL.gridCols), 0, SCROLL.gridCols - 1);
    var row = clamp(Math.floor((oy / IMG_H) * SCROLL.gridRows), 0, SCROLL.gridRows - 1);
    return gridBytes[row * SCROLL.gridCols + col];
  }

  stage.addEventListener("click", function (ev) {
    if (!state.pickOn) return;
    var rect = stage.getBoundingClientRect();
    var sx = ev.clientX - rect.left;
    var sy = ev.clientY - rect.top;
    var tx = txFromP(state.p);
    var ox = (sx - tx) / state.scale;
    var oy = sy / state.scale;
    if (ox < 0 || ox > IMG_W) return;
    var entry = SCROLL.palette[gridIndexAt(ox, oy)];
    if (!entry) return;
    pickCard.innerHTML = "";
    var chip = el("span", "pick-chip");
    chip.style.background = entry.hex;
    pickCard.appendChild(chip);
    var info = el("span", "pick-info");
    info.appendChild(el("b", null, entry.name));
    info.appendChild(el("i", null, entry.hex));
    pickCard.appendChild(info);
    pickCard.classList.add("is-on");
    var w = pickCard.offsetWidth || 150;
    pickCard.style.left = clamp(sx - w / 2, 8, state.stageW - w - 8) + "px";
    pickCard.style.top = clamp(sy - 56, 8, state.stageH - 110) + "px";
  });

  function minimapP(clientX) {
    var rect = minimap.getBoundingClientRect();
    var frac = clamp((clientX - rect.left) / rect.width, 0, 1);
    var viewW = state.stageW / state.trackW;
    return clamp(frac - viewW / 2, 0, 1);
  }

  minimap.addEventListener("click", function (ev) {
    setAuto(false);
    animateTo(minimapP(ev.clientX));
  });

  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape") {
      closeHotspot();
      closeLightbox();
    }
  });

  var lightbox = $("lightbox");
  var lightboxImg = $("lightboxImg");
  var lightboxCap = $("lightboxCap");
  var lightboxClose = $("lightboxClose");

  function openLightbox(src, caption) {
    lightboxImg.src = src;
    lightboxImg.alt = caption || "";
    lightboxCap.textContent = caption || "";
    lightbox.hidden = false;
    document.body.classList.add("is-locked");
    lightboxClose.focus();
  }

  function closeLightbox() {
    if (lightbox.hidden) return;
    lightbox.hidden = true;
    document.body.classList.remove("is-locked");
  }

  lightboxClose.addEventListener("click", closeLightbox);
  lightbox.addEventListener("click", function (ev) {
    if (ev.target === lightbox) closeLightbox();
  });

  function buildDetailGrid() {
    var grid = $("detailGrid");
    if (!grid) return;
    SCROLL.details.forEach(function (d) {
      var fig = el("figure", "detail-card");
      var btn = el("button", "detail-btn");
      btn.type = "button";
      btn.setAttribute("aria-label", "放大：" + d.title);
      var img = el("img");
      img.src = d.src;
      img.alt = d.title;
      img.loading = "lazy";
      btn.appendChild(img);
      btn.addEventListener("click", function () {
        openLightbox(d.src, d.title + " · " + d.note);
      });
      fig.appendChild(btn);
      var cap = el("figcaption");
      cap.appendChild(el("b", null, d.title));
      cap.appendChild(el("span", null, d.note));
      fig.appendChild(cap);
      grid.appendChild(fig);
    });
  }

  function buildPalette() {
    var bar = $("paletteBar");
    var legend = $("paletteLegend");
    if (!bar || !legend) return;

    var canvas = document.createElement("canvas");
    canvas.width = SCROLL.gridCols;
    canvas.height = SCROLL.gridRows;
    var ctx = canvas.getContext("2d");
    var bin = window.atob(SCROLL.grid);
    var img = ctx.createImageData(SCROLL.gridCols, SCROLL.gridRows);
    for (var i = 0; i < bin.length; i++) {
      var c = SCROLL.palette[bin.charCodeAt(i)].rgb;
      img.data[i * 4] = c[0];
      img.data[i * 4 + 1] = c[1];
      img.data[i * 4 + 2] = c[2];
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    canvas.className = "palette-canvas";
    bar.appendChild(canvas);

    var groups = {};
    SCROLL.palette.forEach(function (p) {
      if (!groups[p.name]) groups[p.name] = { total: 0, items: [] };
      groups[p.name].total += p.ratio;
      groups[p.name].items.push(p);
    });
    Object.keys(groups)
      .sort(function (a, b) {
        return groups[b].total - groups[a].total;
      })
      .forEach(function (name) {
        var g = groups[name];
        var row = el("div", "legend-row");
        var head = el("div", "legend-head");
        head.appendChild(el("b", null, name));
        head.appendChild(el("span", null, (g.total * 100).toFixed(1) + "%"));
        row.appendChild(head);
        var chips = el("div", "legend-chips");
        g.items.forEach(function (p) {
          var chip = el("i", "legend-chip");
          chip.style.background = p.hex;
          chip.title = p.hex + " · " + (p.ratio * 100).toFixed(2) + "%";
          chips.appendChild(chip);
        });
        row.appendChild(chips);
        legend.appendChild(row);
      });
  }

  buildTrack();
  buildDetailGrid();
  buildPalette();
  measure();
  loadTilesAround(tileIndexAt(IMG_W), 2);
  window.setTimeout(function () {
    loading.classList.add("is-hidden");
    loadRemainingTiles();
  }, 350);
})();
