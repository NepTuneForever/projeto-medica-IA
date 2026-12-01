const API_BASE_URL = "https://conf-net-calling-refused.trycloudflare.com";

const API_ENDPOINT = `${API_BASE_URL}/api/chat`;
const MAX_HISTORY_MESSAGES = 12;

const elements = {
  conversation: document.querySelector("#conversation"),
  chatPanel: document.querySelector(".chat-panel"),
  form: document.querySelector("#chatForm"),
  input: document.querySelector("#messageInput"),
  sendButton: document.querySelector("#sendButton"),
  micButton: document.querySelector("#micButton"),
  stopMicButton: document.querySelector("#stopMicButton"),
  voiceStatus: document.querySelector("#voiceStatus"),
  voiceStatusText: document.querySelector("#voiceStatusText"),
  characterCount: document.querySelector("#characterCount"),
  connectionPill: document.querySelector("#connectionPill"),
  connectionText: document.querySelector("#connectionText"),
  textSizeButton: document.querySelector("#textSizeButton"),
  clearChatButton: document.querySelector("#clearChatButton"),
  toastRegion: document.querySelector("#toastRegion"),
};

const state = {
  history: [],
  sending: false,
  listening: false,
  recognition: null,
  activeUtterance: null,
  largeText: false,
};

const ICONS = {
  speaker: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 8v4h3l4 3V5L6 8H3ZM13 7a4 4 0 0 1 0 6M15 4a8 8 0 0 1 0 12"/></svg>',
  file: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 2.8h6l4 4V17H5zM11 2.8v4h4M7.5 11h5M7.5 14h5"/></svg>',
};

function getCurrentTime() {
  return new Intl.DateTimeFormat("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date());
}

function showToast(message, type = "normal", duration = 4200) {
  const toast = document.createElement("div");
  toast.className = `toast${type === "warning" ? " warning" : ""}`;
  toast.textContent = message;
  elements.toastRegion.append(toast);
  window.setTimeout(() => toast.remove(), duration);
}

function setConnection(status, label) {
  elements.connectionPill.classList.remove("connected", "disconnected");
  if (status === "connected") elements.connectionPill.classList.add("connected");
  if (status === "disconnected") elements.connectionPill.classList.add("disconnected");
  elements.connectionText.textContent = label;
}

async function checkBackend() {
  try {
    const response = await fetch("/api/health", {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
    });
    if (response.ok) {
      setConnection("connected", "Serviço conectado");
      return;
    }
  } catch (_) {
  }
  setConnection("", "Pronto para conversar");
}

function scrollConversationToBottom() {
  requestAnimationFrame(() => {
    elements.conversation.scrollTop = elements.conversation.scrollHeight;
  });
}

function createMessage({ role, text, sources = [], error = false, speakable = true }) {
  const isUser = role === "user";
  const row = document.createElement("article");
  row.className = `message-row ${isUser ? "user-row" : "assistant-row"}${error ? " message-error" : ""}`;

  if (!isUser) {
    const avatar = document.createElement("div");
    avatar.className = "message-avatar";
    avatar.setAttribute("aria-hidden", "true");
    avatar.textContent = "C";
    row.append(avatar);
  }

  const content = document.createElement("div");
  content.className = "message-content";

  const meta = document.createElement("div");
  meta.className = "message-meta";
  const name = document.createElement("strong");
  name.textContent = isUser ? "Você" : "Cuida";
  const time = document.createElement("time");
  time.textContent = getCurrentTime();
  meta.append(name, time);

  const bubble = document.createElement("div");
  bubble.className = `message-bubble ${isUser ? "user-bubble" : "assistant-bubble"}`;
  appendParagraphs(bubble, text);

  content.append(meta, bubble);

  if (!isUser && sources.length) {
    const sourceList = document.createElement("div");
    sourceList.className = "sources";
    for (const source of sources) {
      const chip = document.createElement("span");
      chip.className = "source-chip";
      chip.innerHTML = ICONS.file;
      const label = document.createElement("span");
      label.textContent = typeof source === "string" ? source : (source.title || source.name || "Documento consultado");
      chip.append(label);
      sourceList.append(chip);
    }
    content.append(sourceList);
  }

  if (!isUser && speakable && text.trim()) {
    const actions = document.createElement("div");
    actions.className = "message-actions";
    const listen = document.createElement("button");
    listen.type = "button";
    listen.className = "listen-button";
    listen.innerHTML = `${ICONS.speaker}<span>Ouvir resposta</span>`;
    listen.addEventListener("click", () => speakText(text));
    actions.append(listen);
    content.append(actions);
  }

  row.append(content);
  elements.conversation.append(row);
  scrollConversationToBottom();
  return row;
}

function appendParagraphs(container, text) {
  const normalized = String(text ?? "").trim();
  const paragraphs = normalized.split(/\n{2,}/).filter(Boolean);
  if (!paragraphs.length) {
    const paragraph = document.createElement("p");
    paragraph.textContent = "Não foi possível exibir esta mensagem.";
    container.append(paragraph);
    return;
  }
  for (const paragraphText of paragraphs) {
    const paragraph = document.createElement("p");
    paragraph.textContent = paragraphText.replace(/\n/g, " ");
    container.append(paragraph);
  }
}

function addTypingIndicator() {
  const row = document.createElement("article");
  row.className = "message-row assistant-row";
  row.dataset.typing = "true";
  const avatar = document.createElement("div");
  avatar.className = "message-avatar";
  avatar.textContent = "C";
  avatar.setAttribute("aria-hidden", "true");
  const content = document.createElement("div");
  content.className = "message-content";
  const meta = document.createElement("div");
  meta.className = "message-meta";
  const name = document.createElement("strong");
  name.textContent = "Cuida";
  const time = document.createElement("time");
  time.textContent = "respondendo";
  meta.append(name, time);
  const bubble = document.createElement("div");
  bubble.className = "message-bubble assistant-bubble";
  bubble.setAttribute("aria-label", "A assistente está escrevendo");
  bubble.innerHTML = '<span class="typing-indicator"><span></span><span></span><span></span></span>';
  content.append(meta, bubble);
  row.append(avatar, content);
  elements.conversation.append(row);
  scrollConversationToBottom();
  return row;
}

function setSending(sending) {
  state.sending = sending;
  elements.sendButton.disabled = sending;
  elements.input.disabled = sending;
  elements.micButton.disabled = sending || !state.recognition;
  elements.sendButton.querySelector("span").textContent = sending ? "Enviando" : "Enviar";
}

function normalizeAssistantResponse(data) {
  const reply = data?.reply
    ?? data?.response
    ?? data?.answer
    ?? data?.message?.content
    ?? data?.data?.reply;
  if (typeof reply !== "string" || !reply.trim()) {
    throw new Error("O servidor respondeu, mas não enviou o campo 'reply'.");
  }
  const rawSources = data?.sources ?? data?.citations ?? data?.data?.sources ?? [];
  return {
    reply: reply.trim(),
    sources: Array.isArray(rawSources) ? rawSources : [],
  };
}

async function sendMessage(rawText) {
  const message = String(rawText ?? "").trim();
  if (!message || state.sending) return;
  if (message.length > 1200) {
    showToast("A mensagem é muito longa. Divida a pergunta em partes.", "warning");
    return;
  }

  stopSpeaking();
  createMessage({ role: "user", text: message, speakable: false });
  elements.input.value = "";
  updateComposerSize();
  elements.input.focus();

  const historyForRequest = state.history.slice(-MAX_HISTORY_MESSAGES);
  state.history.push({ role: "user", content: message });
  setSending(true);
  const typingRow = addTypingIndicator();

  try {
    const response = await fetch(API_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ message, history: historyForRequest }),
      signal: AbortSignal.timeout(90000),
    });

    let data;
    const contentType = response.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      data = await response.json();
    } else {
      const bodyText = await response.text();
      throw new Error(bodyText || `Resposta inesperada do servidor (${response.status}).`);
    }

    if (!response.ok) {
      throw new Error(data?.error || data?.message || `O servidor retornou erro ${response.status}.`);
    }

    const result = normalizeAssistantResponse(data);
    typingRow.remove();
    createMessage({ role: "assistant", text: result.reply, sources: result.sources });
    state.history.push({ role: "assistant", content: result.reply });
    state.history = state.history.slice(-MAX_HISTORY_MESSAGES);
    setConnection("connected", "Serviço conectado");
  } catch (error) {
    typingRow.remove();
    const messageText = getFriendlyError(error);
    createMessage({
      role: "assistant",
      text: messageText,
      error: true,
      speakable: false,
    });
    state.history.pop();
    setConnection("disconnected", "Sem conexão com o serviço");
    showToast("Não foi possível obter uma resposta do assistente.", "warning");
  } finally {
    setSending(false);
    updateCharacterCount();
    scrollConversationToBottom();
  }
}

function getFriendlyError(error) {
  if (error?.name === "TimeoutError" || error?.name === "AbortError") {
    return "A resposta está demorando mais que o esperado. Confira sua conexão e tente novamente.";
  }
  if (error instanceof TypeError) {
    return "Não consegui me conectar ao serviço agora. Verifique se o servidor está ligado e tente novamente.";
  }
  const detail = String(error?.message || "");
  if (detail.includes("Failed to fetch") || detail.includes("NetworkError")) {
    return "Não consegui me conectar ao serviço agora. Verifique se o servidor está ligado e tente novamente.";
  }
  return "Não consegui concluir essa resposta agora. Tente novamente em alguns instantes.";
}

function updateCharacterCount() {
  elements.characterCount.textContent = `${elements.input.value.length}/1200`;
}

function updateComposerSize() {
  elements.input.style.height = "auto";
  elements.input.style.height = `${Math.min(elements.input.scrollHeight, 130)}px`;
  updateCharacterCount();
}

function speakText(text) {
  if (!("speechSynthesis" in window) || !("SpeechSynthesisUtterance" in window)) {
    showToast("A leitura em voz alta não está disponível neste navegador.", "warning");
    return;
  }
  stopSpeaking();
  const utterance = new SpeechSynthesisUtterance(String(text));
  utterance.lang = "pt-BR";
  utterance.rate = 0.9;
  utterance.pitch = 1;
  utterance.onend = () => { state.activeUtterance = null; };
  utterance.onerror = () => { state.activeUtterance = null; };
  state.activeUtterance = utterance;
  window.speechSynthesis.speak(utterance);
}

function stopSpeaking() {
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  state.activeUtterance = null;
}

function setupSpeechRecognition() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    elements.micButton.disabled = true;
    elements.micButton.title = "Reconhecimento de voz não disponível neste navegador";
    elements.micButton.setAttribute("aria-label", "Reconhecimento de voz não disponível neste navegador");
    return;
  }

  const recognition = new SpeechRecognition();
  recognition.lang = "pt-BR";
  recognition.continuous = false;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;
  state.recognition = recognition;

  recognition.onstart = () => {
    state.listening = true;
    elements.micButton.classList.add("active");
    elements.micButton.setAttribute("aria-label", "Parar gravação de voz");
    elements.voiceStatus.hidden = false;
    elements.voiceStatusText.textContent = "Estou ouvindo. Pode falar.";
  };

  recognition.onresult = (event) => {
    let finalTranscript = "";
    let interimTranscript = "";
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const transcript = event.results[index][0]?.transcript || "";
      if (event.results[index].isFinal) finalTranscript += transcript;
      else interimTranscript += transcript;
    }

    if (finalTranscript.trim()) {
      const existing = elements.input.value.trim();
      elements.input.value = [existing, finalTranscript.trim()].filter(Boolean).join(" ");
      elements.input.dispatchEvent(new Event("input", { bubbles: true }));
      elements.voiceStatusText.textContent = "Texto reconhecido. Revise e toque em Enviar.";
    } else if (interimTranscript.trim()) {
      elements.voiceStatusText.textContent = `Entendi: “${interimTranscript.trim()}”`;
    }
  };

  recognition.onerror = (event) => {
    const messages = {
      "not-allowed": "Permita o acesso ao microfone nas configurações do navegador.",
      "service-not-allowed": "O navegador não permitiu usar o reconhecimento de voz.",
      "no-speech": "Não consegui identificar a fala. Tente novamente mais perto do microfone.",
      "audio-capture": "Não encontrei um microfone disponível neste dispositivo.",
      network: "O reconhecimento de voz falhou por um problema de conexão.",
    };
    if (event.error !== "aborted") showToast(messages[event.error] || "Não foi possível reconhecer sua voz.", "warning");
    stopListeningUI();
  };

  recognition.onend = () => stopListeningUI();
}

function startListening() {
  if (!state.recognition || state.sending) return;
  stopSpeaking();
  try {
    state.recognition.start();
  } catch (error) {
    if (error?.name !== "InvalidStateError") showToast("Não consegui iniciar o microfone. Tente novamente.", "warning");
  }
}

function stopListening() {
  if (state.recognition && state.listening) state.recognition.stop();
  stopListeningUI();
}

function stopListeningUI() {
  state.listening = false;
  elements.micButton.classList.remove("active");
  elements.micButton.setAttribute("aria-label", "Falar pergunta");
  elements.voiceStatus.hidden = true;
}

function resetConversation() {
  if (state.sending) {
    showToast("Aguarde a resposta atual terminar antes de iniciar outra conversa.", "warning");
    return;
  }
  stopSpeaking();
  stopListening();
  state.history = [];
  elements.conversation.replaceChildren();

  const divider = document.createElement("div");
  divider.className = "date-divider";
  const dividerLabel = document.createElement("span");
  dividerLabel.textContent = "NOVA CONVERSA";
  divider.append(dividerLabel);
  elements.conversation.append(divider);

  createMessage({
    role: "assistant",
    text: "Olá! Eu sou a Cuida. Estou aqui para ajudar você a entender melhor o marcapasso cardíaco.\n\nO que você gostaria de saber hoje?\n\nVou utilizar as informações disponibilizadas pela equipe médica. Quando eu não tiver uma orientação confirmada, vou avisar.",
  });
  elements.input.value = "";
  updateComposerSize();
  elements.input.focus();
}

// Event listeners

elements.form.addEventListener("submit", (event) => {
  event.preventDefault();
  sendMessage(elements.input.value);
});

elements.input.addEventListener("input", updateComposerSize);
elements.input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    elements.form.requestSubmit();
  }
});

elements.micButton.addEventListener("click", () => {
  if (state.listening) stopListening();
  else startListening();
});

elements.stopMicButton.addEventListener("click", stopListening);
elements.clearChatButton.addEventListener("click", resetConversation);

elements.textSizeButton.addEventListener("click", () => {
  state.largeText = !state.largeText;
  document.body.classList.toggle("large-text", state.largeText);
  elements.textSizeButton.setAttribute("aria-label", state.largeText ? "Diminuir tamanho do texto" : "Aumentar tamanho do texto");
  elements.textSizeButton.title = state.largeText ? "Diminuir tamanho do texto" : "Aumentar tamanho do texto";
  elements.textSizeButton.querySelector(".button-label").textContent = state.largeText ? "Texto normal" : "Texto maior";
});

document.querySelectorAll("[data-prompt]").forEach((button) => {
  button.addEventListener("click", () => {
    if (state.sending) return;
    elements.input.value = button.dataset.prompt || "";
    updateComposerSize();
    elements.input.focus();
    if (window.matchMedia("(max-width: 780px)").matches) {
      elements.chatPanel?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }
  });
});

elements.conversation.addEventListener("click", (event) => {
  const button = event.target.closest("[data-speak]");
  if (button) speakText(button.dataset.speak || "");
});

setupSpeechRecognition();
updateComposerSize();
checkBackend();
