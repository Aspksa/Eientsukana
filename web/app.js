"use strict";

const byId = (id) => document.getElementById(id);
const dialog = byId("settings");
const keyInput = byId("api-key");
const modelSelect = byId("model");
const loadButton = byId("load-models");
const saveButton = byId("save-settings");
const prompt = byId("prompt");
const send = byId("send");
const reset = byId("reset-chat");
const messages = byId("messages");
const conversation = messages.parentElement;
const chatPanel = byId("chat-panel");
const emptyChat = byId("empty-chat");
const encoder = new TextEncoder();
let activeModel = "";
let history = [];
let loadingSettings = false;
let sending = false;
let focusChatAfterSettings = false;

async function api(path, body) {
  const options = body === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error("Сервер Eientsukana недоступен. Проверьте, что приложение запущено.");
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Не удалось выполнить запрос.");
  return data;
}

function feedback(id, message = "", error = false) {
  const element = byId(id);
  element.textContent = message;
  element.classList.toggle("error", error);
}

function updateChat() {
  const status = byId("connection-status");
  status.parentElement.classList.toggle("connected", Boolean(activeModel));
  status.textContent = activeModel
    ? activeModel
    : "Подключение не настроено";
  byId("connect-button").hidden = Boolean(activeModel);
  byId("settings-button").disabled = sending;
  emptyChat.querySelector("p").textContent = activeModel
    ? "Отправьте сообщение выбранной модели."
    : "Подключите Cloud.ru в настройках, чтобы отправить первое сообщение.";
  prompt.disabled = !activeModel || sending;
  send.disabled = prompt.disabled || !prompt.value.trim();
  reset.disabled = sending || !history.length;
}

function updateSettingsControls() {
  const hasModels = Boolean(modelSelect.value);
  const hasKey = Boolean(keyInput.value.trim() || activeModel);
  loadButton.disabled = loadingSettings || !hasKey;
  saveButton.disabled = loadingSettings || !hasModels || !hasKey;
  modelSelect.disabled = loadingSettings || modelSelect.options.length === 1;
  byId("close-settings").disabled = loadingSettings;
  keyInput.readOnly = loadingSettings;
}

function fillModels(models, selected = "", message = "Загрузите список моделей") {
  modelSelect.replaceChildren(new Option(message, ""));
  for (const model of models) modelSelect.add(new Option(model, model));
  modelSelect.value = models.includes(selected) ? selected : "";
  updateSettingsControls();
}

async function loadModels() {
  loadingSettings = true;
  updateSettingsControls();
  feedback("settings-feedback", "Загружаем модели…");
  try {
    const { models } = await api("/api/models", { apiKey: keyInput.value });
    fillModels(models, activeModel, models.length ? "Выберите модель" : "Нет доступных моделей");
    feedback("settings-feedback", models.length ? "" : "Проверьте доступ к моделям в Cloud.ru.", !models.length);
  } catch (error) {
    fillModels([]);
    feedback("settings-feedback", error.message, true);
  } finally {
    loadingSettings = false;
    updateSettingsControls();
  }
}

function openSettings(event) {
  focusChatAfterSettings = event.currentTarget.id === "connect-button";
  keyInput.value = "";
  keyInput.placeholder = activeModel ? "Сохранённый ключ" : "Вставьте Key Secret";
  feedback("settings-feedback");
  fillModels([]);
  dialog.showModal();
  if (activeModel) loadModels();
}

byId("settings-button").addEventListener("click", openSettings);
byId("connect-button").addEventListener("click", openSettings);
byId("close-settings").addEventListener("click", () => dialog.close());
dialog.addEventListener("cancel", (event) => {
  if (loadingSettings) event.preventDefault();
});
dialog.addEventListener("close", () => { keyInput.value = ""; });
keyInput.addEventListener("input", () => {
  fillModels([]);
  feedback("settings-feedback");
});
loadButton.addEventListener("click", loadModels);
modelSelect.addEventListener("change", updateSettingsControls);
byId("settings-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (saveButton.disabled) return;
  loadingSettings = true;
  updateSettingsControls();
  feedback("settings-feedback", "Сохраняем настройки…");
  try {
    const { model } = await api("/api/settings", { apiKey: keyInput.value, model: modelSelect.value });
    activeModel = model;
    updateChat();
    dialog.close();
    feedback("chat-feedback", "Настройки сохранены.");
    if (focusChatAfterSettings && !prompt.disabled) prompt.focus({ preventScroll: true });
  } catch (error) {
    feedback("settings-feedback", error.message, true);
  } finally {
    loadingSettings = false;
    updateSettingsControls();
  }
});

function appendMessage(role, content, model) {
  const message = document.createElement("li");
  message.className = "message " + role;
  const speaker = document.createElement("strong");
  speaker.textContent = role === "user" ? "Вы" : model;
  const text = document.createElement("p");
  text.textContent = content;
  message.append(speaker, text);
  messages.append(message);
  conversation.scrollTop = conversation.scrollHeight;
  return message;
}

function chatContext(text) {
  const next = history.slice(-30).concat({ role: "user", content: text });
  while (next.length > 1 && encoder.encode(JSON.stringify({ messages: next })).length > 128 * 1024) {
    next.splice(0, 2);
  }
  return next;
}

byId("chat-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (send.disabled) return;
  const text = prompt.value.trim();
  const model = activeModel;
  sending = true;
  prompt.value = "";
  emptyChat.hidden = true;
  const pending = appendMessage("user", text);
  feedback("chat-feedback", "Cloud.ru отвечает…");
  updateChat();
  try {
    const { reply } = await api("/api/chat", { messages: chatContext(text) });
    history.push({ role: "user", content: text }, { role: "assistant", content: reply });
    appendMessage("assistant", reply, model);
    feedback("chat-feedback");
  } catch (error) {
    pending.remove();
    prompt.value = text;
    emptyChat.hidden = Boolean(history.length);
    feedback("chat-feedback", error.message, true);
  } finally {
    sending = false;
    updateChat();
    const active = document.activeElement;
    const composer = prompt.getBoundingClientRect();
    const promptInView = composer.height > 0 && composer.top >= 0 && composer.bottom <= window.innerHeight;
    if (!dialog.open && (chatPanel.contains(active) || (active === document.body && promptInView))) {
      prompt.focus({ preventScroll: true });
    }
  }
});

prompt.addEventListener("input", updateChat);
prompt.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!send.disabled) byId("chat-form").requestSubmit();
  }
});
reset.addEventListener("click", () => {
  history = [];
  messages.replaceChildren();
  emptyChat.hidden = false;
  prompt.value = "";
  feedback("chat-feedback");
  updateChat();
  prompt.focus();
});

api("/api/settings").then(({ model }) => {
  activeModel = model;
  updateChat();
}).catch((error) => {
  updateChat();
  feedback("chat-feedback", error.message, true);
});
