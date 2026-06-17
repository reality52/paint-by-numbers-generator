// ─── Main Application ───────────────────────────────────────────────
import type {
  ProcessingConfig,
  ProcessedImage,
  ProcessingResult,
  AppMode,
  DiamondMosaicConfig,
  PaletteColor,
} from '../core/types';
import { DEFAULT_CONFIG, DEFAULT_DIAMOND_CONFIG } from '../core/types';
import { loadImage } from '../core/image-loader';
import { PipelineWorkerManager } from '../core/worker-manager';
import { renderPaintByNumbers } from '../renderers/paint-by-numbers';
import { renderDiamondMosaic } from '../renderers/diamond-mosaic';
import { downloadAsPng, printCanvas, copyToClipboard, exportAsPdf, type PaperSize, type Orientation } from '../core/export';
import { rgbToHex, luminance } from '../core/color-utils';
import { analyzeColorComplexity } from '../core/auto-colors';

export class App {
  private root: HTMLElement;
  private config: ProcessingConfig = { ...DEFAULT_CONFIG };
  private diamondConfig: DiamondMosaicConfig = { ...DEFAULT_DIAMOND_CONFIG };
  private mode: AppMode = 'paint-by-numbers';
  private processedImage: ProcessedImage | null = null;
  private result: ProcessingResult | null = null;
  private diamondPalette: PaletteColor[] | null = null;
  private processing = false;
  private sourceFileName = 'paint-by-numbers'; // base name for exports
  private lastFile: File | null = null;
  private lastLoadWidth = 0;
  private workerManager = new PipelineWorkerManager();

  // DOM refs
  private canvas!: HTMLCanvasElement;
  private progressOverlay!: HTMLElement;
  private progressFill!: HTMLElement;
  private progressLabel!: HTMLElement;
  private toolbarTitle!: HTMLElement;
  private paletteContainer!: HTMLElement;
  private processBtn!: HTMLButtonElement;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  init(): void {
    this.render();
    this.bindEvents();
  }

  // ─── Render ──────────────────────────────────────────────────

  private render(): void {
    this.root.innerHTML = `
      <div class="app">
        <!-- Sidebar -->
        <aside class="sidebar">
          <div class="sidebar__header">
            <img src="/favicon.svg" class="sidebar__logo" alt="" />
            <div class="sidebar__brand">
              Paint by Numbers
              <small>Генератор раскраски</small>
            </div>
          </div>

          <!-- Upload Section -->
          <div class="section" id="section-upload">
            <div class="section__title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M17 8l-5-5-5 5M12 3v12"/></svg>
              Изображение
            </div>
            <div class="dropzone" id="dropzone">
              <div class="dropzone__icon">🖼️</div>
              <div class="dropzone__text">Перетащите изображение сюда</div>
              <div class="dropzone__hint">или нажмите для выбора файла</div>
            </div>
            <input type="file" id="file-input" accept="image/*" hidden />
          </div>

          <!-- Mode Selector -->
          <div class="section" id="section-mode">
            <div class="section__title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 3v18"/></svg>
              Режим
            </div>
            <div class="control">
              <select id="mode-select">
                <option value="paint-by-numbers">Раскраска по номерам</option>
                <option value="diamond-mosaic">Алмазная мозаика</option>
              </select>
            </div>
          </div>

          <!-- Paint-by-Numbers Settings -->
          <div class="section" id="section-pbn-settings">
            <div class="section__title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83 0 2 2 0 010-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"/></svg>
              Настройки раскраски
            </div>
            <div class="control">
              <div class="control__label">Авто-цвета <span class="control__value" id="val-colors">${this.config.numColors || 'Авто'}</span></div>
              <div style="display:flex;gap:6px;align-items:center">
                <input type="range" id="range-colors" min="0" max="128" value="${this.config.numColors}" style="flex:1" />
                <button class="toolbar__btn toolbar__btn--sm" id="btn-auto-colors" title="Авто-подбор цветов">Авто</button>
              </div>
            </div>
            <div class="control">
              <div class="control__label">Детализация <span class="control__value" id="val-detail">${this.config.numSuperpixels || 'Авто'}</span></div>
              <input type="range" id="range-detail" min="0" max="32000" step="1000" value="${this.config.numSuperpixels}" />
            </div>
            <div class="control">
              <div class="control__label">Качество <span class="control__value" id="val-quality">${this.config.maxWorkingWidth}px</span></div>
              <input type="range" id="range-quality" min="400" max="4000" step="400" value="${this.config.maxWorkingWidth}" />
            </div>
            <div class="control">
              <div class="control__label">Сглаживание <span class="control__value" id="val-merge">${this.config.mergeThreshold}</span></div>
              <input type="range" id="range-merge" min="0" max="10" value="${this.config.mergeThreshold}" />
            </div>
            <div class="control">
              <div class="control__label">Компактность <span class="control__value" id="val-compact">${this.config.compactness}</span></div>
              <input type="range" id="range-compact" min="0" max="100" value="${this.config.compactness}" />
            </div>
            <div class="control">
              <div class="control__label">Толщина контуров <span class="control__value" id="val-thickness">${this.config.contourThickness}</span></div>
              <input type="range" id="range-thickness" min="0.5" max="2" step="0.5" value="${this.config.contourThickness}" />
            </div>
            <div class="control">
              <div class="control__label">Размер шрифта <span class="control__value" id="val-fontsize">${this.config.numberFontSize}</span></div>
              <input type="range" id="range-fontsize" min="6" max="16" value="${this.config.numberFontSize}" />
            </div>
            <label class="toggle">
              <span class="toggle__label">Показать цвета</span>
              <input type="checkbox" id="toggle-colors" ${this.config.showColors ? 'checked' : ''} />
              <span class="toggle__switch"></span>
            </label>
            <label class="toggle">
              <span class="toggle__label">Показать номера</span>
              <input type="checkbox" id="toggle-numbers" ${this.config.showNumbers ? 'checked' : ''} />
              <span class="toggle__switch"></span>
            </label>
            <label class="toggle">
              <span class="toggle__label">Показать палитру</span>
              <input type="checkbox" id="toggle-palette" ${this.config.showPalette ? 'checked' : ''} />
              <span class="toggle__switch"></span>
            </label>
            <label class="toggle">
              <span class="toggle__label">Дизеринг (Флойд-Стейнберг)</span>
              <input type="checkbox" id="toggle-dithering" ${this.config.useDithering ? 'checked' : ''} />
              <span class="toggle__switch"></span>
            </label>
            <label class="toggle">
              <span class="toggle__label">AI-сегментация объектов</span>
              <input type="checkbox" id="toggle-ai-segmentation" ${this.config.useAiSegmentation ? 'checked' : ''} />
              <span class="toggle__switch"></span>
            </label>
          </div>

          <!-- Diamond Mosaic Settings -->
          <div class="section" id="section-diamond-settings" style="display:none">
            <div class="section__title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 22 8.5 22 15.5 12 22 2 15.5 2 8.5"/></svg>
              Настройки мозаики
            </div>
            <div class="control">
              <div class="control__label">Количество цветов <span class="control__value" id="val-diamond-colors">${this.diamondConfig.numColors}</span></div>
              <input type="range" id="range-diamond-colors" min="5" max="64" value="${this.diamondConfig.numColors}" />
            </div>
            <div class="control">
              <div class="control__label">Размер алмаза <span class="control__value" id="val-diamond-size">${this.diamondConfig.diamondSize}</span></div>
              <input type="range" id="range-diamond-size" min="4" max="30" value="${this.diamondConfig.diamondSize}" />
            </div>
            <div class="control">
              <div class="control__label">Зазор <span class="control__value" id="val-diamond-gap">${this.diamondConfig.gap}</span></div>
              <input type="range" id="range-diamond-gap" min="0" max="5" value="${this.diamondConfig.gap}" />
            </div>
            <div class="control">
              <select id="select-diamond-shape">
                <option value="round" ${this.diamondConfig.shape === 'round' ? 'selected' : ''}>Круглые</option>
                <option value="square" ${this.diamondConfig.shape === 'square' ? 'selected' : ''}>Квадратные</option>
              </select>
            </div>
            <label class="toggle">
              <span class="toggle__label">Показать номера</span>
              <input type="checkbox" id="toggle-diamond-numbers" ${this.diamondConfig.showNumbers ? 'checked' : ''} />
              <span class="toggle__switch"></span>
            </label>
          </div>

          <!-- Process Button -->
          <div class="section" id="section-process">
            <div class="btn-row">
              <button class="toolbar__btn toolbar__btn--primary" id="btn-process" disabled>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21"/></svg>
                Обработать
              </button>
              <button class="toolbar__btn" id="btn-reset" disabled>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 109-9 9.75 9.75 0 00-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>
                Сброс
              </button>
            </div>
          </div>

          <!-- Palette -->
          <div class="section" id="section-palette" style="display:none">
            <div class="section__title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="13.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="10.5" r="2.5"/><circle cx="8.5" cy="7.5" r="2.5"/><circle cx="6.5" cy="12" r="2.5"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 011.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.555C21.965 6.012 17.461 2 12 2z"/></svg>
              Палитра
            </div>
            <div class="palette-grid" id="palette-grid"></div>
          </div>

          <!-- Export -->
          <div class="section" id="section-export" style="display:none">
            <div class="section__title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>
              Экспорт
            </div>
            <div class="control">
              <div class="control__label">Масштаб вывода <span class="control__value" id="val-scale">${this.config.outputScale}×</span></div>
              <input type="range" id="range-scale" min="1" max="4" step="0.5" value="${this.config.outputScale}" />
            </div>
            <div class="control">
              <div class="control__label">Формат бумаги</div>
              <select id="select-paper">
                <option value="a4">A4 (210 × 297 мм)</option>
                <option value="a3">A3 (297 × 420 мм)</option>
                <option value="letter">Letter (216 × 279 мм)</option>
              </select>
            </div>
            <div class="control">
              <div class="control__label">Ориентация</div>
              <select id="select-orientation">
                <option value="portrait">Книжная</option>
                <option value="landscape">Альбомная</option>
              </select>
            </div>
            <div class="btn-row">
              <button class="toolbar__btn toolbar__btn--primary" id="btn-pdf">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>
                PDF
              </button>
              <button class="toolbar__btn" id="btn-download-png">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>
                PNG
              </button>
            </div>
            <div class="btn-row">
              <button class="toolbar__btn" id="btn-print">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9V2h12v7M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
                Печать
              </button>
              <button class="toolbar__btn" id="btn-copy">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>
                Копия
              </button>
            </div>
          </div>
        </aside>

        <!-- Toolbar -->
        <header class="toolbar">
          <div class="toolbar__left">
            <span class="toolbar__title" id="toolbar-title">Загрузите изображение для начала</span>
          </div>
          <div class="toolbar__right">
            <span id="zoom-label" style="font-size:12px;color:var(--text-muted)">—</span>
          </div>
        </header>

        <!-- Canvas Area -->
        <main class="canvas-area" id="canvas-area">
          <div class="canvas-area__empty" id="canvas-empty">
            <div class="canvas-area__empty-icon">🎨</div>
            <div class="canvas-area__empty-text">Загрузите изображение</div>
            <div class="canvas-area__empty-hint">Перетащите файл на боковую панель или используйте кнопку загрузки</div>
          </div>
          <div class="canvas-wrapper" id="canvas-wrapper" style="display:none">
            <canvas id="output-canvas"></canvas>
          </div>
          <div class="progress-overlay" id="progress-overlay" style="display:none">
            <div class="spinner"></div>
            <div class="progress-overlay__bar">
              <div class="progress-overlay__fill" id="progress-fill" style="width:0%"></div>
            </div>
            <div class="progress-overlay__label" id="progress-label">Подготовка…</div>
          </div>
        </main>
      </div>
    `;

    // Cache DOM refs
    this.canvas = document.getElementById('output-canvas') as HTMLCanvasElement;
    this.progressOverlay = document.getElementById('progress-overlay')!;
    this.progressFill = document.getElementById('progress-fill')!;
    this.progressLabel = document.getElementById('progress-label')!;
    this.toolbarTitle = document.getElementById('toolbar-title')!;
    this.paletteContainer = document.getElementById('palette-grid')!;
    this.processBtn = document.getElementById('btn-process') as HTMLButtonElement;
  }

  // ─── Events ──────────────────────────────────────────────────

  private bindEvents(): void {
    const dropzone = document.getElementById('dropzone')!;
    const fileInput = document.getElementById('file-input') as HTMLInputElement;

    // File upload
    dropzone.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      if (fileInput.files?.[0]) this.handleFile(fileInput.files[0]);
    });

    // Drag & drop
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('dropzone--active');
    });
    dropzone.addEventListener('dragleave', () => {
      dropzone.classList.remove('dropzone--active');
    });
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dropzone--active');
      const file = e.dataTransfer?.files[0];
      if (file && file.type.startsWith('image/')) this.handleFile(file);
    });

    // Also support dropping on canvas area
    const canvasArea = document.getElementById('canvas-area')!;
    canvasArea.addEventListener('dragover', (e) => e.preventDefault());
    canvasArea.addEventListener('drop', (e) => {
      e.preventDefault();
      const file = e.dataTransfer?.files[0];
      if (file && file.type.startsWith('image/')) this.handleFile(file);
    });

    // Mode selector
    document.getElementById('mode-select')!.addEventListener('change', (e) => {
      this.mode = (e.target as HTMLSelectElement).value as AppMode;
      this.toggleModeSettings();
      if (this.processedImage) this.process();
    });

    // Sliders — PBN (with auto-label support for value 0)
    this.bindRange('range-colors', 'val-colors', (v) => { this.config.numColors = v; }, '', true);
    this.bindRange('range-detail', 'val-detail', (v) => { this.config.numSuperpixels = v; }, '', true);
    this.bindRange('range-quality', 'val-quality', (v) => { this.config.maxWorkingWidth = v; }, 'px');
    this.bindRange('range-merge', 'val-merge', (v) => { this.config.mergeThreshold = v; });
    this.bindRange('range-compact', 'val-compact', (v) => { this.config.compactness = v; });
    this.bindRange('range-thickness', 'val-thickness', (v) => { this.config.contourThickness = v; });
    this.bindRange('range-fontsize', 'val-fontsize', (v) => { this.config.numberFontSize = v; });
    this.bindRange('range-scale', 'val-scale', (v) => { this.config.outputScale = v; }, '×');

    // Sliders — Diamond
    this.bindRange('range-diamond-colors', 'val-diamond-colors', (v) => { this.diamondConfig.numColors = v; });
    this.bindRange('range-diamond-size', 'val-diamond-size', (v) => { this.diamondConfig.diamondSize = v; });
    this.bindRange('range-diamond-gap', 'val-diamond-gap', (v) => { this.diamondConfig.gap = v; });

    // Toggles — PBN
    this.bindToggle('toggle-colors', (v) => { this.config.showColors = v; });
    this.bindToggle('toggle-numbers', (v) => { this.config.showNumbers = v; });
    this.bindToggle('toggle-palette', (v) => { this.config.showPalette = v; });
    this.bindToggle('toggle-dithering', (v) => { this.config.useDithering = v; });
    this.bindToggle('toggle-ai-segmentation', (v) => { this.config.useAiSegmentation = v; });

    // Toggles — Diamond
    this.bindToggle('toggle-diamond-numbers', (v) => { this.diamondConfig.showNumbers = v; });

    // Diamond shape
    document.getElementById('select-diamond-shape')!.addEventListener('change', (e) => {
      this.diamondConfig.shape = (e.target as HTMLSelectElement).value as 'round' | 'square';
      if (this.processedImage) this.process();
    });

    // Process button
    // Auto color detection
    document.getElementById('btn-auto-colors')!.addEventListener('click', () => this.autoDetectColors(true));

    this.processBtn.addEventListener('click', () => this.process());

    // Reset
    document.getElementById('btn-reset')!.addEventListener('click', () => this.reset());

    // Export buttons
    document.getElementById('btn-pdf')!.addEventListener('click', () => this.exportPdf());
    document.getElementById('btn-download-png')!.addEventListener('click', () => this.exportPng());
    document.getElementById('btn-print')!.addEventListener('click', () => this.exportPrint());
    document.getElementById('btn-copy')!.addEventListener('click', () => this.exportCopy());
  }

  private bindRange(inputId: string, labelId: string, setter: (v: number) => void, suffix = '', autoLabel = false): void {
    const input = document.getElementById(inputId) as HTMLInputElement;
    const label = document.getElementById(labelId)!;
    input.addEventListener('input', () => {
      const val = parseFloat(input.value);
      label.textContent = (autoLabel && val === 0) ? 'Авто' : val + suffix;
      setter(val);
    });
  }

  private bindToggle(id: string, setter: (v: boolean) => void): void {
    const input = document.getElementById(id) as HTMLInputElement;
    input.addEventListener('change', () => setter(input.checked));
  }

  private toggleModeSettings(): void {
    const pbn = document.getElementById('section-pbn-settings')!;
    const dm = document.getElementById('section-diamond-settings')!;
    if (this.mode === 'paint-by-numbers') {
      pbn.style.display = '';
      dm.style.display = 'none';
    } else {
      pbn.style.display = 'none';
      dm.style.display = '';
    }
  }

  // ─── File handling ───────────────────────────────────────────

  private buildExportFilename(ext: string): string {
    return `${this.sourceFileName}.${ext}`;
  }

  private async handleFile(file: File): Promise<void> {
    this.toolbarTitle.textContent = file.name;
    this.sourceFileName = file.name.replace(/\.[^.]+$/, '') + '-pbn';
    this.lastFile = file;
    this.lastLoadWidth = this.config.maxWorkingWidth;
    try {
      this.processedImage = await loadImage(file, this.config.maxWorkingWidth);
      this.processBtn.disabled = false;
      this.autoDetectColors(); // silent — no toast on file load
      (document.getElementById('btn-reset') as HTMLButtonElement).disabled = false;
      this.process();
    } catch (err) {
      this.showToast(`Ошибка загрузки: ${(err as Error).message}`, 'error');
    }
  }

  // ─── Processing ──────────────────────────────────────────────

  private async process(): Promise<void> {
    if (!this.processedImage || this.processing) return;

    // Reload with new quality if maxWorkingWidth changed since last load
    if (this.lastFile && this.config.maxWorkingWidth !== this.lastLoadWidth) {
      this.processedImage = await loadImage(this.lastFile, this.config.maxWorkingWidth);
      this.lastLoadWidth = this.config.maxWorkingWidth;
      this.autoDetectColors();
    }

    this.processing = true;
    this.showProgress(true);

    try {
      if (this.mode === 'paint-by-numbers') {
        this.result = await this.workerManager.process(this.processedImage, this.config, (step, progress) => {
          this.updateProgress(step, progress);
        });

        // Render
        this.updateProgress('rendering', 0.95);
        renderPaintByNumbers(this.result, this.canvas, {
          showColors: this.config.showColors,
          showNumbers: this.config.showNumbers,
          showPalette: this.config.showPalette,
          scale: 1,
          backgroundColor: '#ffffff',
        });

        this.updatePalette(this.result.palette);
        document.getElementById('section-palette')!.style.display = '';
        document.getElementById('section-export')!.style.display = '';
        this.showToast(`Готово! ${this.result.regions.length} регионов, ${this.result.palette.length} цветов`, 'success');
      } else {
        // Diamond mosaic
        this.updateProgress('rendering', 0.5);
        this.diamondPalette = renderDiamondMosaic(this.processedImage, this.canvas, this.diamondConfig);
        this.updatePalette(this.diamondPalette);
        document.getElementById('section-palette')!.style.display = '';
        document.getElementById('section-export')!.style.display = '';
        this.showToast(`Мозаика готова! ${this.diamondConfig.numColors} цветов`, 'success');
      }

      // Show canvas
      document.getElementById('canvas-empty')!.style.display = 'none';
      document.getElementById('canvas-wrapper')!.style.display = '';
      // The toolbar dim label reflects what is actually painted on the canvas,
      // which is `working` (downscaled when config.maxWorkingWidth is set). When
      // a downscale did happen we also annotate the original dimensions so
      // the user still has a hint about the source size.
      if (this.processedImage && this.processedImage.scale < 1) {
        const w = this.canvas.width;
        const h = this.canvas.height;
        const oW = this.processedImage.original.width;
        const oH = this.processedImage.original.height;
        document.getElementById('zoom-label')!.textContent =
          ` ${w}×${h} (из ${oW}×${oH})`;
      } else {
        document.getElementById('zoom-label')!.textContent =
          ` ${this.canvas.width}×${this.canvas.height}`;
      }

    } catch (err) {
      console.error(err);
      this.showToast(`Ошибка обработки: ${(err as Error).message}`, 'error');
    } finally {
      this.processing = false;
      this.showProgress(false);
    }
  }

  private autoDetectColors(showToast = false): void {
    if (!this.processedImage) return;
    const { data, width, height } = this.processedImage.working;
    const optimal = analyzeColorComplexity(data, width, height);

    // Update the config for the active mode
    if (this.mode === 'paint-by-numbers') {
      this.config.numColors = optimal;
      const slider = document.getElementById('range-colors') as HTMLInputElement;
      const label = document.getElementById('val-colors')!;
      slider.value = String(optimal);
      label.textContent = String(optimal);
    } else {
      this.diamondConfig.numColors = optimal;
      const slider = document.getElementById('range-diamond-colors') as HTMLInputElement;
      const label = document.getElementById('val-diamond-colors')!;
      slider.value = String(optimal);
      label.textContent = String(optimal);
    }

    if (showToast) this.showToast(`Авто-подбор: ${optimal} цветов`, 'success');
  }

  private reset(): void {
    this.processedImage = null;
    this.result = null;
    this.diamondPalette = null;
    this.lastFile = null;
    this.lastLoadWidth = 0;
    document.getElementById('canvas-empty')!.style.display = '';
    document.getElementById('canvas-wrapper')!.style.display = 'none';
    document.getElementById('section-palette')!.style.display = 'none';
    document.getElementById('section-export')!.style.display = 'none';
    this.processBtn.disabled = true;
    (document.getElementById('btn-reset') as HTMLButtonElement).disabled = true;
    this.toolbarTitle.textContent = 'Загрузите изображение для начала';
  }

  // ─── Palette ─────────────────────────────────────────────────

  private updatePalette(palette: PaletteColor[]): void {
    this.paletteContainer.innerHTML = '';
    for (const p of palette) {
      const swatch = document.createElement('div');
      swatch.className = 'palette-swatch';
      swatch.style.backgroundColor = p.hex;
      swatch.style.color = luminance(p.color) > 0.5 ? '#000' : '#fff';
      swatch.title = `${p.hex}\nРегионов: ${p.regionCount}`;
      swatch.innerHTML = `<span class="palette-swatch__num">${p.index + 1}</span>`;
      this.paletteContainer.appendChild(swatch);
    }
  }

  // ─── Export ──────────────────────────────────────────────────

  private renderExportCanvas(): HTMLCanvasElement {
    const exportCanvas = document.createElement('canvas');
    if (this.mode === 'paint-by-numbers' && this.result) {
      renderPaintByNumbers(this.result, exportCanvas, {
        showColors: this.config.showColors,
        showNumbers: this.config.showNumbers,
        showPalette: this.config.showPalette,
        scale: this.config.outputScale,
        backgroundColor: '#ffffff',
      });
    } else if (this.processedImage) {
      renderDiamondMosaic(this.processedImage, exportCanvas, {
        ...this.diamondConfig,
        diamondSize: Math.round(this.diamondConfig.diamondSize * this.config.outputScale),
      });
    }
    return exportCanvas;
  }

  private async exportPng(): Promise<void> {
    const exportCanvas = this.renderExportCanvas();
    const savedName = await downloadAsPng(exportCanvas, this.buildExportFilename('png'));
    if (savedName) {
      this.showToast(`PNG сохранён: ${savedName}`, 'success');
    } else if (savedName === null) {
      this.showToast('Ошибка: не удалось создать PNG', 'error');
    } else if (!('showSaveFilePicker' in window)) {
      // No Save As dialog — file went to Downloads
      this.showToast('PNG сохранён в папку «Загрузки»', 'success');
    }
    // Cancelled — do nothing
  }

  private async exportPdf(): Promise<void> {
    const paperSize = (document.getElementById('select-paper') as HTMLSelectElement).value as PaperSize;
    const orientation = (document.getElementById('select-orientation') as HTMLSelectElement).value as Orientation;
    const exportCanvas = this.renderExportCanvas();

    const palette = this.mode === 'paint-by-numbers' && this.result
      ? this.result.palette
      : this.diamondPalette ?? undefined;

    try {
      const savedName = await exportAsPdf(exportCanvas, {
        paperSize,
        orientation,
        title: this.toolbarTitle.textContent ?? undefined,
        filename: this.buildExportFilename('pdf'),
        showPalette: true,
        paletteData: palette,
      });
      if (savedName) {
        this.showToast(`PDF сохранён: ${savedName}`, 'success');
      } else if (!('showSaveFilePicker' in window)) {
        this.showToast('PDF сохранён в папку «Загрузки»', 'success');
      }
    } catch (err) {
      this.showToast('Ошибка PDF: ' + (err as Error).message, 'error');
    }
  }

  private exportPrint(): void {
    const exportCanvas = this.renderExportCanvas();
    printCanvas(exportCanvas, 'Раскраска по номерам');
  }

  private async exportCopy(): Promise<void> {
    const ok = await copyToClipboard(this.canvas);
    this.showToast(ok ? 'Скопировано в буфер обмена' : 'Не удалось скопировать', ok ? 'success' : 'error');
  }

  // ─── Progress ────────────────────────────────────────────────

  private showProgress(show: boolean): void {
    this.progressOverlay.style.display = show ? 'flex' : 'none';
  }

  private updateProgress(step: string, progress: number): void {
    const labels: Record<string, string> = {
      'ai-segmenting': 'AI-сегментация объектов…',
      quantizing: 'Квантизация цветов…',
      segmenting: 'SLIC сегментация…',
      merging: 'Объединение регионов…',
      contours: 'Поиск контуров…',
      numbering: 'Размещение номеров…',
      rendering: 'Рендеринг…',
      done: 'Готово!',
    };
    this.progressLabel.textContent = labels[step] ?? step;
    this.progressFill.style.width = `${Math.round(progress * 100)}%`;
  }

  // ─── Toast ───────────────────────────────────────────────────

  private showToast(message: string, type: 'success' | 'error' = 'success'): void {
    const toast = document.createElement('div');
    toast.className = `toast toast--${type}`;
    toast.textContent = message;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 3000);
  }
}
