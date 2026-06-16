// ─── Web Worker Manager ─────────────────────────────────────────────
// Main-thread interface for the image processing worker.
// Handles message passing, progress callbacks, and lifecycle.

import type {
  ProcessingConfig,
  ProcessedImage,
  ProcessingResult,
  Region,
  ContourPath,
  PaletteColor,
} from './types';

// ─── Message types (mirrors the worker's types) ─────────────────────

interface ProgressMessage {
  type: 'progress';
  step: string;
  progress: number;
}

interface ResultMessage {
  type: 'result';
  labelMap: Int32Array;
  regions: Region[];
  palette: PaletteColor[];
  contours: ContourPath[];
  width: number;
  height: number;
  config: ProcessingConfig;
  aiBoundaryMap?: Uint8Array;
}

interface ErrorMessage {
  type: 'error';
  message: string;
}

type WorkerOutMessage = ProgressMessage | ResultMessage | ErrorMessage;

export type StepCallback = (step: string, progress: number) => void;

// ─── Manager ────────────────────────────────────────────────────────

export class PipelineWorkerManager {
  private worker: Worker | null = null;
  private busy = false;
  private pendingReject: ((reason: Error) => void) | null = null;

  /**
   * Process an image using the Web Worker.
   * Returns a ProcessingResult once complete.
   *
   * The pixel data is transferred (zero-copy) to the worker thread,
   * so the original ImageData buffer becomes detached after this call.
   */
  async process(
    image: ProcessedImage,
    config: ProcessingConfig,
    onStep?: StepCallback
  ): Promise<ProcessingResult> {
    if (this.busy) {
      throw new Error('Worker is already processing an image');
    }

    this.busy = true;

    try {
      // Lazy-create the worker
      if (!this.worker) {
        // Vite handles `?worker` imports — produces a separate chunk
        this.worker = new Worker(
          new URL('../workers/processing.worker.ts', import.meta.url),
          { type: 'module' }
        );
      }

      const { working } = image;

      // Clone the pixel data so the original canvas remains usable
      // (transferring detaches the ArrayBuffer)
      const clonedData = new Uint8ClampedArray(working.data);

      return await new Promise<ProcessingResult>((resolve, reject) => {
        const worker = this.worker!;

        const handleMessage = (e: MessageEvent<WorkerOutMessage>) => {
          const msg = e.data;

          switch (msg.type) {
            case 'progress':
              onStep?.(msg.step, msg.progress);
              break;

            case 'result':
              cleanup();
              resolve({
                labelMap: msg.labelMap,
                regions: msg.regions,
                palette: msg.palette,
                contours: msg.contours,
                width: msg.width,
                height: msg.height,
                config: msg.config,
                aiBoundaryMap: msg.aiBoundaryMap,
              });
              break;

            case 'error':
              cleanup();
              reject(new Error(msg.message));
              break;
          }
        };

        const handleError = (e: ErrorEvent) => {
          cleanup();
          reject(new Error(e.message || 'Worker error'));
        };

        const cleanup = () => {
          worker.removeEventListener('message', handleMessage);
          worker.removeEventListener('error', handleError);
          this.busy = false;
          this.pendingReject = null;
        };

        this.pendingReject = (reason: Error) => {
          cleanup();
          reject(reason);
        };

        worker.addEventListener('message', handleMessage);
        worker.addEventListener('error', handleError);

        // Send image data to worker — transfer the buffer for zero-copy
        worker.postMessage(
          {
            type: 'process',
            data: clonedData,
            width: working.width,
            height: working.height,
            config,
          },
          [clonedData.buffer]
        );
      });
    } catch (err) {
      this.busy = false;
      throw err;
    }
  }

  /**
   * Whether the worker is currently processing.
   */
  get isBusy(): boolean {
    return this.busy;
  }

  /**
   * Terminate the worker and free resources.
   * Rejects any in-flight promise so callers aren't left hanging.
   */
  dispose(): void {
    if (this.pendingReject) {
      this.pendingReject(new Error('Worker disposed while processing'));
      this.pendingReject = null;
    }
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.busy = false;
  }
}
