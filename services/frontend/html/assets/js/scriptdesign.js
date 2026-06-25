 
/**
 * scriptdesign.js — слой оформления и интерактивности
 *
 * Зачем отдельный файл:
 *   Основная логика (API, детекции, сохранение) остаётся в app.js.
 *   Здесь только визуал отчётов, кликабельность и анимации (светлая тема).
 *
 * Подключается ПОСЛЕ app.js — использует window.openCaseModal и window.SOURCE_LABELS.
 */
(function () {
  "use strict";

  // [DESIGN] Описания патологий для тултипов
  const PATHOLOGY_TOOLTIPS = {
    "Pneumonia": "Воспаление лёгочной ткани, чаще инфекционной природы",
    "Pleural Effusion": "Скопление жидкости в плевральной полости",
    "Cardiomegaly": "Увеличение размеров сердца (поперечник >15 см)",
    "Atelectasis": "Спадение доли или сегмента лёгкого",
    "Infiltration": "Уплотнение ткани без чёткого ограничения",
    "Consolidation": "Уплотнение паренхимы с замещением воздуха",
    "Pneumothorax": "Скопление воздуха в плевральной полости",
    "Nodule": "Округлое образование до 3 см",
    "Mass": "Округлое образование более 3 см",
    "Fibrosis": "Замещение ткани соединительной",
    "Pleural Thickening": "Утолщение листков плевры",
    "Emphysema": "Повышенная воздушность лёгочной ткани",
    "Calcification": "Отложение солей кальция",
    "Fracture": "Перелом рёберных или других костных структур",
  };

  // [DESIGN] Конфигурация секций отчёта — иконка, подпись и CSS-класс для карточки
  const REPORT_SECTIONS = [
    { key: "ОПИСАНИЕ:", type: "description", icon: '<svg width="13" height="13" viewBox="0 0 13 13" fill="none"><circle cx="5.5" cy="5.5" r="3.5" stroke="currentColor" stroke-width="1.4"/><path d="M8.5 8.5l2.5 2.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>', label: "Описание" },
    { key: "ЗАКЛЮЧЕНИЕ:", type: "conclusion", icon: '<svg width="13" height="13" viewBox="0 0 13 13" fill="none"><rect x="2" y="1" width="9" height="11" rx="1.5" stroke="currentColor" stroke-width="1.4"/><path d="M4 4.5h5M4 7h5M4 9.5h3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>', label: "Заключение" },
    { key: "РЕКОМЕНДАЦИИ:", type: "recommendations", icon: '<svg width="13" height="13" viewBox="0 0 13 13" fill="none"><path d="M2.5 6.5l2.5 2.5 5-5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>', label: "Рекомендации" },
  ];

  // [DESIGN] Подписи критериев оценки качества
  const EVAL_LABELS = {
    accuracy: "Соответствие",
    completeness: "Полнота",
    style: "Стиль",
    recommendations: "Рекомендации",
  };

  // [DESIGN] CSS-классы бейджей источника (Indiana, ROCO и т.д.)
  const SOURCE_CLASS = {
    indiana: "source-indiana",
    santhosh: "source-santhosh",
    synthetic: "source-synthetic",
    saved: "source-saved",
  };

  // [DESIGN] Ссылки на элементы DOM, которые оформляем или делаем кликабельными
  const reportText = document.getElementById("reportText");
  const reportEmpty = document.getElementById("reportEmpty");
  const copyBtn = document.getElementById("copyBtn");
  const draftBlock = document.getElementById("draftBlock");
  const draftText = document.getElementById("draftText");
  const draftToggle = document.getElementById("draftToggle");
  const draftCollapse = document.getElementById("draftCollapse");
  const evaluationBlock = document.getElementById("evaluationBlock");
  const evaluationContent = document.getElementById("evaluationContent");
  const evaluationToggle = document.getElementById("evaluationToggle");
  const evaluationCollapse = document.getElementById("evaluationCollapse");
  const neighborsBlock = document.getElementById("neighborsBlock");
  const neighborsContent = document.getElementById("neighborsContent");
  const uploadZone = document.getElementById("uploadZone");
  const uploadLinkBtn = document.getElementById("uploadLinkBtn");
  const imageInput = document.getElementById("imageInput");
  const xrayCanvas = document.getElementById("xrayCanvas");
  const caseModal = document.getElementById("caseModal");
  const editModal = document.getElementById("editModal");

  // [DESIGN] Вспомогательные функции форматирования

  /** Экранирование HTML — защита при вставке текста отчёта в разметку */
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /** Плавное появление элемента (добавляет CSS-класс анимации) */
  function reveal(el) {
    if (!el) return;
    el.classList.remove("hidden");
    el.classList.add("fade-in");
    requestAnimationFrame(() => el.classList.add("fade-in-visible"));
  }

  /** Разбивает текст отчёта на секции по заголовкам ОПИСАНИЕ / ЗАКЛЮЧЕНИЕ / РЕКОМЕНДАЦИИ */
  function parseReportSections(text) {
    const normalized = text
      .replace(/\*\*(ОПИСАНИЕ:|ЗАКЛЮЧЕНИЕ:|РЕКОМЕНДАЦИИ:)\*\*/g, "$1")
      .trim();

    const headerPattern = /(ОПИСАНИЕ:|ЗАКЛЮЧЕНИЕ:|РЕКОМЕНДАЦИИ:)/g;
    const parts = normalized.split(headerPattern).filter(Boolean);

    const sections = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i].trim();
      const meta = REPORT_SECTIONS.find((s) => s.key === part || s.key.replace(":", "") === part.replace(":", ""));
      if (meta && i + 1 < parts.length) {
        sections.push({ ...meta, body: parts[i + 1].trim() });
        i++;
      }
    }

    // Если заголовков нет — показываем весь текст одним блоком
    if (!sections.length) {
      sections.push({
        key: "",
        type: "plain",
        icon: '<svg width="13" height="13" viewBox="0 0 13 13" fill="none"><rect x="2" y="1" width="9" height="11" rx="1.5" stroke="currentColor" stroke-width="1.4"/><path d="M4 4.5h5M4 7h5M4 9.5h3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
        label: "Заключение",
        body: normalized,
      });
    }
    return sections;
  }

  /**
   * Форматирует тело секции.
   * Для рекомендаций — маркированный список, если строки начинаются с -, • или нумерации.
   */
  function formatSectionBody(body, type) {
    const trimmed = body.trim();
    if (!trimmed) return '<p class="report-paragraph report-muted">—</p>';

    if (type === "recommendations") {
      const lines = trimmed.split("\n").map((l) => l.trim()).filter(Boolean);
      const listLike = lines.some((l) => /^([-•*]|\d+[.)])\s/.test(l));
      if (listLike && lines.length > 0) {
        const items = lines.map((l) =>
          l.replace(/^[-•*]\s*/, "").replace(/^\d+[.)]\s*/, "").trim()
        ).filter(Boolean);
        return (
          '<ul class="report-list">' +
          items.map((item) => `<li>${escapeHtml(item)}</li>`).join("") +
          "</ul>"
        );
      }
    }

    const paragraphs = trimmed.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    if (paragraphs.length > 1) {
      return paragraphs
        .map((p) => `<p class="report-paragraph">${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
        .join("");
    }
    return `<p class="report-paragraph">${escapeHtml(trimmed).replace(/\n/g, "<br>")}</p>`;
  }

  /** Собирает HTML карточек секций отчёта */
  function buildReportHtml(text) {
    const sections = parseReportSections(text);
    return sections
      .map(
        (sec) => `
        <article class="report-section report-section--${sec.type}" tabindex="0" role="region" aria-label="${sec.label}">
          <header class="report-section-header">
            <span class="report-section-icon" aria-hidden="true">${sec.icon}</span>
            <span class="report-section-title">${sec.label}</span>
          </header>
          <div class="report-section-body">
            ${formatSectionBody(sec.body, sec.type)}
          </div>
        </article>`
      )
      .join("");
  }

  /** Цвет общей оценки: зелёный ≥4, жёлтый ≥3, иначе красный */
  function scoreLevel(score) {
    const n = parseFloat(score);
    if (isNaN(n)) return "neutral";
    if (n >= 4) return "good";
    if (n >= 3) return "medium";
    return "low";
  }

  /** HTML полоски прогресса для критерия оценки (1–5) */
  function buildScoreBar(label, score) {
    const num = parseFloat(score);
    const valid = !isNaN(num);
    const pct = valid ? Math.min(100, (num / 5) * 100) : 0;
    const level = valid ? scoreLevel(num) : "neutral";
    const display = valid ? `${num}/5` : "–";

    return `
      <div class="score-bar-item">
        <div class="score-bar-header">
          <span class="score-bar-label">${escapeHtml(label)}</span>
          <span class="score-bar-value score-bar-value--${level}">${display}</span>
        </div>
        <div class="score-bar-track" role="meter" aria-valuenow="${valid ? num : 0}" aria-valuemin="0" aria-valuemax="5">
          <div class="score-bar-fill score-bar-fill--${level}" style="width:${pct}%"></div>
        </div>
      </div>`;
  }

  // [DESIGN] Публичный API — вызывается из app.js через window.ReportDesign
  const ReportDesign = {
    _timerInterval: null,

    /** [DESIGN] Начало генерации: скрыть пустое состояние, запустить таймер */
    onReportLoading() {
      reportEmpty?.classList.add("hidden");
      reportText?.classList.add("hidden");
      copyBtn?.classList.add("hidden");
      // Таймер в спиннере
      const spinnerText = document.querySelector("#spinner span");
      if (spinnerText) {
        let secs = 0;
        clearInterval(this._timerInterval);
        this._timerInterval = setInterval(() => {
          secs++;
          const steps = secs < 5 ? "Ищу похожие случаи…"
            : secs < 15 ? "Генерирую текст…"
            : secs < 40 ? "Ожидаю ответа модели…"
            : "Ещё немного…";
          spinnerText.textContent = `${steps} (${secs}с)`;
        }, 1000);
      }
    },

    /** [DESIGN] Успех: показать кнопку «Копировать», остановить таймер */
    onReportReady() {
      copyBtn?.classList.remove("hidden");
      clearInterval(this._timerInterval);
      const spinnerText = document.querySelector("#spinner span");
      if (spinnerText) spinnerText.textContent = "Генерирую заключение…";
    },

    /** [DESIGN] Ошибка API: красный блок вместо карточек */
    onReportError(message) {
      clearInterval(this._timerInterval);
      const spinnerText = document.querySelector("#spinner span");
      if (spinnerText) spinnerText.textContent = "Генерирую заключение…";
      reportEmpty?.classList.add("hidden");
      if (reportText) {
        reportText.classList.remove("hidden");
        reportText.classList.add("report-error");
        reportText.textContent = `Ошибка: ${message}`;
      }
      copyBtn?.classList.add("hidden");
    },

    /** [DESIGN] Отчёт секциями-карточками с анимацией появления */
    renderReport(text) {
      if (!reportText) return;
      reportText.classList.remove("report-error");
      reportText.innerHTML = buildReportHtml(text);
      reportEmpty?.classList.add("hidden");
      reveal(reportText);
      ReportDesign._bindReportSectionClicks();
    },

    /** [DESIGN] Черновик — тот же формат, свёрнут по умолчанию */
    renderDraft(text) {
      if (!draftText || !draftBlock) return;
      draftText.innerHTML = buildReportHtml(text);
      draftText.classList.add("draft-formatted");
      draftCollapse?.classList.add("collapsed");
      draftToggle?.setAttribute("aria-expanded", "false");
      reveal(draftBlock);
    },

    /** [DESIGN] Оценка: прогресс-бары, цветная общая оценка, достоинства/недостатки */
    renderEvaluation(ev) {
      if (!evaluationContent || !evaluationBlock) return;

      if (ev.error) {
        evaluationContent.innerHTML = `<p class="eval-error">${escapeHtml(ev.error)}</p>`;
        reveal(evaluationBlock);
        return;
      }

      const overall = ev.overall ?? "–";
      const level = scoreLevel(overall);

      let html = `
        <div class="overall-score-card overall-score-card--${level}">
          <span class="overall-score-label">Общая оценка</span>
          <span class="overall-score-value">${escapeHtml(String(overall))}<span class="overall-score-max"> / 5</span></span>
        </div>
        <div class="score-bars">`;

      for (const [key, label] of Object.entries(EVAL_LABELS)) {
        html += buildScoreBar(label, ev.criteria?.[key]);
      }
      html += "</div>";

      if (ev.strengths) {
        html += `
          <div class="eval-block eval-block--strengths">
            <span class="eval-block-icon" aria-hidden="true">✓</span>
            <div>
              <strong>Достоинства</strong>
              <p>${escapeHtml(ev.strengths)}</p>
            </div>
          </div>`;
      }
      if (ev.weaknesses) {
        html += `
          <div class="eval-block eval-block--weaknesses">
            <span class="eval-block-icon" aria-hidden="true">✗</span>
            <div>
              <strong>Недостатки</strong>
              <p>${escapeHtml(ev.weaknesses)}</p>
            </div>
          </div>`;
      }

      evaluationContent.innerHTML = html;
      evaluationCollapse?.classList.remove("collapsed");
      evaluationToggle?.setAttribute("aria-expanded", "true");
      reveal(evaluationBlock);
    },

    /** [DESIGN] Карточки похожих случаев: превью, бейдж, клик и Enter/Space */
    renderRetrieved(cases) {
      if (!neighborsContent || !neighborsBlock) return;

      const labels = window.SOURCE_LABELS || {};
      neighborsContent.innerHTML = "";

      cases.forEach((c, i) => {
        const item = document.createElement("article");
        item.className = "case-item";
        item.setAttribute("role", "button");
        item.setAttribute("tabindex", "0");
        item.setAttribute("aria-label", `Открыть случай ${i + 1}`);

        const srcKey = c.source || "";
        const srcLabel = labels[srcKey] || srcKey || "Неизвестный";
        const srcClass = SOURCE_CLASS[srcKey] || "source-default";

        item.innerHTML = `
          <div class="case-header">
            <span class="case-number">Случай ${i + 1}</span>
            <span class="case-source-badge ${srcClass}">${escapeHtml(srcLabel)}</span>
          </div>
          <div class="case-text case-text-preview">${escapeHtml(c.text || "")}</div>
          <span class="case-hint">Нажмите для просмотра →</span>`;

        const open = () => window.openCaseModal?.(c, i + 1);

        item.addEventListener("click", open);
        item.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            open();
          }
        });

        neighborsContent.appendChild(item);
      });

      reveal(neighborsBlock);
      // Скролл к секции соседей чтобы пользователь не пропустил
      requestAnimationFrame(() => {
        neighborsBlock.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    },

    /** [DESIGN] Клик по секции отчёта — подсветка активной карточки */
    _bindReportSectionClicks() {
      reportText?.querySelectorAll(".report-section").forEach((section) => {
        section.addEventListener("click", () => {
          reportText.querySelectorAll(".report-section--active").forEach((s) =>
            s.classList.remove("report-section--active")
          );
          section.classList.add("report-section--active");
        });
      });
    },
  };

  // [DESIGN] Кликабельность зоны загрузки и визуал canvas

  /** Клик по всей зоне загрузки + drag-over класс + тень снимка */
  function setupUploadZone() {
    uploadLinkBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      imageInput?.click();
    });

    uploadZone?.addEventListener("click", () => imageInput?.click());

    // Визуальный drag-over через CSS-класс (вместо inline style в app.js)
    uploadZone?.addEventListener("dragover", (e) => {
      e.preventDefault();
      uploadZone.classList.add("upload-zone--dragover");
    });
    uploadZone?.addEventListener("dragleave", () => {
      uploadZone.classList.remove("upload-zone--dragover");
    });
    uploadZone?.addEventListener("drop", () => {
      uploadZone.classList.remove("upload-zone--dragover");
    });

    // [DESIGN] Тень на canvas после загрузки снимка
    const observer = new MutationObserver(() => {
      if (xrayCanvas?.style.display === "block") {
        xrayCanvas.classList.add("canvas-loaded");
      } else {
        xrayCanvas.classList.remove("canvas-loaded");
      }
    });
    if (xrayCanvas) {
      observer.observe(xrayCanvas, { attributes: true, attributeFilter: ["style"] });
    }
  }

  // [DESIGN] Копирование текста заключения в буфер обмена
  function setupCopyButton() {
    copyBtn?.addEventListener("click", async () => {
      const text = reportText?.innerText?.trim();
      if (!text) return;

      try {
        await navigator.clipboard.writeText(text);
        const prev = copyBtn.textContent;
        copyBtn.textContent = "Скопировано ✓";
        copyBtn.classList.add("copy-btn--success");
        setTimeout(() => {
          copyBtn.textContent = prev;
          copyBtn.classList.remove("copy-btn--success");
        }, 2000);
      } catch {
        copyBtn.textContent = "Ошибка копирования";
        setTimeout(() => { copyBtn.textContent = "Копировать"; }, 2000);
      }
    });
  }

  // [DESIGN] Сворачивание черновика и блока оценки по клику на заголовок
  function setupCollapsibles() {
    draftToggle?.addEventListener("click", () => {
      const collapsed = draftCollapse?.classList.toggle("collapsed");
      draftToggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
    });

    evaluationToggle?.addEventListener("click", () => {
      const collapsed = evaluationCollapse?.classList.toggle("collapsed");
      evaluationToggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
    });
  }

  // ─── Анимация появления модальных окон ──────────────────────────────────────
  // [DESIGN] При открытии модалки добавляем класс modal-animate-in для CSS-анимации

  function setupModalAnimations() {
    [caseModal, editModal].forEach((overlay) => {
      if (!overlay) return;
      const observer = new MutationObserver(() => {
        const modal = overlay.querySelector(".modal-animate");
        if (!overlay.classList.contains("hidden") && modal) {
          modal.classList.remove("modal-animate-in");
          requestAnimationFrame(() => modal.classList.add("modal-animate-in"));
        }
      });
      observer.observe(overlay, { attributes: true, attributeFilter: ["class"] });
    });
  }

  // [DESIGN] Подсветка строк патологий (строки создаёт app.js)
  function setupDetectionRows() {
    const list = document.getElementById("detectionsList");
    list?.addEventListener("mouseover", (e) => {
      const row = e.target.closest(".detection-row");
      if (row) row.classList.add("detection-row--hover");
    });
    list?.addEventListener("mouseout", (e) => {
      const row = e.target.closest(".detection-row");
      if (row) row.classList.remove("detection-row--hover");
    });
  }

  // ─── Тултипы патологий ──────────────────────────────────────────────────────
  function setupTooltips() {
    const list = document.getElementById("detectionsList");
    if (!list) return;
    // Делегирование: при рендере строк тултип добавляется через data-атрибут
    // Здесь вешаем глобальный наблюдатель за изменениями списка
    const observer = new MutationObserver(() => {
      list.querySelectorAll(".detection-select").forEach((sel) => {
        if (sel.dataset.tooltipBound) return;
        sel.dataset.tooltipBound = "1";
        const updateTooltip = () => {
          const tip = PATHOLOGY_TOOLTIPS[sel.value] || "";
          sel.title = tip;
          const wrap = sel.closest(".detection-field");
          if (wrap) wrap.setAttribute("data-tooltip", tip);
        };
        updateTooltip();
        sel.addEventListener("change", updateTooltip);
      });
    });
    observer.observe(list, { childList: true, subtree: true });
  }

  // ─── PDF export ─────────────────────────────────────────────────────────────
  function setupPdfExport() {
    const btn = document.getElementById("exportPdfBtn");
    if (!btn) return;

    // [DESIGN] Снимок с разметкой в печать: canvas → img, видимый только при печати
    function preparePrintImage() {
      const canvas = document.getElementById("xrayCanvas");
      const panel = document.querySelector(".result-panel");
      if (!canvas || !canvas.width || !panel) return;
      let img = document.getElementById("printXray");
      if (!img) {
        img = document.createElement("img");
        img.id = "printXray";
        img.alt = "Рентгенограмма с разметкой";
        panel.appendChild(img);   // под заключением
        const st = document.createElement("style");
        st.textContent =
          "#printXray{display:none}" +
          "@media print{#printXray{display:block!important;max-width:100%;margin:16px auto 0;border:1px solid #e2e8f0;border-radius:6px;break-before:auto}}";
        document.head.appendChild(st);
      }
      try { img.src = canvas.toDataURL("image/png"); } catch (e) {}
    }

    btn.addEventListener("click", () => {
      preparePrintImage();
      window.print();
    });
    // Показываем кнопку вместе с copyBtn
    const origReady = ReportDesign.onReportReady.bind(ReportDesign);
    ReportDesign.onReportReady = function () {
      origReady();
      btn.classList.remove("hidden");
    };
    const origLoading = ReportDesign.onReportLoading.bind(ReportDesign);
    ReportDesign.onReportLoading = function () {
      origLoading();
      btn.classList.add("hidden");
    };
  }

  // ─── Fullscreen viewer ───────────────────────────────────────────────────────
  function setupViewer() {
    const viewerModal     = document.getElementById("viewerModal");
    const viewerCanvas    = document.getElementById("viewerCanvas");
    const viewerWrap      = document.getElementById("viewerCanvasWrap");
    const viewerClose     = document.getElementById("viewerClose");
    const viewerEditToggle= document.getElementById("viewerEditToggle");
    const viewerEditPanel = document.getElementById("viewerEditPanel");
    const viewerZoomLabel = document.getElementById("viewerZoomLabel");
    const viewerResetZoom = document.getElementById("viewerResetZoom");
    const vepList    = document.getElementById("vepList");
    const vepDrawBtn = document.getElementById("vepDrawBtn");
    const vepSaveBtn = document.getElementById("vepSaveBtn");
    const openBtn    = document.getElementById("openViewerBtn");

    if (!viewerModal || !viewerCanvas) return;
    const vctx = viewerCanvas.getContext("2d");

    // Запрет правой кнопки на canvas
    viewerCanvas.addEventListener("contextmenu", (e) => e.preventDefault());

    // Состояние
    const vs = {
      zoom: 1, panX: 0, panY: 0,
      fitScale: 1, baseOffX: 0, baseOffY: 0,
      img: null,
      editMode: false, selectedIdx: -1,
      editDets: [],
      drawMode: false, isDrawing: false,
      drawStart: null, drawRect: null,
    };

    const COLORS = ["#ff6b6b","#5bc8f5","#f5c542","#7be87b","#e87be8","#f5a25d"];

    // Преобразование: событие мыши → координаты canvas-пикселей
    // (учитывает разницу CSS-размер / canvas-атрибут)
    function evToCanvas(e) {
      const r = viewerCanvas.getBoundingClientRect();
      const sx = viewerCanvas.width  / r.width;
      const sy = viewerCanvas.height / r.height;
      return {
        x: (e.clientX - r.left) * sx,
        y: (e.clientY - r.top)  * sy,
      };
    }

    function offsets() {
      return {
        offX:  vs.baseOffX + vs.panX,
        offY:  vs.baseOffY + vs.panY,
        scale: vs.fitScale * vs.zoom,
      };
    }

    function canvasToImg(cx, cy) {
      const { offX, offY, scale } = offsets();
      return { x: (cx - offX) / scale, y: (cy - offY) / scale };
    }

    // Ограничивает panX/panY так чтобы хотя бы часть изображения была видна
    function clampPan() {
      if (!vs.img) return;
      const W = viewerCanvas.width, H = viewerCanvas.height;
      const iw = vs.img.width  * vs.fitScale * vs.zoom;
      const ih = vs.img.height * vs.fitScale * vs.zoom;
      const margin = 60; // минимум px изображения должно оставаться в кадре
      const minX = margin - vs.baseOffX - iw;
      const maxX = W - margin - vs.baseOffX;
      const minY = margin - vs.baseOffY - ih;
      const maxY = H - margin - vs.baseOffY;
      vs.panX = Math.min(maxX, Math.max(minX, vs.panX));
      vs.panY = Math.min(maxY, Math.max(minY, vs.panY));
    }

    function render() {
      if (!vs.img) return;
      const W = viewerCanvas.width, H = viewerCanvas.height;
      vctx.clearRect(0, 0, W, H);
      vctx.fillStyle = "#0a1628";
      vctx.fillRect(0, 0, W, H);

      const { offX, offY, scale } = offsets();
      // Рисуем изображение строго с сохранением пропорций
      vctx.drawImage(
        vs.img,
        offX, offY,
        vs.img.width  * scale,
        vs.img.height * scale,
      );

      const dets = vs.editMode ? vs.editDets : (window._getDetections?.() || []);
      dets.forEach((d, i) => {
        if (!d.bbox?.length) return;
        let [x1, y1, x2, y2] = d.bbox;
        // bbox от детектора нормализован [0-1]; нарисованный вручную — в пикселях изображения
        if (x2 <= 1.0 && y2 <= 1.0) {
          x1 *= vs.img.width;  x2 *= vs.img.width;
          y1 *= vs.img.height; y2 *= vs.img.height;
        }
        const sx1 = offX + x1 * scale, sy1 = offY + y1 * scale;
        const sw  = (x2 - x1) * scale, sh  = (y2 - y1) * scale;
        const isSel = vs.editMode && vs.selectedIdx === i;
        const color = COLORS[i % COLORS.length];

        if (isSel) {
          vctx.fillStyle = "rgba(255,255,255,0.10)";
          vctx.fillRect(sx1, sy1, sw, sh);
        }
        vctx.strokeStyle = isSel ? "#ffffff" : color;
        vctx.lineWidth   = isSel ? 3 : 2;
        vctx.strokeRect(sx1, sy1, sw, sh);

        // В режиме редактирования — только класс, без уверенности
        const label = d.class_name;
        const fs = Math.max(11, Math.min(14, scale * 12));
        vctx.font = `600 ${fs}px 'Segoe UI', sans-serif`;
        const lw = vctx.measureText(label).width;
        vctx.fillStyle = (isSel ? "#ffffff" : color) + "cc";
        vctx.fillRect(sx1, sy1 - fs - 6, lw + 10, fs + 8);
        vctx.fillStyle = "#fff";
        vctx.fillText(label, sx1 + 5, sy1 - 5);
      });

      // Текущий рисуемый bbox
      if (vs.drawRect) {
        const { x, y, w, h } = vs.drawRect;
        const { offX: ox, offY: oy, scale: sc } = offsets();
        vctx.save();
        vctx.strokeStyle = "#ffffff";
        vctx.lineWidth = 2;
        vctx.setLineDash([7, 4]);
        vctx.strokeRect(ox + x * sc, oy + y * sc, w * sc, h * sc);
        vctx.restore();
      }

      if (viewerZoomLabel) viewerZoomLabel.textContent = Math.round(vs.zoom * 100) + "%";
    }

    function initCanvas() {
      // Размер canvas = точный CSS-размер враппера (без растяжения)
      const W = viewerWrap.offsetWidth;
      const H = viewerWrap.offsetHeight;
      if (!W || !H) return false;
      viewerCanvas.width  = W;
      viewerCanvas.height = H;
      viewerCanvas.style.width  = W + "px";
      viewerCanvas.style.height = H + "px";
      return true;
    }

    function setupFit() {
      if (!vs.img) return;
      const W = viewerCanvas.width, H = viewerCanvas.height;
      vs.fitScale = Math.min(W / vs.img.width, H / vs.img.height);
      vs.baseOffX = (W - vs.img.width  * vs.fitScale) / 2;
      vs.baseOffY = (H - vs.img.height * vs.fitScale) / 2;
    }

    function openViewer() {
      if (!window._currentImageData) return;
      vs.zoom = 1; vs.panX = 0; vs.panY = 0;
      vs.editMode = false; vs.selectedIdx = -1;
      vs.drawMode = false; vs.drawRect = null;
      vs.editDets = JSON.parse(JSON.stringify(window._getDetections?.() || []));
      viewerEditPanel.classList.add("hidden");
      viewerEditToggle.textContent = "Редактировать";
      viewerEditToggle.classList.remove("veb--active");

      viewerModal.classList.remove("hidden");
      document.body.style.overflow = "hidden";
      viewerActive = true;

      // Сначала делаем modal видимым, потом размеры canvas
      requestAnimationFrame(() => {
        viewerModal.querySelector(".viewer")?.classList.add("viewer--in");
        initCanvas();
        const img = new Image();
        img.onload = () => {
          vs.img = img;
          setupFit();
          render();
        };
        img.src = window._currentImageData;
      });
    }

    function closeViewer() {
      viewerActive = false;
      viewerModal.classList.add("hidden");
      viewerModal.querySelector(".viewer")?.classList.remove("viewer--in");
      document.body.style.overflow = "";
    }

    // Zoom к курсору мыши
    viewerWrap.addEventListener("wheel", (e) => {
      e.preventDefault();
      const { x: mx, y: my } = evToCanvas(e);
      const factor  = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      const newZoom = Math.min(12, Math.max(0.25, vs.zoom * factor));
      const { offX, offY, scale } = offsets();
      // Точка под курсором в координатах изображения
      const imgX = (mx - offX) / scale;
      const imgY = (my - offY) / scale;
      // После zoom та же точка должна остаться под курсором
      const ns = vs.fitScale * newZoom;
      vs.panX  = mx - imgX * ns - vs.baseOffX;
      vs.panY  = my - imgY * ns - vs.baseOffY;
      vs.zoom  = newZoom;
      clampPan();
      render();
    }, { passive: false });

    // Флаг активности viewer — глобальные обработчики проверяют его
    let viewerActive = false;

    // Pan + draw
    let drag = null;

    viewerCanvas.addEventListener("mousedown", (e) => {
      e.preventDefault();
      if (vs.drawMode && e.button === 0) {
        const { x: _ex, y: _ey } = evToCanvas(e);
        const pt = canvasToImg(_ex, _ey);
        vs.isDrawing = true;
        vs.drawStart = pt;
        vs.drawRect  = { x: pt.x, y: pt.y, w: 0, h: 0 };
        return;
      }
      if (e.button === 0 || e.button === 1) {
        drag = { x: e.clientX, y: e.clientY, px: vs.panX, py: vs.panY };
        viewerWrap.style.cursor = "grabbing";
      }
    });

    window.addEventListener("mousemove", (e) => {
      if (!viewerActive) return;
      if (vs.isDrawing && vs.drawStart) {
        const { x: cx, y: cy } = evToCanvas(e);
        const pt = canvasToImg(cx, cy);
        vs.drawRect = {
          x: Math.min(vs.drawStart.x, pt.x),
          y: Math.min(vs.drawStart.y, pt.y),
          w: Math.abs(pt.x - vs.drawStart.x),
          h: Math.abs(pt.y - vs.drawStart.y),
        };
        render();
        return;
      }
      if (drag) {
        vs.panX = drag.px + (e.clientX - drag.x);
        vs.panY = drag.py + (e.clientY - drag.y);
        clampPan();
        render();
      }
    });

    window.addEventListener("mouseup", (e) => {
      if (!viewerActive) return;
      if (vs.isDrawing) {
        const { x, y, w, h } = vs.drawRect || {};
        if (w > 3 && h > 3) {
          vs.editDets.push({
            class_name: (window.CLASSES || ["Pneumonia"])[0],
            confidence: 0.9,
            bbox: [x, y, x + w, y + h],
          });
          vs.selectedIdx = vs.editDets.length - 1;
          renderEditPanel();
        }
        vs.isDrawing = false;
        vs.drawRect  = null;
        vs.drawMode  = false;
        if (vepDrawBtn) vepDrawBtn.textContent = "+ Нарисовать bbox";
        viewerWrap.style.cursor = "default";
        render();
        return;
      }
      if (drag) {
        drag = null;
        viewerWrap.style.cursor = "default";
      }
    });

    function renderEditPanel() {
      if (!vepList) return;
      vepList.innerHTML = "";
      vs.editDets.forEach((d, i) => {
        const isSel = vs.selectedIdx === i;
        const item  = document.createElement("div");
        item.className = "vep-item" + (isSel ? " vep-item--sel" : "");

        // Индикатор выбора — кликабельная полоска слева
        const indicator = document.createElement("button");
        indicator.className = "vep-indicator";
        indicator.title = "Выбрать";
        indicator.addEventListener("click", () => {
          vs.selectedIdx = i;
          renderEditPanel();
          render();
        });

        const sel = document.createElement("select");
        sel.className = "vep-select";
        (window.CLASSES || []).forEach((cls) => {
          const o = document.createElement("option");
          o.value = cls; o.textContent = cls;
          if (cls === d.class_name) o.selected = true;
          sel.appendChild(o);
        });
        sel.addEventListener("change", () => {
          vs.editDets[i].class_name = sel.value;
          render();
        });

        const del = document.createElement("button");
        del.className = "vep-del";
        del.textContent = "×";
        del.title = "Удалить";
        del.addEventListener("click", () => {
          vs.editDets.splice(i, 1);
          if (vs.selectedIdx >= vs.editDets.length) vs.selectedIdx = -1;
          renderEditPanel();
          render();
        });

        item.append(indicator, sel, del);
        vepList.appendChild(item);
      });
    }

    viewerEditToggle?.addEventListener("click", () => {
      vs.editMode = !vs.editMode;
      vs.selectedIdx = -1; vs.drawMode = false;
      if (vs.editMode) {
        vs.editDets = JSON.parse(JSON.stringify(window._getDetections?.() || []));
        viewerEditPanel.classList.remove("hidden");
        viewerEditToggle.classList.add("veb--active");
        viewerEditToggle.textContent = "Просмотр";
        renderEditPanel();
      } else {
        viewerEditPanel.classList.add("hidden");
        viewerEditToggle.classList.remove("veb--active");
        viewerEditToggle.textContent = "Редактировать";
      }
      render();
    });

    vepDrawBtn?.addEventListener("click", () => {
      vs.drawMode = !vs.drawMode;
      viewerWrap.style.cursor = vs.drawMode ? "crosshair" : "default";
      vepDrawBtn.textContent = vs.drawMode ? "Рисую… (отмена)" : "+ Нарисовать bbox";
    });

    vepSaveBtn?.addEventListener("click", () => {
      window.applyDetections?.(vs.editDets);
      closeViewer();
      window.showToast?.("Аннотации обновлены");
    });

    viewerResetZoom?.addEventListener("click", () => {
      vs.zoom = 1; vs.panX = 0; vs.panY = 0;
      render();
    });

    viewerClose?.addEventListener("click", closeViewer);
    viewerModal?.addEventListener("click", (e) => { if (e.target === viewerModal) closeViewer(); });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !viewerModal.classList.contains("hidden")) closeViewer();
    });

    openBtn?.addEventListener("click", openViewer);

    // Клик по основному снимку — открывает viewer
    xrayCanvas?.addEventListener("click", () => {
      if (xrayCanvas.style.display !== "none") openViewer();
    });
    if (xrayCanvas) xrayCanvas.style.cursor = "zoom-in";

    window.openViewer = openViewer;
  }

  // ─── Лёгкие анимации появления ─────────────────────────────────────────────
  function setupPageAnimations() {
    // Stagger появления панелей при загрузке
    document.querySelectorAll(".panel").forEach((el, i) => {
      el.style.opacity = "0";
      el.style.transform = "translateY(12px)";
      el.style.transition = `opacity .4s ease ${i * 0.08}s, transform .4s ease ${i * 0.08}s`;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        el.style.opacity = "1";
        el.style.transform = "translateY(0)";
      }));
    });
  }

  // ─── Инициализация ──────────────────────────────────────────────────────────

  // [DESIGN] Запуск всех обработчиков оформления при загрузке страницы
  function init() {
    setupUploadZone();       // клик/drag по зоне загрузки, тень canvas
    setupCopyButton();       // копирование отчёта
    setupCollapsibles();     // сворачивание черновика и оценки
    setupModalAnimations();  // плавное появление модалок
    setupDetectionRows();    // hover строк патологий
    setupTooltips();         // тултипы патологий
    setupViewer();           // fullscreen viewer с zoom/pan и редактором bbox
    setupPdfExport();        // экспорт в PDF
    setupPageAnimations();   // стартовая анимация
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.ReportDesign = ReportDesign;
})();
