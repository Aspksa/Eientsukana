"use strict";

(() => {
  const ui = (id) => document.getElementById(id);
  const categories = [
    { name: "Личность", color: "#53d6c6", demo: 28 },
    { name: "Знания", color: "#76abef", demo: 31 },
    { name: "Навыки", color: "#aa90ef", demo: 34 },
    { name: "Опыт", color: "#edbd76", demo: 37 },
    { name: "Документы", color: "#62cfb0", demo: 40 },
    { name: "Цели", color: "#e18db0", demo: 43 },
    { name: "Эмоции", color: "#83bacb", demo: 46 },
    { name: "Логика", color: "#d9d38d", demo: 49 },
    { name: "Воспоминания", color: "#6aacd5", demo: 52 },
  ];
  const exampleRecords = categories.flatMap(({ name, demo }) =>
    Array.from({ length: demo }, (_, index) => ({
      id: "demo-" + name + "-" + index,
      category: name,
      title: name + " · " + (index + 1),
    })),
  );
  const tau = 2 * Math.PI;
  const graph = ui("memory-graph");
  const world = ui("graph-world");
  const workspace = ui("workspace");
  const inspector = ui("inspector");
  const atlasPanelButton = ui("atlas-panel-button");
  const vkSummary = ui("vk-core-summary");
  const vkOrbitToggle = ui("atlas-vk-toggle");
  const vkOrbitKey = ui("vk-orbit-key");
  const vkOrbitRadius = 398;
  const recordSection = ui("record-section");
  const recordHome = recordSection.parentElement;
  const stackedScreen = window.matchMedia("(max-width: 900px)");
  const touchPointer = window.matchMedia("(pointer: coarse)");
  const dateFormat = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" });
  const monthFormat = new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric" });
  const timeFormat = new Intl.DateTimeFormat("ru-RU", { timeStyle: "medium", hour12: false });
  const loaded = { records: [], links: [] };
  const zoom = { scale: 1, x: 0, y: 0 };
  let mode = "dashboard";
  let vkGroups = [];
  let vkOrbitVisible = true;
  let vkReceiving = "";
  let atlasPortrait = false;
  let filter = "";
  let selection = null;
  let recordsReady = false;
  let calendarDate = new Date();
  let selectedDate = new Date();
  let pointer = null;
  let pinch = null;
  let positions = new Map();
  let relationLayer;

  function svg(tag, attrs, parent) {
    const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
    parent.append(element);
    return element;
  }

  function text(parent, value, x, y, color, size, anchor = "middle") {
    const label = svg("text", {
      x, y, fill: color, "font-size": size, "text-anchor": anchor,
      "font-family": "var(--mono)", "pointer-events": "none",
    }, parent);
    label.textContent = value;
  }

  function html(tag, value, className = "") {
    const el = document.createElement(tag);
    el.textContent = value;
    if (className) el.className = className;
    return el;
  }

  function control(label, className, callback) {
    const button = html("button", label, className);
    button.type = "button";
    button.addEventListener("click", callback);
    return button;
  }

  function polar(angle, radius) {
    return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
  }

  function dot(parent, p, radius, attrs) {
    return svg("circle", { cx: p.x, cy: p.y, r: radius, ...attrs }, parent);
  }

  function line(parent, from, to, stroke, attrs = {}) {
    return svg("line", { x1: from.x, y1: from.y, x2: to.x, y2: to.y, stroke, ...attrs }, parent);
  }

  function randomGenerator(seed) {
    return () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
  }

  function allRecords() {
    return [...loaded.records, ...exampleRecords];
  }

  function graphControl(parent, label, action, attrs = {}, keyboard = true) {
    const properties = { class: "graph-control", role: "button", "aria-label": label, ...attrs };
    if (keyboard) properties.tabindex = 0;
    const group = svg("g", properties, parent);
    const tooltip = svg("title", {}, group);
    tooltip.textContent = label;
    group.addEventListener("click", action);
    if (keyboard) group.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        action();
      }
    });
    return group;
  }

  function drawDashboardOrbits() {
    for (const radius of [132, 212, 337]) {
      dot(world, { x: 0, y: 0 }, radius, { fill: "none", stroke: "#7597a2", opacity: .12 });
    }
    const marks = svg("g", { opacity: .28, "aria-hidden": "true" }, world);
    for (let index = 0; index < 108; index += 1) {
      const angle = index * tau / 108;
      line(marks, polar(angle, 338), polar(angle, index % 9 === 0 ? 345 : 341), "#456a76");
    }
  }

  const glyphs = [
    "M-3.5 0h7M0-3.5v7",
    "M0-4 4 0 0 4-4 0Z",
    "M-3.5-3.5h7v7h-7Z",
    "M-5 2 0-3 5 2",
    "M-4-2h8v5h-8Z M-2 0h4",
    "M-4 0h8M0-4a4 4 0 1 1 0 8 4 4 0 1 1 0-8",
  ];

  function drawGlyph(parent, point, index, color, size, atlas) {
    const icon = svg("g", { transform: "translate(" + point.x + " " + point.y + ")" }, parent);
    dot(icon, { x: 0, y: 0 }, size, {
      fill: "#101e29", stroke: color, "stroke-opacity": atlas ? .55 : .18,
    });
    svg("path", {
      d: glyphs[index % glyphs.length], fill: "none", stroke: color,
      "stroke-opacity": atlas ? .76 : .48, "stroke-width": atlas ? 1 : 1.4,
    }, icon);
  }

  function drawRecord(group, record, point, color, radius, opacity) {
    positions.set(record.id, point);
    const item = graphControl(
      group, record.title, () => selectRecord(record, true),
      { "data-record": record.id, class: "graph-control graph-record" }, Boolean(record.created),
    );
    dot(item, point, Math.max(radius + 2.8, 4), {
      class: "focus-ring", fill: "transparent", stroke: "transparent",
    });
    dot(item, point, radius, { fill: color, opacity, "pointer-events": "none" });
  }

  function categoryControl(group, name, count) {
    return graphControl(
      group, name + ", записей: " + count, () => toggleCategory(name),
      { "data-filter": name, "aria-pressed": String(filter === name) },
    );
  }

  function visibleRecords(records, category) {
    const limit = 100;
    const visible = records.slice(0, limit);
    if (selection?.category === category && !visible.some((row) => row.id === selection.id)) {
      visible[limit - 1] = selection;
    }
    return visible;
  }

  function drawDashboardCluster(parent, category, index, records) {
    const angle = -Math.PI / 2 + index * tau / categories.length;
    const { name, color } = category;
    const hub = polar(angle, 141);
    const rand = randomGenerator(2011 + index * 2963);
    const group = svg("g", { "data-category": name, class: "graph-category" }, parent);
    drawGlyph(group, polar(angle - .224, 337), 0, color, 24, false);
    drawGlyph(group, polar(angle + .224, 337), 2, color, 24, false);
    const counter = polar(angle, 337);
    dot(group, counter, 24, { fill: "#101e29", stroke: color, "stroke-opacity": .18 });
    text(group, records.length, counter.x, counter.y + 3.5, "#a2b7c1", 12);

    const hubControl = categoryControl(group, name, records.length);
    line(group, polar(angle, 44), hub, color, { opacity: .31 });
    line(group, polar(angle, 48), polar(angle, 132), color, {
      class: "graph-signal", opacity: .68, "stroke-width": 2, "stroke-dashoffset": index * 17,
    });
    dot(hubControl, hub, 18, { fill: color, "fill-opacity": .13, stroke: color, "stroke-opacity": .40, class: "focus-ring" });
    dot(hubControl, hub, 10.4, { fill: color, opacity: .88 });
    dot(hubControl, hub, 6, { fill: "#ebfff5", opacity: .31 });
    const label = polar(angle, 187);
    text(hubControl, name.toUpperCase(), label.x, label.y + 3, color, 10);

    visibleRecords(records, name).forEach((record, row) => {
      const scatter = (rand() - .5) * .56;
      const radius = 157 + rand() * 114 + Math.sin(index * 3) * 11;
      const point = polar(angle + scatter, radius);
      if (row % 2 === 0) line(group, hub, point, color, { opacity: .12 });
      const bright = Boolean(record.created) || row % 8 === 0;
      drawRecord(group, record, point, color, bright ? 2.7 : 1.6, bright ? .93 : .36 + rand() * .28);
    });
  }

  function railStretch(portrait = atlasPortrait) {
    return portrait ? { x: 1, y: 1.61 } : { x: 1.38, y: 1 };
  }

  function railPoint(angle, radius) {
    const point = polar(angle, radius);
    const stretch = railStretch();
    return { x: point.x * stretch.x, y: point.y * stretch.y };
  }

  function arc(parent, radius, from, to, attrs, onRail = false) {
    const point = onRail ? railPoint : polar;
    const start = point(from, radius);
    const end = point(to, radius);
    const size = onRail ? railStretch() : { x: 1, y: 1 };
    const largeArc = Number(to - from > Math.PI);
    const d = "M " + start.x + " " + start.y + " A " + radius * size.x + " " + radius * size.y
      + " 0 " + largeArc + " 1 " + end.x + " " + end.y;
    svg("path", { d, fill: "none", ...attrs }, parent);
  }

  function drawAtlasField() {
    const field = svg("g", { class: "graph-field", "aria-hidden": "true" }, world);
    const stretch = railStretch();
    for (const radius of [307, 339, 368]) {
      svg("ellipse", {
        cx: 0, cy: 0, rx: radius * stretch.x, ry: radius * stretch.y,
        fill: "none", stroke: "#617f94", opacity: radius === 368 ? .33 : .14,
      }, field);
    }
    for (const radius of [88, 112]) {
      dot(field, { x: 0, y: 0 }, radius, { fill: "none", stroke: "#7fa7b4", opacity: .19 });
    }
    const rand = randomGenerator(90);
    for (let index = 0; index < 160; index += 1) {
      const step = index * tau / 160;
      line(field, railPoint(step, 369), railPoint(step, index % 10 === 0 ? 376 : 372), "#63889e", { opacity: .42 });
      if (index % 2 === 0) {
        const spot = railPoint(step + rand() * .3, 224 + rand() * 115);
        dot(field, spot, .6 + rand() * 1.1, { fill: "#6ac9c9", opacity: .13 + rand() * .35 });
      }
    }
  }

  const sectorLayout = [
    { weight: 1.32, inner: 126, depth: 91 },
    { weight: .94, inner: 154, depth: 52 },
    { weight: 1.04, inner: 134, depth: 76 },
    { weight: .92, inner: 167, depth: 48 },
    { weight: 1.13, inner: 143, depth: 68 },
    { weight: .96, inner: 155, depth: 58 },
    { weight: 1.06, inner: 130, depth: 92 },
    { weight: .91, inner: 159, depth: 54 },
    { weight: 1.20, inner: 139, depth: 79 },
  ];
  const totalSectorWeight = sectorLayout.reduce((sum, sector) => sum + sector.weight, 0);

  function drawAtlasCluster(parent, category, index, records, angle, sweep) {
    const { name, color } = category;
    const { inner, depth } = sectorLayout[index];
    const rand = randomGenerator(6673 + index * 1511);
    const group = svg("g", { "data-category": name, class: "graph-category" }, parent);
    const drawing = svg("g", { class: "graph-orbit", "aria-hidden": "true" }, group);
    const bounds = [angle - sweep * .43, angle + sweep * .43];
    for (const radius of [inner - 7, inner + depth + 6]) {
      arc(drawing, radius, ...bounds, { stroke: color, opacity: .25 });
    }

    const startRail = angle - sweep * .41;
    const endRail = angle + sweep * .41;
    arc(drawing, 339, startRail, endRail, { stroke: color, opacity: .29 }, true);
    arc(drawing, 339, startRail, endRail, { stroke: color, opacity: .86, class: "graph-route" }, true);
    const glyphCount = Math.max(5, Math.round(14 * sweep));
    for (let slot = 0; slot < glyphCount; slot += 1) {
      const phase = slot / (glyphCount - 1);
      const slotAngle = startRail + (endRail - startRail) * phase;
      const railRadius = 339 + 11 * Math.sin(phase * Math.PI) + (slot % 3 - 1) * 9;
      const target = railPoint(slotAngle, railRadius);
      const origin = polar(angle + (phase - .5) * sweep * .68, inner + depth + 9);
      if (slot % 2 === 0) line(drawing, origin, target, color, { opacity: .12 });
      drawGlyph(drawing, target, slot + index, color, slot % 5 === 0 ? 10 : 7.5, true);
    }

    const visible = visibleRecords(records, name);
    const columns = Math.max(5, Math.round(sweep * 16));
    const tracks = Math.max(4 + Math.round(depth / 30), Math.ceil(visible.length / columns));
    const slots = tracks * columns;
    for (let track = 0; track < tracks; track += 1) {
      const radius = inner + track * depth / Math.max(1, tracks - 1);
      const offset = (track % 2 ? .16 : -.16) * sweep / columns;
      for (let column = 0; column < columns; column += 1) {
        const slot = track * columns + column;
        const previous = Math.floor(slot * visible.length / slots);
        const next = Math.floor((slot + 1) * visible.length / slots);
        const record = next === previous ? null : visible[previous];
        const point = polar(bounds[0] + (column + .5) / columns * (bounds[1] - bounds[0]) + offset, radius);
        if (!record) {
          dot(drawing, point, 1.15, { fill: color, opacity: .26 });
          continue;
        }
        const accent = record.created || rand() < .15;
        if (accent) dot(drawing, point, 4.5, { fill: color, "fill-opacity": .08, stroke: color, "stroke-opacity": .20 });
        drawRecord(group, record, point, color, accent ? 2.7 : 1.65, accent ? .97 : .42 + rand() * .34);
      }
    }

    const label = polar(angle, 252);
    const labelSize = atlasPortrait ? 14 : 11;
    const labelHeight = atlasPortrait ? 27 : 23;
    const labelWidth = Math.max(77, name.length * labelSize * .65 + 16);
    const control = categoryControl(group, name, records.length);
    svg("rect", {
      x: label.x - labelWidth / 2, y: label.y - labelHeight / 2, width: labelWidth, height: labelHeight, rx: 5,
      fill: "#0a1922", stroke: color, "stroke-opacity": .46, class: "focus-ring",
    }, control);
    text(control, name.toUpperCase(), label.x, label.y + labelSize / 3, color, labelSize);
  }

  function drawCenter(atlas) {
    const zero = { x: 0, y: 0 };
    const center = graphControl(world, atlas ? "Вернуться в командный центр" : "Открыть атлас памяти",
      () => setMode(atlas ? "dashboard" : "atlas"));
    if (atlas) {
      dot(center, zero, 88, { fill: "url(#core-glow)" });
      dot(center, zero, 57, { fill: "#0a1921", stroke: "#54d2bc", "stroke-width": 1.65, class: "focus-ring" });
      dot(center, zero, 47, { fill: "none", stroke: "#37766f", "stroke-dasharray": "4 6" });
      for (let index = 0; index < 4; index += 1) {
        const angle = Math.PI / 4 + index * Math.PI / 2;
        line(center, polar(angle, 53), polar(angle, 64), "#70d7c7", { "stroke-width": 1.4 });
      }
      svg("use", {
        href: "#core-mark", x: -23, y: -23, width: 46, height: 46,
        fill: "none", stroke: "#c5e9e9",
      }, center);
      text(center, "ЯДРО ЛИЧНОСТИ", 0, 77, "#a9e3dc", atlasPortrait ? 13 : 10.6);
      return;
    }
    dot(center, zero, 87, { fill: "url(#core-glow)" });
    const dust = svg("g", { class: "graph-pulse", "pointer-events": "none" }, center);
    const rand = randomGenerator(4058);
    for (let index = 0; index < 290; index += 1) {
      const radius = 44 * Math.sqrt(rand()) * (.78 + .22 * rand());
      const point = polar(index * 2.399963, radius);
      const color = index % 4 === 0 ? categories[index % categories.length].color : "#70dbc9";
      dot(dust, point, .46 + rand() * 1.24, { fill: color, opacity: .38 + rand() * .6 });
    }
    dot(center, zero, 52, { class: "focus-ring", fill: "transparent", stroke: "#4bc5b9", "stroke-opacity": .35 });
    text(center, "КОГНИТИВНОЕ ЯДРО", 0, 64, "#74cdbf", 10);
  }

  function drawGraph() {
    world.replaceChildren();
    positions = new Map();
    const atlas = mode === "atlas";
    if (atlas) drawAtlasField();
    else drawDashboardOrbits();
    relationLayer = svg("g", { "aria-hidden": "true" }, world);
    const groups = svg("g", {}, world);
    const records = allRecords();
    let startAngle = -1.9;
    categories.forEach((category, index) => {
      const matching = records.filter((row) => row.category === category.name);
      if (atlas) {
        const sweep = sectorLayout[index].weight / totalSectorWeight * tau;
        drawAtlasCluster(groups, category, index, matching, startAngle + sweep / 2, sweep);
        startAngle += sweep;
      } else {
        drawDashboardCluster(groups, category, index, matching);
      }
    });
    drawCenter(atlas);
    drawVkOrbit();
    updateGraphSelection();
    applyCamera();
  }

  function drawVkOrbit() {
    const focused = document.activeElement?.dataset?.vkSource;
    ui("graph-vk-orbit")?.remove();
    if (mode !== "atlas" || !vkOrbitVisible || !vkGroups.length) return;
    const orbit = svg("g", { id: "graph-vk-orbit", role: "group", "aria-label": "Источники ВКонтакте" }, world);
    const track = railStretch();
    svg("ellipse", {
      rx: vkOrbitRadius * track.x, ry: vkOrbitRadius * track.y,
      fill: "none", stroke: "#4b8db0", "stroke-opacity": .52, "stroke-dasharray": "3 5",
    }, orbit);
    vkGroups.forEach((group, index) => {
      const { slug, name, mode, connectionError } = group;
      const receiving = slug === vkReceiving;
      const color = receiving ? "#97ddff" : connectionError ? "#eb9aa7" : mode ? "#5fd7c2" : "#7d95a6";
      const status = receiving ? "получаем данные" : connectionError ? "ошибка подключения" : mode ? "на связи" : "без ключа";
      const angle = -Math.PI / 2 + tau * index / vkGroups.length;
      const point = railPoint(angle, vkOrbitRadius);
      const control = graphControl(orbit, "ВК · " + (name || "@" + slug) + " · " + status,
        () => openVk(slug), { "data-vk-source": slug });
      dot(control, point, 9.5, { fill: "#101f2a", stroke: color, class: "focus-ring", "stroke-opacity": .78 });
      dot(control, point, receiving ? 4.6 : 3.2, { fill: color, class: receiving ? "graph-pulse" : "" });
      if (vkGroups.length <= 6) {
        const label = railPoint(angle, vkOrbitRadius - 16);
        const short = slug.length > 18 ? slug.slice(0, 17) + "…" : slug;
        const width = (short.length + 1) * 6 + 12;
        const xLimit = (vkOrbitRadius + 10) * track.x - width / 2;
        const x = Math.max(-xLimit, Math.min(xLimit, label.x));
        const center = label.y < 0 ? label.y + 9 : label.y - 9;
        svg("rect", {
          x: x - width / 2, y: center - 8, width, height: 16, rx: 4,
          fill: "#0b1821", stroke: color, "stroke-opacity": .33,
        }, control);
        text(control, "@" + short, x, center + 3.3, color, 9.2);
      }
      if (focused === slug) control.focus({ preventScroll: true });
    });
  }

  function updateVkVisuals() {
    vkSummary.hidden = mode !== "dashboard" || !vkGroups.length;
    vkOrbitToggle.hidden = mode !== "atlas" || !vkGroups.length;
    vkOrbitKey.hidden = vkOrbitToggle.hidden || !vkOrbitVisible;
    vkOrbitToggle.setAttribute("aria-pressed", String(vkOrbitVisible));
    const connected = vkGroups.filter((group) => group.mode && !group.connectionError).length;
    const errors = vkGroups.filter((group) => group.connectionError).length;
    const posts = vkGroups.reduce((count, group) => count + (group.cachedPosts || 0), 0);
    const parts = ["Групп " + vkGroups.length, "На связи " + connected, "Записей " + posts];
    if (errors) parts.push("Сбоев " + errors);
    ui("vk-core-counts").textContent = vkReceiving ? "Получаем данные @" + vkReceiving : parts.join(" · ");
    const lastReceived = Math.max(0, ...vkGroups.map((group) => group.received || 0));
    vkSummary.title = lastReceived ? "Данные ВК получены " + new Intl.DateTimeFormat("ru-RU", {
      dateStyle: "short", timeStyle: "short",
    }).format(new Date(lastReceived * 1000)) : "Открыть список групп ВК";
    if (fitGraph()) drawGraph();
    else drawVkOrbit();
  }

  function updateGraphSelection() {
    for (const group of world.querySelectorAll(".graph-category")) {
      group.classList.toggle("graph-dim", Boolean(filter) && group.dataset.category !== filter);
    }
    for (const node of world.querySelectorAll("[data-filter]")) {
      node.setAttribute("aria-pressed", String(node.dataset.filter === filter));
    }
    for (const node of world.querySelectorAll(".graph-record")) {
      const ring = node.querySelector(".focus-ring");
      const selected = node.dataset.record === String(selection?.id);
      ring.setAttribute("stroke", selected ? "#e5fff5" : "transparent");
      ring.setAttribute("stroke-width", selected ? "1.5" : "1");
    }
    relationLayer.replaceChildren();
    for (const { source, target } of loaded.links) {
      const a = positions.get(source);
      const b = positions.get(target);
      if (!a || !b) continue;
      const active = source === selection?.id || target === selection?.id;
      line(relationLayer, a, b, "#5ed7c6", { opacity: active ? .9 : .27, "stroke-width": active ? 2 : 1 });
    }
  }

  function showRecords() {
    const query = ui("record-search").value.trim().toLocaleLowerCase("ru");
    const rows = allRecords().filter(({ title, category, folder }) =>
      (!filter || filter === category) && [title, folder].some((value) => value?.toLocaleLowerCase("ru").includes(query)),
    );
    const list = ui("record-list");
    const scrollTop = list.scrollTop;
    list.replaceChildren();
    if (!rows.length) list.append(html("p", "Записи не найдены", "panel-note"));
    for (const row of rows) {
      const entry = control(row.title, "", () => selectRecord(row, true));
      entry.dataset.record = row.id;
      entry.title = row.title;
      entry.setAttribute("aria-pressed", String(selection?.id === row.id));
      list.append(entry);
    }
    list.scrollTop = scrollTop;
  }

  function showCategoryState() {
    for (const button of workspace.querySelectorAll("button[data-category]")) {
      button.setAttribute("aria-pressed", String(button.dataset.category === filter));
    }
  }

  function toggleCategory(name) {
    filter = name === filter ? "" : name;
    showCategoryState();
    showRecords();
    updateGraphSelection();
  }

  function selectRecord(record, reveal = false) {
    selection = record;
    for (const button of ui("record-list").children) {
      if (button.matches("button")) button.setAttribute("aria-pressed", String(button.dataset.record === String(record.id)));
    }
    const section = ui("selection-section");
    section.open = true;
    const details = ui("record-details");
    const metadata = record.created ? [record.category, record.folder].filter(Boolean).join(" · ") : "Демозапись · " + record.category;
    details.replaceChildren(html("strong", record.title), html("small", metadata));
    if (record.created) {
      const count = loaded.links.filter(({ source, target }) => source === record.id || target === record.id).length;
      details.append(html("small", "Связей: " + count));
      if (ui("link-source").value === "") ui("link-source").value = String(record.id);
    }
    if (!positions.has(record.id)) {
      drawGraph();
    } else {
      updateGraphSelection();
    }
    if (reveal && !document.body.classList.contains("presentation")) {
      if (mode === "atlas") {
        showAtlasPanel(true);
        inspector.scrollTop = 0;
      } else if (mode === "dashboard" && stackedScreen.matches) {
        section.scrollIntoView({ block: "center" });
      }
    }
  }

  function dateKey(date) {
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join("-");
  }

  function localDate(created) {
    return new Date(created * 1000);
  }

  function drawInspector() {
    const listing = ui("category-list");
    const metrics = ui("metrics");
    const activity = ui("activity");
    listing.replaceChildren();
    metrics.replaceChildren();
    activity.replaceChildren();
    const entries = allRecords();
    const today = new Date();
    const dates = Array.from({ length: 7 }, (_, index) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + index));
    for (const { name, color } of categories) {
      const count = entries.filter((row) => row.category === name).length;
      const row = control("", "", () => toggleCategory(name));
      row.dataset.category = name;
      const dot = html("span", "", "category-dot");
      dot.style.backgroundColor = color;
      row.append(dot, html("span", name), html("span", count, "count"));
      listing.append(row);
      const metric = control("", "metric", () => toggleCategory(name));
      metric.dataset.category = name;
      metric.style.setProperty("--tone", color);
      metric.append(html("span", count, "metric-value"), html("span", name));
      metrics.append(metric);
      const matching = loaded.records.filter((record) => record.category === name);
      for (const day of dates) {
        const total = matching.filter(({ created }) => dateKey(localDate(created)) === dateKey(day)).length;
        const cell = html("span", total || "·", total ? "activity-live" : "");
        cell.title = [name, dateFormat.format(day), total].join(" · ");
        cell.setAttribute("aria-label", cell.title);
        activity.append(cell);
      }
    }
    showCategoryState();
  }

  function fillLinkOptions() {
    for (const id of ["link-source", "link-target"]) {
      const list = ui(id);
      const previous = list.value;
      const prompt = id === "link-source" ? "Первая запись" : "Вторая запись";
      list.replaceChildren(new Option(prompt, ""), ...loaded.records.map(({ title, id }) => new Option(title, id)));
      if (loaded.records.some(({ id }) => String(id) === previous)) list.value = previous;
      list.disabled = loaded.records.length < 2;
    }
    ui("add-link").disabled = !recordsReady || loaded.records.length < 2;
  }

  function redraw() {
    drawGraph();
    drawInspector();
    showRecords();
    fillLinkOptions();
    drawCalendar();
    ui("memory-status").textContent = "Демо " + exampleRecords.length + " · Записей " + loaded.records.length + " · Связей " + loaded.links.length;
  }

  function drawCalendar() {
    const year = calendarDate.getFullYear();
    const month = calendarDate.getMonth();
    const start = (new Date(year, month, 1).getDay() + 6) % 7;
    const count = new Date(year, month + 1, 0).getDate();
    const calendar = ui("calendar");
    const today = dateKey(new Date());
    const selectedDay = dateKey(selectedDate);
    const selectedCount = loaded.records.filter(({ created }) => dateKey(localDate(created)) === selectedDay).length;
    ui("calendar-month").textContent = monthFormat.format(calendarDate);
    ui("calendar-selection").textContent = dateFormat.format(selectedDate) + " · Записей: " + selectedCount;
    calendar.replaceChildren(...["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((day) => html("span", day)));
    for (let index = 0; index < start; index += 1) calendar.append(html("span", ""));
    for (let number = 1; number <= count; number += 1) {
      const day = new Date(year, month, number);
      const dayKey = dateKey(day);
      const button = control(number, "", () => {
        selectedDate = day;
        drawCalendar();
        calendar.querySelector('[aria-pressed="true"]').focus();
      });
      button.setAttribute("aria-label", dateFormat.format(day));
      if (dayKey === today) button.setAttribute("aria-current", "date");
      button.setAttribute("aria-pressed", String(dayKey === selectedDay));
      calendar.append(button);
    }
  }

  function applyCamera() {
    world.setAttribute("transform", "translate(" + zoom.x + " " + zoom.y + ") scale(" + zoom.scale + ")");
    ui("zoom-reset").textContent = Math.round(zoom.scale * 100) + "%";
  }

  function resetCamera() {
    Object.assign(zoom, { scale: 1, x: 0, y: 0 });
    applyCamera();
  }

  function zoomAt(factor, point = { x: 0, y: 0 }) {
    const next = Math.min(3.5, Math.max(.65, zoom.scale * factor));
    const ratio = next / zoom.scale;
    zoom.x = point.x - (point.x - zoom.x) * ratio;
    zoom.y = point.y - (point.y - zoom.y) * ratio;
    zoom.scale = next;
    applyCamera();
  }

  function graphPoint(event) {
    return new DOMPoint(event.clientX, event.clientY).matrixTransform(graph.getScreenCTM().inverse());
  }

  function fitGraph() {
    if (mode !== "atlas") {
      graph.setAttribute("viewBox", "-400 -400 800 800");
      return false;
    }
    const { width, height } = graph.getBoundingClientRect();
    if (!width || !height) return false;
    const portrait = width < height * .92;
    const stretch = railStretch(portrait);
    const extent = vkOrbitVisible && vkGroups.length ? vkOrbitRadius + 17 : 390;
    const scale = Math.min(width / (2 * extent * stretch.x), height / (2 * extent * stretch.y));
    graph.setAttribute("viewBox", [-width / scale / 2, -height / scale / 2, width / scale, height / scale].join(" "));
    const changed = atlasPortrait !== portrait;
    atlasPortrait = portrait;
    return changed;
  }

  function showAtlasPanel(show) {
    const atlas = mode === "atlas";
    atlasPanelButton.hidden = !atlas;
    atlasPanelButton.setAttribute("aria-expanded", String(atlas && show));
    ui("atlas-panel-close").hidden = !atlas;
    inspector.hidden = mode === "vk" || mode === "chat" || (atlas && !show);
  }

  function setPresentation(value) {
    document.body.classList.toggle("presentation", value);
    const button = ui("presentation-button");
    button.setAttribute("aria-pressed", String(value));
    button.textContent = value ? "Выйти из презентации" : "Презентация";
  }

  function setMode(value, focusPanel = false) {
    const changed = mode !== value;
    mode = value;
    const atlas = mode === "atlas";
    const chat = mode === "chat";
    const community = mode === "vk";
    if (chat || community) setPresentation(false);
    workspace.dataset.mode = mode;
    ui("dashboard-button").setAttribute("aria-pressed", String(mode === "dashboard"));
    ui("atlas-button").setAttribute("aria-pressed", String(atlas));
    ui("chat-button").setAttribute("aria-pressed", String(chat));
    ui("vk-button").setAttribute("aria-pressed", String(community));
    ui("chat-panel").hidden = !chat;
    ui("vk-panel").hidden = !community;
    const atlasRecords = ui("atlas-records");
    if (atlas) atlasRecords.append(recordSection);
    else recordHome.insertBefore(recordSection, recordHome.querySelector(".chronicle"));
    atlasRecords.hidden = !atlas;
    if (changed) inspector.scrollTop = 0;
    showAtlasPanel(atlas && !changed && !inspector.hidden);
    ui("zoom-tools").hidden = !atlas;
    ui("stage-subtitle").textContent = atlas ? "Орбитальная карта памяти" : "Когнитивное ядро";
    ui("graph-hint").textContent = atlas
      ? (touchPointer.matches ? "Два пальца — масштаб · Перетаскивание — обзор" : "Колесо — масштаб · Перетаскивание — обзор")
      : "Нажмите на ядро, чтобы открыть атлас";
    resetCamera();
    fitGraph();
    drawGraph();
    vkSummary.hidden = mode !== "dashboard" || !vkGroups.length;
    vkOrbitToggle.hidden = !atlas || !vkGroups.length;
    vkOrbitKey.hidden = vkOrbitToggle.hidden || !vkOrbitVisible;
    if (focusPanel) {
      if (!ui("prompt").disabled) ui("prompt").focus({ preventScroll: true });
      if (stackedScreen.matches) ui("chat-panel").scrollIntoView({ block: "nearest" });
    } else if (stackedScreen.matches) {
      window.scrollTo({ top: 0 });
    }
  }

  function openVk(slug = "") {
    setMode("vk");
    window.dispatchEvent(new CustomEvent("eientsukana:open-vk", { detail: slug }));
  }

  ui("dashboard-button").addEventListener("click", () => setMode("dashboard"));
  ui("atlas-button").addEventListener("click", () => setMode("atlas"));
  ui("chat-button").addEventListener("click", () => setMode("chat", true));
  ui("vk-button").addEventListener("click", () => openVk());
  vkSummary.addEventListener("click", () => openVk());
  vkOrbitToggle.addEventListener("click", () => {
    vkOrbitVisible = !vkOrbitVisible;
    updateVkVisuals();
  });
  window.addEventListener("eientsukana:vk-groups", (event) => {
    vkGroups = event.detail;
    updateVkVisuals();
  });
  window.addEventListener("eientsukana:vk-receiving", (event) => {
    vkReceiving = event.detail;
    updateVkVisuals();
  });
  api("/api/vk/overview").then(({ groups }) => {
    if (!vkGroups.length) {
      vkGroups = groups;
      updateVkVisuals();
    }
  }).catch(() => {
    // The local VK data can be loaded again by opening the VK tab.
  });
  ui("find-record-button").addEventListener("click", () => {
    recordHome.scrollIntoView({ block: "start" });
    ui("record-search").focus({ preventScroll: true });
    ui("record-search").scrollIntoView({ block: "nearest" });
  });
  ui("memory-state-button").addEventListener("click", () => {
    inspector.scrollIntoView({ block: "start" });
    ui("memory-state-heading").focus({ preventScroll: true });
  });
  ui("new-record-button").addEventListener("click", () => {
    ui("record-editor").open = true;
    const field = ui("record-title");
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: "center" });
  });
  atlasPanelButton.addEventListener("click", () => {
    const show = inspector.hidden;
    showAtlasPanel(show);
    if (show && !touchPointer.matches) ui("record-search").focus({ preventScroll: true });
  });
  ui("atlas-panel-close").addEventListener("click", () => {
    showAtlasPanel(false);
    atlasPanelButton.focus();
  });
  ui("presentation-button").addEventListener("click", () => {
    const show = !document.body.classList.contains("presentation");
    if (show && (mode === "chat" || mode === "vk")) setMode("dashboard");
    setPresentation(show);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || ui("settings").open) return;
    if (document.body.classList.contains("presentation")) setPresentation(false);
    else if (mode === "atlas" && !inspector.hidden) ui("atlas-panel-close").click();
  });
  new ResizeObserver(() => {
    if (fitGraph()) drawGraph();
  }).observe(graph);
  ui("record-search").addEventListener("input", showRecords);
  ui("zoom-in").addEventListener("click", () => zoomAt(1.25));
  ui("zoom-out").addEventListener("click", () => zoomAt(.8));
  ui("zoom-reset").addEventListener("click", resetCamera);
  graph.addEventListener("wheel", (event) => {
    if (mode !== "atlas" || event.ctrlKey) return;
    event.preventDefault();
    zoomAt(Math.exp(-Math.max(-120, Math.min(120, event.deltaY)) * .002), graphPoint(event));
  }, { passive: false });
  graph.addEventListener("pointerdown", (event) => {
    if (mode !== "atlas" || !event.isPrimary || event.button !== 0 || event.target.closest(".graph-control")) return;
    graph.setPointerCapture(event.pointerId);
    pointer = graphPoint(event);
    graph.classList.add("is-panning");
  });
  graph.addEventListener("pointermove", (event) => {
    if (pinch || !pointer || !graph.hasPointerCapture(event.pointerId)) return;
    const next = graphPoint(event);
    zoom.x += next.x - pointer.x;
    zoom.y += next.y - pointer.y;
    pointer = next;
    applyCamera();
  });
  graph.addEventListener("lostpointercapture", () => {
    pointer = null;
    graph.classList.remove("is-panning");
  });
  function touchFrame(touches) {
    const [a, b] = [touches[0], touches[1]];
    return {
      center: graphPoint({ clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 }),
      distance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
    };
  }
  graph.addEventListener("touchstart", (event) => {
    if (mode !== "atlas" || event.touches.length !== 2) return;
    event.preventDefault();
    pinch = touchFrame(event.touches);
    pointer = null;
  }, { passive: false });
  graph.addEventListener("touchmove", (event) => {
    if (!pinch || event.touches.length !== 2) return;
    event.preventDefault();
    const frame = touchFrame(event.touches);
    zoom.x += frame.center.x - pinch.center.x;
    zoom.y += frame.center.y - pinch.center.y;
    zoomAt(frame.distance / pinch.distance, frame.center);
    pinch = frame;
  }, { passive: false });
  for (const name of ["touchend", "touchcancel"]) {
    graph.addEventListener(name, () => { pinch = null; });
  }

  for (const [id, delta] of [["previous-month", -1], ["next-month", 1]]) {
    ui(id).addEventListener("click", () => {
      calendarDate = new Date(calendarDate.getFullYear(), calendarDate.getMonth() + delta, 1);
      drawCalendar();
    });
  }
  let currentDay = dateKey(new Date());
  function tick() {
    const now = new Date();
    ui("local-clock").textContent = timeFormat.format(now);
    ui("local-clock").dateTime = now.toISOString();
    if (dateKey(now) !== currentDay) {
      currentDay = dateKey(now);
      drawCalendar();
      drawInspector();
    }
  }
  tick();
  setInterval(tick, 1000);

  const categorySelect = ui("record-category");
  categorySelect.replaceChildren(...categories.map(({ name }) => new Option(name, name)));
  ui("record-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = ui("add-record");
    if (button.disabled) return;
    button.disabled = true;
    const title = ui("record-title");
    const folder = ui("record-folder");
    try {
      const { record } = await api("/api/memory", { title: title.value, category: categorySelect.value, folder: folder.value });
      loaded.records.unshift(record);
      title.value = "";
      folder.value = "";
      filter = "";
      ui("record-search").value = "";
      redraw();
      selectRecord(record);
      ui("notices").textContent = "Запись добавлена.";
    } catch (error) {
      ui("notices").textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  ui("link-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = ui("add-link");
    if (button.disabled) return;
    button.disabled = true;
    try {
      const source = Number(ui("link-source").value);
      const target = Number(ui("link-target").value);
      const { link, added } = await api("/api/memory/links", { source, target });
      if (!loaded.links.some((item) => item.source === link.source && item.target === link.target)) {
        loaded.links.push(link);
      }
      ui("notices").textContent = added ? "Связь добавлена." : "Эта связь уже есть.";
      redraw();
      if (selection) selectRecord(selection);
    } catch (error) {
      ui("notices").textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  redraw();
  ui("memory-status").textContent = "Загрузка памяти…";
  api("/api/memory").then(({ records, links }) => {
    loaded.records = records;
    loaded.links = links;
    recordsReady = true;
    redraw();
    ui("add-record").disabled = false;
    ui("notices").textContent = "Нет новых событий";
  }).catch((error) => {
    ui("notices").textContent = error.message;
    ui("memory-status").textContent = "Доступны демозаписи";
  });
})();
