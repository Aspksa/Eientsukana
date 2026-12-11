"use strict";

(() => {
  const ui = (id) => document.getElementById(id);
  const panel = ui("vk-panel");
  const editor = ui("vk-draft");
  const key = ui("vk-token");
  const keyMode = ui("vk-key-mode");
  const postList = ui("vk-posts");
  const groupList = ui("vk-group-list");
  const groupAddress = ui("vk-address");
  const groupSearch = ui("vk-group-search");
  const timestamp = new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium", timeStyle: "short" });
  const number = new Intl.NumberFormat("ru-RU");
  let current = null;
  let draftVersion = "";
  let activeAction = "";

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
      for (const [label, tone] of [connectionLabel(group), workLabels[group.work]]) {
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
    ui("vk-refresh").disabled = busy || !current?.mode;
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
    if (snapshot) {
      const parts = ["Обновлено " + timestamp.format(new Date(snapshot.checked * 1000))];
      if (snapshot.members !== null) parts.push("Участников: " + number.format(snapshot.members));
      if (!mode) parts.push("Сохранённые данные");
      ui("vk-monitor-status").textContent = parts.join(" · ");
      if (!snapshot.posts.length) postList.append(element("li", "В последнем ответе ВК нет записей сообщества."));
      for (const post of snapshot.posts) {
        const item = document.createElement("li");
        const link = element("a", post.date ? timestamp.format(new Date(post.date * 1000)) : "Открыть пост");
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
    renderGroups();
    syncControls();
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
    for (const channel of ["connect", "monitor", "editor"]) report(channel);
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
    return run("monitor", "Обновление стены…", async () => {
      render(await groupAction("refresh"));
      report("monitor");
    });
  }

  ui("vk-button").addEventListener("click", () => {
    if (current) return;
    run("groups", "Загрузка списка…", async () => {
      openGroup(await getGroup());
      report("groups");
    });
  });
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
  ui("vk-refresh").addEventListener("click", refresh);
  setInterval(() => {
    if (current?.mode && !panel.hidden && !document.hidden && ui("vk-auto").checked) refresh();
  }, 300000);

  syncControls();
})();
