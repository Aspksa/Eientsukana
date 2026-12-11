"use strict";

(() => {
  const ui = (id) => document.getElementById(id);
  const panel = ui("vk-panel");
  const editor = ui("vk-draft");
  const key = ui("vk-token");
  const keyMode = ui("vk-key-mode");
  const postList = ui("vk-posts");
  const timestamp = new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium", timeStyle: "short" });
  const number = new Intl.NumberFormat("ru-RU");
  let current = null;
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
    editor.readOnly = activeAction === "editor" || !current;
    keyMode.disabled = busy;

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
    if (updateEditor) editor.value = current.draft;
    const { snapshot, mode } = current;
    ui("vk-heading").textContent = snapshot?.name || "@" + current.slug;
    ui("vk-connection").textContent = mode === "write"
      ? "Подключено · мониторинг и публикация"
      : mode === "read" ? "Подключено · мониторинг" : "Подключите VK API для мониторинга стены.";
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
      report(channel, error.message, true);
    } finally {
      activeAction = "";
      syncControls();
    }
  }

  async function saveDraft() {
    if (editor.value.trim() === current.draft) return;
    const next = await api("/api/vk/draft", { draft: editor.value, draftId: current.draftId });
    render(next, true);
  }

  function refresh() {
    return run("monitor", "Обновление стены…", async () => {
      render(await api("/api/vk/refresh", {}));
      report("monitor");
    });
  }

  ui("vk-button").addEventListener("click", () => {
    if (current) return;
    run("connect", "Загрузка панели…", async () => {
      render(await api("/api/vk"), true);
      keyMode.value = current.mode || "read";
      keyMode.dispatchEvent(new Event("change"));
      if (current.mode) ui("vk-settings").open = false;
      report("connect");
    });
  });
  editor.addEventListener("input", syncControls);
  key.addEventListener("input", syncControls);
  keyMode.addEventListener("change", () => {
    ui("vk-key-hint").textContent = keyMode.value === "write"
      ? "Нужен пользовательский ключ с доступом wall от редактора или администратора сообщества."
      : "Используйте сервисный ключ вашего приложения VK API.";
  });

  ui("vk-connect-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run("connect", "Проверка ключа и сообщества…", async () => {
      render(await api("/api/vk/connect", { token: key.value, mode: keyMode.value }));
      key.value = "";
      report("connect", "Ключ сохранён.");
    });
  });
  ui("vk-disconnect").addEventListener("click", () => {
    run("connect", "Отключение…", async () => {
      render(await api("/api/vk/disconnect", {}));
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
      try {
        render(await api("/api/vk/publish", { draftId: current.draftId, confirmed: true }));
      } catch (error) {
        try {
          render(await api("/api/vk"));
        } catch {
          // Keep the original error and the saved draft visible when the local server is unavailable.
        }
        throw error;
      }
      report("editor", "Пост опубликован.");
    });
  });
  ui("vk-refresh").addEventListener("click", refresh);
  setInterval(() => {
    if (current?.mode && !panel.hidden && !document.hidden && ui("vk-auto").checked) refresh();
  }, 300000);

  syncControls();
})();
