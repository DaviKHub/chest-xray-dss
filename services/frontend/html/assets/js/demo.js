/* demo.js — эмуляция детектора для скриншотов */

const API_BASE = "http://localhost:10000";
const COLORS = [
  "#e74c3c","#3498db","#2ecc71","#f39c12","#9b59b6",
  "#1abc9c","#e67e22","#34495e","#e91e63","#00bcd4",
  "#8bc34a","#ff5722","#607d8b","#795548",
];

let detections = [];
let currentImageData = null;
let imgW = 0, imgH = 0;

const canvas    = document.getElementById("xrayCanvas");
const ctx       = canvas.getContext("2d");
const pathInput = document.getElementById("pathInput");
const loadBtn   = document.getElementById("loadBtn");
const statusEl  = document.getElementById("uploadStatus");
const detList   = document.getElementById("detectionsList");
const generateBtn = document.getElementById("generateBtn");
const spinner   = document.getElementById("spinner");
const reportEmpty = document.getElementById("reportEmpty");
const reportText  = document.getElementById("reportText");
const copyBtn     = document.getElementById("copyBtn");

// Парсим CSV через PapaParse, возвращаем Promise с массивом строк
function parseCSV(url) {
  return new Promise((resolve, reject) => {
    Papa.parse(url, {
      download: true,
      header: true,
      dynamicTyping: true,
      complete: r => resolve(r.data),
      error: reject,
    });
  });
}

function setStatus(msg, cls = "") {
  statusEl.textContent = msg;
  statusEl.className = "upload-status " + cls;
}

function drawBboxes(img) {
  canvas.width  = img.naturalWidth;
  canvas.height = img.naturalHeight;
  ctx.drawImage(img, 0, 0);

  detections.forEach((d, i) => {
    if (!d.bbox || d.bbox.length !== 4) return;
    const [x1, y1, x2, y2] = d.bbox;
    const color = COLORS[i % COLORS.length];
    const lw = Math.max(3, canvas.width / 300);
    ctx.strokeStyle = color;
    ctx.lineWidth   = lw;
    ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
    ctx.fillStyle = color;
    const fs = Math.max(16, canvas.width / 60);
    ctx.font = `bold ${fs}px sans-serif`;
    const label = `${d.class_name} ${Math.round(d.confidence * 100)}%`;
    const tw = ctx.measureText(label).width;
    ctx.fillRect(x1, y1 - fs - 4, tw + 8, fs + 6);
    ctx.fillStyle = "#fff";
    ctx.fillText(label, x1 + 4, y1 - 4);
  });
}

function renderDetectionsList() {
  detList.innerHTML = "";
  if (!detections.length) {
    detList.innerHTML = '<p class="upload-zone-sub" style="padding:8px">Патологии не найдены</p>';
    return;
  }
  detections.forEach((d, i) => {
    const row = document.createElement("div");
    row.className = "detection-row";
    const color = COLORS[i % COLORS.length];
    row.innerHTML = `
      <div class="detection-field detection-field--name">
        <span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${color};margin-right:6px"></span>
        ${d.class_name}
      </div>
      <div class="detection-field detection-field--conf">
        <input type="number" min="0" max="1" step="0.01" value="${d.confidence}"
               style="width:60px" readonly>
      </div>`;
    detList.appendChild(row);
  });
}

async function loadImage(filename) {
  setStatus("Загружаю снимок…");
  const url = `/dataset/images/${filename}`;
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Снимок не найден: " + url));
    img.src = url;
  });
}

async function loadDetections(imageId) {
  setStatus("Ищу аннотации в датасете…");
  // Ищем сначала в train, потом в val
  for (const csvUrl of ["/dataset/train.csv", "/dataset/val.csv"]) {
    const rows = await parseCSV(csvUrl);
    const hits = rows.filter(r => r.image_id === imageId && r.class_id >= 0);
    if (hits.length) {
      // Детерминированная confidence через хэш
      return hits.map(r => ({
        class_name: r.class_name,
        confidence: parseFloat((0.72 + ((Math.abs(hashCode(imageId + r.class_id)) % 1000) / 4000)).toFixed(2)),
        bbox: [r.x_min, r.y_min, r.x_max, r.y_max],
      }));
    }
  }
  return [];
}

function hashCode(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = Math.imul(31, h) + s.charCodeAt(i) | 0;
  return h;
}

loadBtn.addEventListener("click", async () => {
  const raw = pathInput.value.trim();
  if (!raw) { setStatus("Укажите путь к файлу", "error"); return; }

  // Вытаскиваем только имя файла
  const filename = raw.split(/[\\/]/).pop();
  const imageId  = filename.replace(/\.[^.]+$/, "");

  loadBtn.disabled = true;
  canvas.style.display = "none";
  document.getElementById("canvasTopbar").classList.add("hidden");

  try {
    const [img, dets] = await Promise.all([
      loadImage(filename),
      loadDetections(imageId),
    ]);

    imgW = img.naturalWidth;
    imgH = img.naturalHeight;
    detections = dets;
    currentImageData = `/dataset/images/${filename}`;

    canvas.style.display = "block";
    document.getElementById("canvasTopbar").classList.remove("hidden");
    document.getElementById("uploadZone").classList.add("hidden");

    drawBboxes(img);
    renderDetectionsList();

    setStatus(dets.length
      ? `Найдено ${dets.length} патологий`
      : "Патологий в датасете нет (негативный снимок)", "success");
  } catch (e) {
    setStatus(e.message, "error");
  } finally {
    loadBtn.disabled = false;
  }
});

// Генерация заключения — через существующий /report
generateBtn.addEventListener("click", async () => {
  if (!currentImageData) { alert("Сначала загрузите снимок"); return; }

  spinner.classList.remove("hidden");
  reportEmpty.classList.add("hidden");
  reportText.classList.add("hidden");

  try {
    const resp = await fetch(`${API_BASE}/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        detections: detections.map(d => ({
          class_name: d.class_name,
          confidence: d.confidence,
          bbox: d.bbox,
        })),
        img_w: imgW,
        img_h: imgH,
      }),
    });
    const data = await resp.json();
    reportText.textContent = data.report || "(пусто)";
    reportText.classList.remove("hidden");
    copyBtn.classList.remove("hidden");
  } catch (e) {
    reportText.textContent = "Ошибка: " + e.message;
    reportText.classList.remove("hidden");
  } finally {
    spinner.classList.add("hidden");
  }
});

copyBtn.addEventListener("click", () => {
  navigator.clipboard.writeText(reportText.textContent);
  copyBtn.textContent = "Скопировано!";
  setTimeout(() => { copyBtn.textContent = "Копировать"; }, 1500);
});
