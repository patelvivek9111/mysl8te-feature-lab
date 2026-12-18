import { parentPort } from 'worker_threads';
import { renderFeedbackPdf, type ExportInput } from './pdfExport';

parentPort!.on('message', async ({ id, input }: { id: number; input: ExportInput }) => {
  try {
    let pdf = await renderFeedbackPdf(input);
    if (pdf.byteOffset !== 0 || pdf.byteLength !== pdf.buffer.byteLength) pdf = pdf.slice();
    parentPort!.postMessage({ id, pdf }, [pdf.buffer as ArrayBuffer]);
  } catch (error) {
    parentPort!.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
});
