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
  const recordSection = ui("record-section");
  const recordHome = recordSection.parentElement;
  const dateFormat = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" });
  const monthFormat = new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric" });
  const timeFormat = new Intl.DateTimeFormat("ru-RU", { timeStyle: "medium", hour12: false });
  const loaded = { records: [], links: [] };
  const zoom = { scale: 1, x: 0, y: 0 };
  let mode = "dashboard";
  let filter = "";
  let selection = null;
  let recordsReady = false;
  let calendarDate = new Date();
  let selectedDate = new Date();
  let pointer = null;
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

  function drawOrbits(atlas) {
    const origin = { x: 0, y: 0 };
    const radii = atlas ? [78, 124, 234, 326, 365] : [132, 212, 337];
    for (const radius of radii) {
      dot(world, origin, radius, { fill: "none", stroke: "#7597a2", opacity: atlas ? .17 : .12 });
    }
    const marks = svg("g", { opacity: atlas ? .34 : .28, "aria-hidden": "true" }, world);
    for (let index = 0; index < 108; index += 1) {
      const angle = index * tau / 108;
      const radius = atlas ? 365 : 337;
      line(marks, polar(angle, radius + 1), polar(angle, radius + (index % 9 === 0 ? 8 : 4)), "#456a76");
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

  function drawOuterNodes(group, category, angle, count, atlas) {
    const slots = atlas ? 10 : 3;
    for (let index = 0; index < slots; index += 1) {
      const offset = (index - (slots - 1) / 2) * (atlas ? .053 : .224);
      const radius = atlas ? 330 + (index % 3) * 13 + Math.cos(index + angle) * 4 : 337;
      const point = polar(angle + offset, radius);
      const icon = svg("g", { transform: "translate(" + point.x + " " + point.y + ")" }, group);
      dot(icon, { x: 0, y: 0 }, atlas ? 8 : 24, {
        fill: atlas ? "#0e2029" : "#101e29", stroke: category.color,
        "stroke-opacity": atlas ? .43 : .15,
      });
      if (!atlas && index === 1) {
        text(icon, count, 0, 3.5, "#a2b7c1", 12);
      } else {
        svg("path", {
          d: glyphs[index % glyphs.length], fill: "none", stroke: category.color,
          "stroke-opacity": atlas ? .65 : .45, "stroke-width": atlas ? 1 : 1.5,
          transform: atlas ? "" : "scale(1.2)",
        }, icon);
      }
    }
  }

  function drawRecord(group, record, point, color, radius, opacity) {
    positions.set(record.id, point);
    const item = graphControl(
      group, record.title, () => selectRecord(record),
      { "data-record": record.id, class: "graph-control graph-record" }, Boolean(record.created),
    );
    dot(item, point, Math.max(radius + 2.8, 4), {
      class: "focus-ring", fill: "transparent", stroke: "transparent",
    });
    dot(item, point, radius, { fill: color, opacity, "pointer-events": "none" });
  }

  function drawCluster(parent, category, index, records, atlas) {
    const angle = -Math.PI / 2 + index * tau / categories.length;
    const { name, color } = category;
    const hub = polar(angle, atlas ? 218 : 141);
    const rand = randomGenerator(2011 + index * 2963);
    const group = svg("g", { "data-category": name, class: "graph-category" }, parent);
    drawOuterNodes(group, category, angle, records.length, atlas);
    const hubControl = graphControl(
      group, name + ", записей: " + records.length, () => toggleCategory(name),
      { "data-filter": name, "aria-pressed": String(filter === name) },
    );
    if (!atlas) {
      line(group, polar(angle, 44), hub, color, { opacity: .31 });
      line(group, polar(angle, 48), polar(angle, 132), color, {
        class: "graph-signal", opacity: .68, "stroke-width": 2, "stroke-dashoffset": index * 17,
      });
      dot(hubControl, hub, 18, { fill: color, "fill-opacity": .13, stroke: color, "stroke-opacity": .40, class: "focus-ring" });
      dot(hubControl, hub, 10.4, { fill: color, opacity: .88 });
      dot(hubControl, hub, 6, { fill: "#ebfff5", opacity: .31 });
    } else {
      dot(hubControl, hub, 8, { fill: "#10232b", stroke: color, class: "focus-ring" });
      dot(hubControl, hub, 3, { fill: color });
    }
    const label = polar(angle, atlas ? 258 : 187);
    text(hubControl, name.toUpperCase(), label.x, label.y + 3, color, atlas ? 10.5 : 10);
    if (atlas) {
      line(group, polar(angle, 79), polar(angle, 326), color, { opacity: .10 });
    }
    const visible = records.slice(0, 100);
    if (selection?.category === name && !visible.some((row) => row.id === selection.id)) {
      visible[visible.length - 1] = selection;
    }
    visible.forEach((record, row) => {
      const scatter = atlas
        ? (row % 7 - 3) * .056 + Math.sin(Math.floor(row / 7) * .41 + index) * .06
        : (rand() - .5) * .56;
      const radius = atlas
        ? 132 + Math.floor(row / 7) * Math.min(10, 73 / Math.max(1, Math.ceil(visible.length / 7) - 1))
        : 157 + rand() * 114 + Math.sin(index * 3) * 11;
      const point = polar(angle + scatter, radius);
      if (!atlas && row % 2 === 0) line(group, hub, point, color, { opacity: .12 });
      const bright = Boolean(record.created) || row % 8 === 0;
      drawRecord(group, record, point, color, bright ? 2.7 : 1.6, bright ? .93 : .36 + rand() * .28);
    });
  }

  function drawCenter(atlas) {
    const zero = { x: 0, y: 0 };
    const center = graphControl(world, atlas ? "Вернуться в командный центр" : "Открыть атлас памяти",
      () => setMode(atlas ? "dashboard" : "atlas"));
    if (atlas) {
      dot(center, zero, 47, { fill: "#09151e", stroke: "#51cbb7", "stroke-width": 1.6, class: "focus-ring" });
      dot(center, zero, 42, { fill: "none", stroke: "#214d4d" });
      svg("use", {
        href: "#core-mark", x: -18, y: -18, width: 36, height: 36,
        fill: "none", stroke: "#c5e9e9",
      }, center);
      text(center, "ЯДРО ЛИЧНОСТИ", 0, 65, "#b0c7ca", 10);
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
    drawOrbits(atlas);
    relationLayer = svg("g", { "aria-hidden": "true" }, world);
    const groups = svg("g", {}, world);
    const records = allRecords();
    categories.forEach((category, index) => {
      drawCluster(groups, category, index, records.filter((row) => row.category === category.name), atlas);
    });
    drawCenter(atlas);
    updateGraphSelection();
    applyCamera();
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
      line(relationLayer, a, b, "#5ed7c6", { opacity: active ? .8 : .24, "stroke-width": active ? 2 : 1 });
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
      const entry = control(row.title, "", () => selectRecord(row));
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

  function selectRecord(record) {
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
    if (chat) setPresentation(false);
    workspace.dataset.mode = mode;
    ui("dashboard-button").setAttribute("aria-pressed", String(mode === "dashboard"));
    ui("atlas-button").setAttribute("aria-pressed", String(atlas));
    ui("chat-button").setAttribute("aria-pressed", String(chat));
    ui("inspector").hidden = chat;
    ui("chat-panel").hidden = !chat;
    const atlasRecords = ui("atlas-records");
    if (atlas) atlasRecords.append(recordSection);
    else recordHome.insertBefore(recordSection, recordHome.querySelector(".chronicle"));
    atlasRecords.hidden = !atlas;
    if (changed) ui("inspector").scrollTop = 0;
    ui("zoom-tools").hidden = !atlas;
    ui("stage-subtitle").textContent = atlas ? "Детальная карта памяти" : "Когнитивное ядро";
    ui("graph-hint").textContent = atlas ? "Колесо — масштаб · Перетаскивание — обзор" : "Нажмите на ядро, чтобы открыть атлас";
    resetCamera();
    drawGraph();
    if (focusPanel) {
      if (!ui("prompt").disabled) ui("prompt").focus({ preventScroll: true });
      if (window.matchMedia("(max-width: 900px)").matches) ui("chat-panel").scrollIntoView({ block: "nearest" });
    }
  }

  ui("dashboard-button").addEventListener("click", () => setMode("dashboard"));
  ui("atlas-button").addEventListener("click", () => setMode("atlas"));
  ui("chat-button").addEventListener("click", () => setMode("chat", true));
  ui("presentation-button").addEventListener("click", () => {
    const show = !document.body.classList.contains("presentation");
    if (show && mode === "chat") setMode("dashboard");
    setPresentation(show);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !ui("settings").open) setPresentation(false);
  });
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
    if (!pointer || !graph.hasPointerCapture(event.pointerId)) return;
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
