 
// Если открыто через сервер — используем относительный путь, иначе localhost
const API_BASE = location.protocol === "file:" ? "http://localhost:10000" : "";

// Безопасное экранирование HTML для fallback-путей
function _esc(str) {
  return String(str)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// Toast-уведомление (используется из разных мест)
function showToast(msg, duration = 2200) {
  let t = document.getElementById("_appToast");
  if (!t) {
    t = document.createElement("div");
    t.id = "_appToast";
    t.className = "toast";
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add("toast--visible");
  clearTimeout(t._tid);
  t._tid = setTimeout(() => t.classList.remove("toast--visible"), duration);
}
window.showToast = showToast;

const CLASSES = [
  "Pneumonia", "Pleural Effusion", "Cardiomegaly", "Atelectasis",
  "Infiltration", "Consolidation", "Pneumothorax", "Nodule",
  "Mass", "Fibrosis", "Emphysema", "Pleural Thickening",
  "Calcification", "Fracture",
];

// --- State ---
let detections = [];
let currentImageData = null; // base64 PNG после конвертации
let activeController = null;  // прерывание детектора/LLM по «Новый осмотр»

// --- Image upload ---
const imageInput = document.getElementById("imageInput");
const canvas = document.getElementById("xrayCanvas");
const ctx = canvas.getContext("2d");
const uploadZone = document.getElementById("uploadZone");
const uploadStatus = document.getElementById("uploadStatus");
const canvasTopbar = document.getElementById("canvasTopbar");
const newExamBtn = document.getElementById("newExamBtn");

imageInput.addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (file) handleFile(file);
});

uploadZone.addEventListener("dragover", (e) => { e.preventDefault(); });
uploadZone.addEventListener("drop", (e) => {
  e.preventDefault();
  const file = e.dataTransfer.files[0];
  if (file) handleFile(file);
});

const MAX_UPLOAD_MB = 50;

async function handleFile(file) {
  if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
    setUploadStatus(`Файл слишком большой: ${(file.size / 1024 / 1024).toFixed(1)} MB (макс. ${MAX_UPLOAD_MB} MB)`, "error");
    return;
  }
  const ext = file.name.split(".").pop().toLowerCase();
  setUploadStatus("Загружаю...", "loading");

  if (ext === "dcm" || ext === "dicom") {
    // DICOM: конвертируем на сервере
    const form = new FormData();
    form.append("file", file);
    try {
      const resp = await fetch(`${API_BASE}/upload-image`, { method: "POST", body: form });
      if (!resp.ok) {
        const err = await resp.json();
        throw new Error(err.detail || "Ошибка сервера");
      }
      const data = await resp.json();
      currentImageData = "data:image/png;base64," + data.png_base64;
      setUploadStatus(`${file.name} → PNG (${(data.size_bytes / 1024).toFixed(0)} KB)`, "ok");
      loadImageFromDataUrl(currentImageData);
    } catch (err) {
      setUploadStatus("Ошибка: " + err.message, "error");
    }
  } else {
    // PNG/JPEG: читаем напрямую в браузере
    const reader = new FileReader();
    reader.onload = (e) => {
      currentImageData = e.target.result;
      setUploadStatus(file.name, "ok");
      loadImageFromDataUrl(currentImageData);
    };
    reader.readAsDataURL(file);
  }
}

function setUploadStatus(msg, state) {
  uploadStatus.textContent = msg;
  uploadStatus.className = "upload-status " + (state || "");
}

function loadImageFromDataUrl(dataUrl) {
  const img = new Image();
  img.onload = () => {
    canvas.width = img.width;
    canvas.height = img.height;
    canvas.style.display = "block";
    ctx.drawImage(img, 0, 0);
    drawBboxes();
    uploadZone.classList.add("hidden");
    canvasTopbar.classList.remove("hidden");
    window._currentImageData = currentImageData;
  };
  img.src = dataUrl;
}

function resetExam() {
  // Прерываем активные запросы детектора/LLM
  if (activeController) { activeController.abort(); activeController = null; }
  spinner.classList.add("hidden");
  generateBtn.disabled = false;

  currentImageData = null;
  canvas.style.display = "none";
  canvas.classList.remove("canvas-loaded");
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  uploadZone.classList.remove("hidden");
  canvasTopbar.classList.add("hidden");
  setUploadStatus("", "");
  window._currentImageData = null;

  detections = [];
  renderDetections();

  const reportText = document.getElementById("reportText");
  const reportEmpty = document.getElementById("reportEmpty");
  reportText?.classList.add("hidden");
  if (reportText) reportText.innerHTML = "";
  reportEmpty?.classList.remove("hidden");
  document.getElementById("copyBtn")?.classList.add("hidden");
  document.getElementById("editBtn")?.classList.add("hidden");
  document.getElementById("refinedBadge")?.classList.add("hidden");
  document.getElementById("draftBlock")?.classList.add("hidden");
  document.getElementById("evaluationBlock")?.classList.add("hidden");
  document.getElementById("neighborsBlock")?.classList.add("hidden");
  document.getElementById("saveNotice")?.classList.add("hidden");
  document.getElementById("editNotice")?.classList.add("hidden");
  lastOriginalReport = "";
  lastPathologies = [];
}

newExamBtn.addEventListener("click", () => {
  const hasState = currentImageData || document.getElementById("reportText")?.innerText?.trim();
  if (!hasState || confirm("Начать новый осмотр? Текущий снимок и заключение будут удалены.")) {
    resetExam();
  }
});

// --- BBox overlay (кэшируем изображение чтобы не декодировать base64 при каждом вызове) ---
let _bboxImg = null;
let _bboxSrc = null;

function drawBboxes() {
  if (!canvas.width || !currentImageData) return;
  const render = (img) => {
    ctx.drawImage(img, 0, 0);
    const colors = ["#ff6b6b", "#5bc8f5", "#f5c542", "#7be87b", "#e87be8", "#f5a25d"];
    detections.forEach((d, i) => {
      if (!d.bbox || d.bbox.length !== 4) return;
      // bbox может быть нормализованным [0-1] или пиксельным — определяем по значению
      const raw = d.bbox;
      const norm = raw[2] <= 1.0 && raw[3] <= 1.0;
      const x1 = norm ? raw[0] * canvas.width  : raw[0];
      const y1 = norm ? raw[1] * canvas.height : raw[1];
      const x2 = norm ? raw[2] * canvas.width  : raw[2];
      const y2 = norm ? raw[3] * canvas.height : raw[3];
      ctx.strokeStyle = colors[i % colors.length];
      ctx.lineWidth = Math.max(2, canvas.width / 400);
      ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
      ctx.fillStyle = colors[i % colors.length];
      ctx.font = `bold ${Math.max(14, canvas.width / 50)}px sans-serif`;
      ctx.fillText(`${d.class_name}`, x1 + 4, y1 + 20);
    });
  };
  if (_bboxSrc === currentImageData && _bboxImg) {
    render(_bboxImg);
    return;
  }
  const img = new Image();
  img.onload = () => { _bboxImg = img; _bboxSrc = currentImageData; render(img); };
  img.src = currentImageData;
}

// --- Detections editor ---
// [DESIGN] Ручное добавление патологий убрано: список формирует только детектор.
const detectionsList = document.getElementById("detectionsList");

function renderDetections() {
  detectionsList.innerHTML = "";
  detections.forEach((d, idx) => {
    const row = document.createElement("div");
    row.className = "detection-row";

    // [DESIGN] Обёртки полей — сетка колонок в style.css
    const nameField = document.createElement("div");
    nameField.className = "detection-field detection-field--name";

    const sel = document.createElement("select");
    sel.className = "detection-select";
    sel.setAttribute("aria-label", "Патология");
    CLASSES.forEach((cls) => {
      const opt = document.createElement("option");
      opt.value = cls;
      opt.textContent = cls;
      if (cls === d.class_name) opt.selected = true;
      sel.appendChild(opt);
    });
    sel.addEventListener("change", () => {
      detections[idx].class_name = sel.value;
    });
    nameField.appendChild(sel);

    // [DESIGN] Уверенность нигде не показываем — пустая ячейка для сохранения сетки
    const confField = document.createElement("div");
    confField.className = "detection-field detection-field--conf";

    const actionField = document.createElement("div");
    actionField.className = "detection-field detection-field--action";

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "remove-btn";
    removeBtn.setAttribute("aria-label", "Удалить патологию");
    removeBtn.textContent = "×";
    removeBtn.addEventListener("click", () => {
      detections.splice(idx, 1);
      renderDetections();
      drawBboxes();
    });
    actionField.appendChild(removeBtn);

    row.appendChild(nameField);
    row.appendChild(confField);
    row.appendChild(actionField);
    detectionsList.appendChild(row);
  });

  drawBboxes();
}

renderDetections();

// --- Generate report ---
const generateBtn = document.getElementById("generateBtn");
const spinner = document.getElementById("spinner");
const reportText = document.getElementById("reportText");
const evaluationBlock = document.getElementById("evaluationBlock");
const evaluationContent = document.getElementById("evaluationContent");
// [DESIGN] Блок похожих случаев вынесен вниз страницы (neighborsBlock)
const neighborsBlock = document.getElementById("neighborsBlock");
const neighborsContent = document.getElementById("neighborsContent");
const evaluateCheck = document.getElementById("evaluateCheck");
const refineCheck = document.getElementById("refineCheck");
const refinedBadge = document.getElementById("refinedBadge");
const draftBlock = document.getElementById("draftBlock");
const draftText = document.getElementById("draftText");
const editBtn = document.getElementById("editBtn");
const editNotice = document.getElementById("editNotice");
const saveNotice = document.getElementById("saveNotice");

let lastOriginalReport = "";
let lastPathologies = [];

generateBtn.addEventListener("click", async () => {
  generateBtn.disabled = true;
  spinner.classList.remove("hidden");

  // Новый запрос — свежий контроллер прерывания (детектор + LLM)
  activeController = new AbortController();
  const signal = activeController.signal;

  // Гейт: пропускаем дальше только фронтальную рентгенограмму ОГК
  if (currentImageData) {
    try {
      setUploadStatus("Проверка снимка…", "loading");
      const gblob = await (await fetch(currentImageData)).blob();
      const gform = new FormData();
      gform.append("file", gblob, "image.png");
      const gr = await fetch(`${API_BASE}/gate`, { method: "POST", body: gform, signal });
      if (gr.ok) {
        const g = await gr.json();
        if (g.available && !g.is_xray) {
          spinner.classList.add("hidden");
          generateBtn.disabled = false;
          setUploadStatus("На снимке не флюорография грудной клетки — загрузите фронтальную рентгенограмму ОГК", "error");
          showToast("⚠️ Это не рентгенограмма грудной клетки. Загрузите другой снимок.", 4500);
          return;
        }
      }
    } catch (e) {
      if (e.name === "AbortError") { spinner.classList.add("hidden"); generateBtn.disabled = false; return; }
      // Гейт недоступен — не блокируем пайплайн
    }
  }

  // Если есть снимок — сначала вызываем детектор
  if (currentImageData) {
    try {
      setUploadStatus("Запуск детектора…", "loading");
      const blob = await (await fetch(currentImageData)).blob();
      const form = new FormData();
      form.append("file", blob, "image.png");
      const dr = await fetch(`${API_BASE}/detect`, { method: "POST", body: form, signal });
      if (dr.ok) {
        const found = await dr.json();
        if (found.length) {
          detections = found;
          renderDetections();
          setUploadStatus(`Обнаружено патологий: ${found.length}`, "ok");
        } else {
          setUploadStatus("Детектор не обнаружил патологий на снимке", "ok");
        }
      }
    } catch (e) {
      if (e.name === "AbortError") { spinner.classList.add("hidden"); generateBtn.disabled = false; return; }
      setUploadStatus("Детектор недоступен — используются текущие метки", "error");
    }
  }

  if (signal.aborted) { spinner.classList.add("hidden"); generateBtn.disabled = false; return; }

  if (!currentImageData) {
    generateBtn.disabled = false;
    spinner.classList.add("hidden");
    setUploadStatus("Сначала загрузите снимок", "error");
    return;
  }

  if (!detections.length) {
    generateBtn.disabled = false;
    spinner.classList.add("hidden");
    setUploadStatus("Детектор не обнаружил патологий на снимке", "error");
    return;
  }
  reportText.textContent = "";
  reportText.contentEditable = "false";
  editBtn.classList.add("hidden");
  editNotice.classList.add("hidden");
  saveNotice.classList.add("hidden");
  evaluationBlock.classList.add("hidden");
  neighborsBlock.classList.add("hidden");
  draftBlock.classList.add("hidden");
  refinedBadge.classList.add("hidden");
  // [DESIGN] Уведомляем слой оформления о начале генерации
  window.ReportDesign?.onReportLoading?.();

  try {
    const resp = await fetch(`${API_BASE}/report`, {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        detections: detections.map((d) => ({
          class_name: d.class_name,
          confidence: d.confidence,
          bbox: d.bbox,
        })),
        evaluate: false,
        refine: refineCheck.checked,
        img_w: canvas.width || null,
        img_h: canvas.height || null,
      }),
    });

    if (!resp.ok) {
      const err = await resp.json();
      throw new Error(err.detail || "Ошибка сервера");
    }

    const data = await resp.json();
    lastOriginalReport = data.report;
    lastPathologies = detections.map((d) => d.class_name);
    renderReport(data.report);
    editBtn.classList.remove("hidden");

    if (data.refined) {
      refinedBadge.classList.remove("hidden");
      if (data.draft) {
        // [DESIGN] Черновик форматируется в scriptdesign.js
        if (window.ReportDesign?.renderDraft) {
          window.ReportDesign.renderDraft(data.draft);
        } else {
          draftText.innerHTML = _esc(data.draft).replace(/\n/g, "<br>");
          draftBlock.classList.remove("hidden");
        }
      }
    }
    if (data.evaluation) renderEvaluation(data.evaluation);
    if (data.retrieved_cases?.length) renderRetrieved(data.retrieved_cases);
    // [DESIGN] Показать кнопку копирования после успешной генерации
    window.ReportDesign?.onReportReady?.();
  } catch (err) {
    if (err.name === "AbortError") {
      // Прервано кнопкой «Новый осмотр» — молча выходим
    } else {
      reportText.textContent = `Ошибка: ${err.message}`;
      window.ReportDesign?.onReportError?.(err.message);
    }
  } finally {
    generateBtn.disabled = false;
    spinner.classList.add("hidden");
  }
});

// [DESIGN] Отображение отчёта делегируется scriptdesign.js (fallback — простой текст)
function renderReport(text) {
  if (window.ReportDesign?.renderReport) {
    window.ReportDesign.renderReport(text);
    return;
  }
  reportText.classList.remove("hidden");
  reportText.innerHTML = _esc(text).replace(/\n/g, "<br>");
}

// [DESIGN] Блок оценки — scriptdesign.js (прогресс-бары, цвета)
function renderEvaluation(ev) {
  if (window.ReportDesign?.renderEvaluation) {
    window.ReportDesign.renderEvaluation(ev);
    return;
  }
  evaluationContent.textContent = JSON.stringify(ev);
  evaluationBlock.classList.remove("hidden");
}

const SOURCE_LABELS = { indiana: "Indiana Univ.", santhosh: "ROCO v2", synthetic: "Синтетический", saved: "Сохранённый" };

// [DESIGN] Карточки похожих случаев — scriptdesign.js
function renderRetrieved(cases) {
  if (window.ReportDesign?.renderRetrieved) {
    window.ReportDesign.renderRetrieved(cases);
  } else {
    neighborsContent.textContent = cases.length + " случаев";
    neighborsBlock.classList.remove("hidden");
  }
  // Плавный скролл к блоку соседей чтобы пользователь увидел его
  requestAnimationFrame(() => {
    neighborsBlock.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });
}

// --- Edit modal ---
const editModal = document.getElementById("editModal");
const editModalBody = document.getElementById("editModalBody");
const editModalClose = document.getElementById("editModalClose");
const editSaveBtn = document.getElementById("editSaveBtn");
const attachImageCheck = document.getElementById("attachImageCheck");

let _editOriginalText = "";

editBtn.addEventListener("click", () => {
  _editOriginalText = reportText.innerText.trim();
  editModalBody.innerText = _editOriginalText;
  attachImageCheck.checked = false;
  attachImageCheck.disabled = !currentImageData;
  editSaveBtn.textContent = "Сохранить";
  editSaveBtn.disabled = false;
  editNotice.classList.add("hidden");
  editModal.classList.remove("hidden");
  document.body.style.overflow = "hidden";
  editModalBody.focus();
});

function closeEditModal(force = false) {
  if (!force) {
    const current = editModalBody.innerText.trim();
    if (current !== _editOriginalText && !confirm("Закрыть без сохранения? Изменения будут потеряны.")) return;
  }
  editModal.classList.add("hidden");
  document.body.style.overflow = "";
}

editModalClose.addEventListener("click", () => closeEditModal());
editModal.addEventListener("click", (e) => { if (e.target === editModal) closeEditModal(); });

editSaveBtn.addEventListener("click", async () => {
  const edited = editModalBody.innerText.trim();
  if (!edited) return;

  const body = {
    pathologies: lastPathologies,
    original: lastOriginalReport,
    edited,
    image_data: (attachImageCheck.checked && currentImageData) ? currentImageData : null,
  };

  editSaveBtn.disabled = true;
  editSaveBtn.textContent = "Сохраняю...";

  try {
    const resp = await fetch(`${API_BASE}/reports/save`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.detail || "Ошибка");

    editNotice.textContent = `Сохранено (ID ${data.id}) — отчёт добавлен в базу знаний`;
    editNotice.className = "save-notice ok";
    editNotice.classList.remove("hidden");
    editSaveBtn.textContent = "Сохранено";
    _editOriginalText = editModalBody.innerText.trim(); // сбросить флаг изменений
    setTimeout(() => closeEditModal(true), 1200);
  } catch (err) {
    editSaveBtn.textContent = "Ошибка — повторить";
    editSaveBtn.disabled = false;
  }
});

// --- Case modal ---
const modal = document.getElementById("caseModal");
const modalTitle = document.getElementById("modalTitle");
const modalBody = document.getElementById("modalBody");
const modalImage = document.getElementById("modalImage");
const modalClose = document.getElementById("modalClose");

async function openModal(c, num) {
  const src = SOURCE_LABELS[c.source] || c.source || "";
  modalTitle.textContent = `Случай ${num || ""} · ${src}`;
  modalBody.textContent = c.text;
  modalImage.classList.add("hidden");
  modalImage.src = "";

  // Для сохранённых отчётов — пробуем загрузить снимок
  if (c.source === "saved") {
    const idMatch = (c.report_id || "").match(/\d+$/);
    if (idMatch) {
      try {
        const resp = await fetch(`${API_BASE}/reports/${idMatch[0]}`);
        if (resp.ok) {
          const data = await resp.json();
          if (data.image_data) {
            modalImage.src = data.image_data;
            modalImage.classList.remove("hidden");
          }
          if (data.edited) modalBody.textContent = data.edited;
        }
      } catch {}
    }
  }

  modal.classList.remove("hidden");
  document.body.style.overflow = "hidden";
}

function closeModal() {
  modal.classList.add("hidden");
  document.body.style.overflow = "";
}

modalClose.addEventListener("click", closeModal);
modal.addEventListener("click", (e) => { if (e.target === modal) closeModal(); });
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { closeModal(); closeEditModal(); }
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !generateBtn.disabled) generateBtn.click();
});

// [DESIGN] Доступ к модалке случая из scriptdesign.js (карточки похожих случаев)
window.openCaseModal = openModal;
window.SOURCE_LABELS = SOURCE_LABELS;
window.CLASSES = CLASSES;

// Геттеры состояния для viewer и других модулей
window._getDetections = () => detections;
window._getCanvas = () => canvas;

// Применить отредактированные аннотации из viewer
window.applyDetections = (newDets) => {
  detections = newDets;
  renderDetections();
  drawBboxes();
};

// --- Демо-режим: ?demo в URL автоматически загружает тестовый снимок ---
if (new URLSearchParams(location.search).has("demo")) {
  (async () => {
    try {
      const resp = await fetch("/assets/demo.png");
      const blob = await resp.blob();
      const reader = new FileReader();
      reader.onload = (e) => {
        currentImageData = e.target.result;
        setUploadStatus("00013659_019.png", "ok");
        loadImageFromDataUrl(currentImageData);
      };
      reader.readAsDataURL(blob);

      detections = [
        { class_name: "Pneumothorax",    confidence: 0.78, bbox: null },
        { class_name: "Mass",            confidence: 0.65, bbox: null },
        { class_name: "Pneumonia",       confidence: 0.89, bbox: null },
      ];
      renderDetections();

      const reportText = document.getElementById("reportText");
      const reportEmpty = document.getElementById("reportEmpty");
      if (reportText && reportEmpty) {
        reportText.innerHTML =
          "<b>ОПИСАНИЕ:</b><br>На рентгенограмме грудной клетки в прямой проекции определяется " +
          "правосторонний пневмоторакс с коллапсом лёгкого до 30% объёма. В правом лёгком, " +
          "в проекции нижней доли, визуализируется округлое образование (масса) с чёткими контурами " +
          "диаметром около 3 см. В левом лёгком определяются участки повышенной плотности " +
          "инфильтративного характера, преимущественно в нижних отделах. Сердечная тень расширена " +
          "влево. Диафрагма и рёберно-диафрагмальные синусы справа прослеживаются нечётко.<br><br>" +
          "<b>ЗАКЛЮЧЕНИЕ:</b><br>Правосторонний пневмоторакс. Объёмное образование нижней доли " +
          "правого лёгкого (масса). Инфильтративные изменения нижней доли левого лёгкого — " +
          "пневмония.<br><br>" +
          "<b>РЕКОМЕНДАЦИИ:</b><br>1. Экстренная консультация торакального хирурга.<br>" +
          "2. КТ органов грудной клетки с контрастированием.<br>" +
          "3. Дренирование плевральной полости по показаниям.<br>" +
          "4. Консультация пульмонолога.<br>" +
          "5. Контрольная рентгенография через 24–48 часов.";
        reportText.classList.remove("hidden");
        reportEmpty.classList.add("hidden");
        document.getElementById("copyBtn")?.classList.remove("hidden");
        document.getElementById("editBtn")?.classList.remove("hidden");
        document.getElementById("exportPdfBtn")?.classList.remove("hidden");
      }
    } catch (err) {
      console.error("Demo load error:", err);
    }
  })();
}
