// Reads a chessboard out of a picture, entirely in the browser (fenshot: a
// small neural network on WebAssembly). Load this module with import(): the
// runtime and the model are about 14 MB, fetched on the first picture only.

import { createRecognizer, type Recognizer } from '@scoriiu/fenshot';
import modelUrl from '@scoriiu/fenshot/model/chess-tiles-v2.onnx?url';
import mjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import type { BoardRead } from './boardScan';

export interface ScannedBoard extends BoardRead {
  /** The board cut out of the picture, to compare with. A data: URL, because
   *  the CSP doesn't allow blob: images. */
  preview: string;
}

const PREVIEW_PX = 320;

let recognizer: Recognizer | null = null;

/** null: no chessboard in the picture. Throws if the reader can't load. */
export async function scanBoard(picture: ImageBitmap): Promise<ScannedBoard | null> {
  recognizer ??= createRecognizer({ modelUrl, wasmPaths: { mjs: mjsUrl, wasm: wasmUrl } });
  try {
    const scan = await recognizer.recognize(picture);
    if (!scan) return null;
    // The corners are measured in a scaled-down copy of a large picture.
    const scale = picture.width / (scan.frame?.width ?? picture.width);
    const { x0, y0, x1, y1 } = scan.corners;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = PREVIEW_PX;
    canvas.getContext('2d')!.drawImage(
      picture, x0 * scale, y0 * scale, (x1 - x0) * scale, (y1 - y0) * scale, 0, 0, PREVIEW_PX, PREVIEW_PX,
    );
    return {
      placement: scan.placement,
      confidences: scan.confidences,
      reliable: scan.reliable,
      preview: canvas.toDataURL('image/jpeg', 0.85),
    };
  } catch (e) {
    // It keeps a failed download forever; start over on the next picture.
    recognizer = null;
    throw e;
  }
}
