// ─── Image Processing Web Worker ────────────────────────────────────
// Runs the heavy pipeline entirely off the main thread for a responsive UI.

import type { ProcessingConfig, Region, ContourPath, PaletteColor } from '../core/types';
import { runPipelineCore, type StepCallback } from '../core/pipeline';

// ─── Message Types ──────────────────────────────────────────────────

interface ProcessRequest {
  type: 'process';
  /** Raw pixel data (RGBA). Transferred as ArrayBuffer — zero copy. */
  data: Uint8ClampedArray;
  width: number;
  height: number;
  config: ProcessingConfig;
}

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

type WorkerInMessage = ProcessRequest;
type WorkerOutMessage = ProgressMessage | ResultMessage | ErrorMessage;

// ─── Message Handler ────────────────────────────────────────────────

self.onmessage = (e: MessageEvent<WorkerInMessage>) => {
  const msg = e.data;

  if (msg.type === 'process') {
    runPipeline(msg.data, msg.width, msg.height, msg.config).catch((err) => {
      const errMsg: ErrorMessage = {
        type: 'error',
        message: err instanceof Error ? err.message : String(err),
      };
      self.postMessage(errMsg);
    });
  }
};

const postProgress: StepCallback = (step, progress) => {
  const msg: ProgressMessage = { type: 'progress', step, progress };
  self.postMessage(msg);
};

async function runPipeline(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  config: ProcessingConfig
): Promise<void> {
  // Delegate to shared pipeline core (no yieldFn — worker doesn't need to yield)
  const result = await runPipelineCore(data, width, height, config, postProgress);

  // Post result back — transfer the large typed array (zero-copy)
  const msg: ResultMessage = {
    type: 'result',
    ...result,
  };

  self.postMessage(msg, [result.labelMap.buffer]);
}
