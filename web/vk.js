"use strict";

(() => {
  const ui = (id) => document.getElementById(id);
  const panel = ui("vk-panel");
  const editor = ui("vk-draft");
  const key = ui("vk-token");
  const keyMode = ui("vk-key-mode");
  const postList = ui("vk-posts");
  const viewsChart = ui("vk-views-chart");
  const analysis = ui("vk-analysis");
  const groupList = ui("vk-group-list");
  const groupAddress = ui("vk-address");
  const groupSearch = ui("vk-group-search");
  const timestamp = new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium", timeStyle: "short" });
  const number = new Intl.NumberFormat("ru-RU");
  let current = null;
  let draftVersion = "";
  let activeAction = "";
  let requestedGroup = "";
  let batch = null;
  let receiving = "";
  let analysisVersion = 0;

  function element(tag, value) {
    const node = document.createElement(tag);
    node.textContent = value;
    return node;
  }

  function postUrl(id) {
    return "https://vk.ru/wall-" + current.groupId + "_" + id;
  }

  function report(channel, message = "", error = false) {
    feedback("vk-" + channel + "-feedback", message, error);
  }

  function getGroup(slug) {
    return api(slug ? "/api/vk?group=" + encodeURIComponent(slug) : "/api/vk");
  }

  function groupAction(action, body = {}) {
    return api("/api/vk/" + action, { ...body, group: current.slug });
  }

  function connectionLabel(group) {
    if (group.connectionError) return ["Ошибка", "vk-warning"];
    if (group.mode === "write") return ["Мониторинг и публикация", "vk-ok"];
    if (group.mode === "read") return ["Мониторинг", "vk-ok"];
    return ["Без ключа", ""];
  }

  function setReceiving(slug) {
    receiving = slug;
    window.dispatchEvent(new CustomEvent("eientsukana:vk-receiving", { detail: slug }));
    if (current) {
      renderGroups();
      syncControls();
    }
  }

  function shareGroups(groups) {
    current.groups = groups;
    renderGroups();
    window.dispatchEvent(new CustomEvent("eientsukana:vk-groups", { detail: groups }));
  }

  const workLabels = {
    pending: ["Проверить отправку", "vk-warning"],
    draft: ["Черновик", "vk-draft-status"],
    published: ["Есть публикации", "vk-ok"],
    empty: ["Постов в работе нет", ""],
  };

  function renderGroups() {
    const active = document.activeElement?.dataset?.group;
    const query = groupSearch.value.trim().replace(/^@/, "").toLocaleLowerCase("ru");
    const groups = current.groups.filter(({ name, slug }) =>
      slug.includes(query) || name?.toLocaleLowerCase("ru").includes(query));
    groupSearch.hidden = current.groups.length < 2;
    ui("vk-no-groups").hidden = groups.length > 0;
    const connected = current.groups.filter((group) => group.mode && !group.connectionError).length;
    ui("vk-groups-counts").textContent = "На связи " + connected + " из " + current.groups.length;
    groupList.replaceChildren();
    for (const group of groups) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.group = group.slug;
      button.setAttribute("aria-pressed", String(group.slug === current.slug));
      const title = element("strong", group.name || "@" + group.slug);
      button.append(title);
      if (group.name) {
        const address = element("span", "@" + group.slug);
        address.className = "vk-group-address";
        button.append(address);
      }
      const statuses = document.createElement("span");
      statuses.className = "vk-group-statuses";
      const connection = group.slug === receiving ? ["Получаем данные", "vk-loading"] : connectionLabel(group);
      for (const [label, tone] of [connection, workLabels[group.work]]) {
        const badge = element("span", label);
        if (tone) badge.className = tone;
        statuses.append(badge);
      }
      button.append(statuses);
      if (group.checked) button.title = "Последняя проверка: " + timestamp.format(new Date(group.checked * 1000));
      if (group.connectionError) button.title += " · " + group.connectionError;
      button.addEventListener("click", () => selectGroup(group.slug));
      item.append(button);
      groupList.append(item);
      if (active === group.slug) button.focus({ preventScroll: true });
    }
  }

  function syncControls() {
    const busy = Boolean(activeAction);
    const changed = Boolean(current && editor.value.trim() !== current.draft);
    const text = Boolean(editor.value.trim());
    const canPublish = current?.mode === "write" && text && (changed || (!current.postId && !current.sending));
    ui("vk-save").disabled = busy || !changed;
    ui("vk-copy").disabled = !text;
    ui("vk-publish").disabled = busy || !canPublish;
    ui("vk-connect").disabled = busy || !current || !key.value.trim();
    ui("vk-disconnect").disabled = busy;
    ui("vk-disconnect").hidden = !current?.mode;
    ui("vk-refresh").disabled = busy || Boolean(batch) || !current?.mode;
    ui("vk-load-reach").disabled = busy || Boolean(batch) || !current?.mode || !current?.snapshot?.posts.length;
    const batchButton = ui("vk-refresh-all");
    batchButton.disabled = batch ? batch.stop : busy || !current?.groups.some((group) => group.mode);
    batchButton.textContent = batch ? (batch.stop ? "Останавливаю…" : "Остановить") : "Обновить все";
    ui("vk-auto").disabled = !current?.mode;
    key.readOnly = busy;
    editor.readOnly = activeAction === "editor" || activeAction === "groups" || !current;
    keyMode.disabled = busy;
    ui("vk-add").disabled = busy || !current || !groupAddress.value.trim();
    ui("vk-key-button").disabled = !current;
    for (const button of groupList.querySelectorAll("button")) button.disabled = busy;

    const note = ui("vk-draft-note");
    if (current?.sending) {
      note.textContent = "Для сохранённого черновика уже был отправлен запрос. Проверьте стену ВК перед следующей попыткой.";
    } else if (current?.mode !== "write") {
      note.textContent = "Для ручной публикации скопируйте текст и откройте сообщество ВК.";
    } else {
      note.textContent = changed ? "Есть несохранённые изменения." : "";
    }
  }

  function renderViews(posts) {
    const recent = posts.filter((post) => Number.isSafeInteger(post.views) && post.views >= 0)
      .sort((a, b) => (a.date || 0) - (b.date || 0)).slice(-12);
    viewsChart.replaceChildren();
    ui("vk-views").hidden = !recent.length;
    const limit = Math.max(1, ...recent.map((post) => post.views));
    for (const post of recent) {
      const label = (post.date ? timestamp.format(new Date(post.date * 1000)) + " · " : "")
        + number.format(post.views) + " просмотров";
      const bar = document.createElement("button");
      bar.type = "button";
      bar.title = label;
      bar.setAttribute("aria-label", label);
      const line = document.createElement("span");
      line.style.setProperty("--vk-bar", Math.max(3, post.views / limit * 100) + "%");
      bar.append(line);
      bar.addEventListener("click", () => {
        const link = ui("vk-wall-post-" + post.id);
        link?.scrollIntoView({ block: "nearest" });
        link?.focus({ preventScroll: true });
      });
      viewsChart.append(bar);
    }
  }

  const metrics = { views: "Просмотры", likes: "Лайки", reach: "Охват", comments: "Комментарии", reposts: "Репосты" };
  const formattedCount = (value) => Number.isSafeInteger(value) ? number.format(value) : "нет данных";
  const formattedTime = (time) => timestamp.format(new Date(time * 1000));

  function analysisLink(post, title) {
    const link = element("a", title);
    link.className = "vk-link";
    link.href = "https://vk.ru/wall-" + post.groupId + "_" + post.id;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return link;
  }

  function postMeasurements(post) {
    const historyPanel = document.createElement("details");
    historyPanel.className = "vk-analysis-history";
    const output = document.createElement("div");
    historyPanel.append(element("summary", "История просмотров и лайков"), output);
    let loaded = false;
    historyPanel.addEventListener("toggle", async () => {
      if (!historyPanel.open || loaded) return;
      loaded = true;
      output.textContent = "Загружаю замеры…";
      try {
        const query = new URLSearchParams({ group: post.slug, post: String(post.id) });
        const { samples } = await api("/api/vk/analytics?" + query);
        output.replaceChildren(...samples.map((sample) => element("p",
          formattedTime(sample.checked) + " · Просмотры: " + formattedCount(sample.views)
          + " · Лайки: " + formattedCount(sample.likes))));
        if (!samples.length) output.textContent = "Нет сохранённых замеров.";
      } catch (error) {
        loaded = false;
        output.textContent = error.message;
      }
    });
    return historyPanel;
  }

  const labPanel = ui("vk-reach-lab");
  let labVersion = 0;
  async function loadReachLab() {
    const sequence = ++labVersion;
    if (!analysis.open || !labPanel.open || !current) return;
    const status = ui("vk-lab-status");
    const slots = ui("vk-lab-slots");
    const offset = ui("vk-lab-offset");
    slots.replaceChildren();
    if (!offset.value || !offset.validity.valid) {
      status.textContent = "Укажите часовой пояс от −12 до +14.";
      return;
    }
    const query = new URLSearchParams({
      group: current.slug, days: ui("vk-analysis-days").value,
      lab: ui("vk-lab-hours").value, offset: String(Number(offset.value) * 60),
    });
    status.textContent = "Считаю по сохранённым замерам…";
    try {
      const result = await api("/api/vk/analytics?" + query);
      if (sequence !== labVersion || !labPanel.open || !analysis.open) return;
      const available = result.buckets.filter((b) => b.subscribers.posts || b.viral.posts);
      status.textContent = (available.length ? "Медианный охват в каждом интервале." : "Подходящих замеров пока нет.")
        + " Исключено: с рекламой " + result.paidExcluded + ", без сведений о рекламе " + result.unknownExcluded + ".";
      for (const bucket of available) {
        const value = (metric) => metric.posts ? number.format(metric.median) + " (постов: " + metric.posts + ")" : "нет данных";
        slots.append(element("li", bucket.label + " · Подписчики: " + value(bucket.subscribers) + " · Вирусный: " + value(bucket.viral)));
      }
    } catch (error) {
      if (sequence === labVersion && labPanel.open && analysis.open) status.textContent = error.message;
    }
  }

  async function loadAnalysis() {
    loadReachLab();
    const request = ++analysisVersion;
    if (!analysis.open || !current) return;
    const metric = ui("vk-analysis-metric").value;
    const query = new URLSearchParams({ days: ui("vk-analysis-days").value, metric });
    if (ui("vk-analysis-scope").value === "selected") query.set("group", current.slug);
    const status = ui("vk-analysis-status");
    const leaders = ui("vk-analysis-leaders");
    const list = ui("vk-analysis-ranking");
    const groupSummary = ui("vk-analysis-groups");
    groupSummary.hidden = true;
    const groupRanking = ui("vk-analysis-group-ranking");
    groupRanking.replaceChildren();
    status.textContent = "Считаю по сохранённым данным…";
    leaders.replaceChildren();
    list.replaceChildren();
    try {
      const result = await api("/api/vk/analytics?" + query);
      if (request !== analysisVersion || !analysis.open) return;
      if (!result.posts) {
        status.textContent = "В выбранном периоде нет сохранённых постов. Обновите стену ВК.";
        return;
      }
      status.textContent = metrics[metric] + " есть для " + number.format(result.coverage[metric])
        + " из " + number.format(result.posts) + " сохранённых постов. Сравнение по последнему замеру, не за равное время после публикации.";
      for (const [field, leader] of Object.entries(result.leaders)) {
        const card = document.createElement("div");
        card.append(element("strong", metrics[field] + ": " + formattedCount(leader?.[field])));
        if (leader) {
          card.append(analysisLink(leader, leader.groupName));
        }
        leaders.append(card);
      }
      if (result.groups.length) {
        groupSummary.hidden = false;
        for (const group of result.groups) {
          groupRanking.append(element("li", group.name + ": " + number.format(group.average)
            + " · замеров по постам " + group.measured + " из " + group.posts));
        }
      }
      if (!result.top.length) {
        list.append(element("li", "ВК не вернул этот показатель для сохранённых постов."));
      }
      for (const post of result.top) {
        const item = document.createElement("li");
        const values = ["views", "likes", "reach"].map((field) => metrics[field] + " " + formattedCount(post[field]));
        if (metric === "comments" || metric === "reposts") values.push(metrics[metric] + " " + formattedCount(post[metric]));
        item.append(analysisLink(post, post.groupName + " · " + formattedTime(post.published)),
          element("p", post.excerpt || "Пост с вложениями"), element("p", values.join(" · ")));
        if (post.reachChecked) {
          item.append(element("small", "Замер охвата: " + formattedTime(post.reachChecked)));
        }
        item.append(postMeasurements(post));
        list.append(item);
      }
    } catch (error) {
      if (request === analysisVersion && analysis.open) status.textContent = error.message;
    }
  }

  function render(next, updateEditor = false) {
    current = next;
    if (updateEditor) {
      editor.value = current.draft;
      draftVersion = current.draftId;
    }
    const { snapshot, mode } = current;
    ui("vk-heading").textContent = snapshot?.name || "@" + current.slug;
    const [label, tone] = connectionLabel(current);
    ui("vk-open").href = current.url;
    ui("vk-connection").textContent = current.connectionError || label;
    ui("vk-connection").className = tone;
    ui("vk-key-storage").textContent = mode
      ? "Ключ этой группы сохранён в профиле Windows и зашифрован DPAPI."
      : "Ключ хранится в локальном профиле Windows с шифрованием DPAPI.";
    const lastPost = ui("vk-last-post");
    lastPost.hidden = !current.lastPost;
    if (current.lastPost) lastPost.href = postUrl(current.lastPost);

    postList.replaceChildren();
    renderViews(snapshot?.posts || []);
    if (snapshot) {
      const parts = ["Обновлено " + timestamp.format(new Date(snapshot.checked * 1000))];
      if (snapshot.members !== null) parts.push("Участников: " + number.format(snapshot.members));
      if (!mode || current.connectionError) parts.push("Сохранённые данные");
      ui("vk-monitor-status").textContent = parts.join(" · ");
      if (!snapshot.posts.length) postList.append(element("li", "В последнем ответе ВК нет записей сообщества."));
      for (const post of snapshot.posts) {
        const item = document.createElement("li");
        const link = element("a", post.date ? timestamp.format(new Date(post.date * 1000)) : "Открыть пост");
        link.id = "vk-wall-post-" + post.id;
        link.href = postUrl(post.id);
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        const text = element("p", post.text || "Пост с вложениями");
        const stats = [];
        for (const [field, label] of [["views", "Просмотры"], ["likes", "Нравится"], ["comments", "Комментарии"], ["reposts", "Репосты"]]) {
          if (post[field] !== null) stats.push(label + " " + number.format(post[field]));
        }
        item.append(link, text);
        if (stats.length) item.append(element("small", stats.join(" · ")));
        postList.append(item);
      }
    } else {
      ui("vk-monitor-status").textContent = "Подключите ключ, чтобы увидеть последние 20 постов сообщества.";
    }
    shareGroups(current.groups);
    syncControls();
    if (analysis.open) void loadAnalysis();
  }

  async function run(channel, pending, operation) {
    if (activeAction) return;
    activeAction = channel;
    syncControls();
    report(channel, pending);
    try {
      await operation();
    } catch (error) {
      if (current && channel !== "groups") {
        try {
          render(await getGroup(current.slug));
        } catch {
          // The last saved view remains visible when the local server is unavailable.
        }
      }
      report(channel, error.message, true);
    } finally {
      activeAction = "";
      syncControls();
      if (requestedGroup) {
        const slug = requestedGroup;
        requestedGroup = "";
        navigateVk(slug);
      }
    }
  }

  async function saveDraft() {
    if (editor.value.trim() === current.draft) return;
    const next = await groupAction("draft", { draft: editor.value, draftId: draftVersion });
    render(next, true);
  }

  function openGroup(next) {
    key.value = "";
    keyMode.value = next.mode || "read";
    keyMode.dispatchEvent(new Event("change"));
    ui("vk-settings").open = !next.mode || Boolean(next.connectionError);
    for (const channel of ["connect", "monitor", "editor", "reach"]) report(channel);
    render(next, true);
  }

  function selectGroup(slug) {
    if (slug === current.slug) return;
    run("groups", "Открываю группу…", async () => {
      await saveDraft();
      openGroup(await getGroup(slug));
      report("groups");
    });
  }

  function refresh() {
    if (batch) return;
    return run("monitor", "Обновление стены…", async () => {
      setReceiving(current.slug);
      try {
        render(await groupAction("refresh"));
        report("monitor");
      } finally {
        setReceiving("");
      }
    });
  }

  async function refreshAll() {
    if (batch) {
      batch.stop = true;
      syncControls();
      return;
    }
    const targets = current.groups.filter((group) => group.mode);
    if (!targets.length || activeAction) return;
    batch = { stop: false };
    const progress = ui("vk-batch-progress");
    const note = ui("vk-batch-note");
    ui("vk-batch-status").hidden = false;
    progress.max = targets.length;
    progress.value = 0;
    syncControls();
    let updated = 0;
    let failed = 0;
    try {
      for (const group of targets) {
        if (batch.stop) break;
        if (progress.value > 0) await new Promise((resolve) => setTimeout(resolve, 1000));
        if (batch.stop) break;
        setReceiving(group.slug);
        note.textContent = "Получаем @" + group.slug + " · " + (progress.value + 1) + " / " + targets.length;
        try {
          const next = await api("/api/vk/refresh", { group: group.slug });
          if (current.slug === next.slug && !activeAction) render(next);
          else shareGroups(next.groups);
          updated += 1;
        } catch {
          failed += 1;
          try {
            const overview = await getGroup(current.slug);
            if (current.slug === overview.slug && !activeAction) render(overview);
            else shareGroups(overview.groups);
          } catch {
            // A local server failure leaves the cached group list visible.
          }
        }
        progress.value += 1;
      }
      note.textContent = (batch.stop && progress.value < targets.length ? "Остановлено · " : "")
        + "Обновлено: " + updated + " из " + targets.length + (failed ? " · Сбоев: " + failed : "");
    } finally {
      batch = null;
      setReceiving("");
      if (analysis.open) void loadAnalysis();
    }
  }

  function navigateVk(slug = "") {
    if (activeAction) {
      if (slug) requestedGroup = slug;
      return;
    }
    if (current) {
      if (slug) selectGroup(slug);
      return;
    }
    run("groups", "Загрузка списка…", async () => {
      openGroup(await getGroup(slug));
      report("groups");
    });
  }
  window.addEventListener("eientsukana:open-vk", (event) => navigateVk(event.detail));
  ui("vk-add-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (ui("vk-add").disabled) return;
    run("groups", "Добавление группы…", async () => {
      await saveDraft();
      const next = await api("/api/vk/groups", { address: groupAddress.value });
      groupAddress.value = "";
      groupSearch.value = "";
      openGroup(next);
      report("groups");
    });
  });
  groupAddress.addEventListener("input", syncControls);
  groupSearch.addEventListener("input", renderGroups);
  ui("vk-key-button").addEventListener("click", () => {
    ui("vk-settings").open = true;
    key.focus({ preventScroll: true });
    key.scrollIntoView({ block: "nearest" });
  });
  editor.addEventListener("input", syncControls);
  key.addEventListener("input", syncControls);
  keyMode.addEventListener("change", () => {
    const writing = keyMode.value === "write";
    ui("vk-service-help").hidden = writing;
    ui("vk-user-help").hidden = !writing;
    key.setAttribute("aria-describedby", (writing ? "vk-user-hint" : "vk-service-hint") + " vk-key-storage");
  });

  ui("vk-connect-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run("connect", "Проверка ключа и сообщества…", async () => {
      render(await groupAction("connect", { token: key.value, mode: keyMode.value }));
      key.value = "";
      report("connect", "Ключ сохранён.");
    });
  });
  ui("vk-disconnect").addEventListener("click", () => {
    run("connect", "Отключение…", async () => {
      render(await groupAction("disconnect"));
      key.value = "";
      ui("vk-auto").checked = false;
      report("connect", "Сохранённый ключ удалён.");
    });
  });
  ui("vk-save").addEventListener("click", () => {
    run("editor", "Сохранение…", async () => {
      await saveDraft();
      report("editor", "Черновик сохранён.");
    });
  });
  ui("vk-copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(editor.value.trim());
      report("editor", "Текст скопирован.");
    } catch {
      editor.focus();
      editor.select();
      report("editor", "Текст выделен. Скопируйте его с клавиатуры.");
    }
  });
  ui("vk-publish").addEventListener("click", () => {
    if (!window.confirm("Опубликовать этот текст от имени сообщества @" + current.slug + "?")) return;
    run("editor", "Публикация…", async () => {
      await saveDraft();
      render(await groupAction("publish", { draftId: current.draftId, confirmed: true }));
      report("editor", "Пост опубликован.");
    });
  });
  analysis.addEventListener("toggle", loadAnalysis);
  labPanel.addEventListener("toggle", loadReachLab);
  for (const id of ["vk-lab-hours", "vk-lab-offset"]) ui(id).addEventListener("change", loadReachLab);
  for (const id of ["vk-analysis-scope", "vk-analysis-days", "vk-analysis-metric"]) {
    ui(id).addEventListener("change", loadAnalysis);
  }
  ui("vk-load-reach").addEventListener("click", () => {
    run("reach", "Запрашиваю охват у ВК…", async () => {
      const result = await groupAction("reach");
      report("reach", "Охват получен для " + result.measured + " из " + result.requested + " постов.");
      await loadAnalysis();
    });
  });
  ui("vk-refresh").addEventListener("click", refresh);
  ui("vk-refresh-all").addEventListener("click", refreshAll);
  setInterval(() => {
    const area = panel.getBoundingClientRect();
    const panelInView = area.height > 0 && area.bottom > 0 && area.top < window.innerHeight;
    if (current?.mode && panelInView && !document.hidden && ui("vk-auto").checked) refresh();
  }, 300000);

  syncControls();
  navigateVk();
})();
