// Keep a document's whole picture once, at its stored size. A crop is part of each
// drawing in the document, so a later use of the picture can have a different crop.
import { checkCancelled } from '../../core/errors.js';
import { embedImage } from '../text/index.js';
import { decodeBitmap } from '../images/decode.js';
import { withoutExifOrientation } from '../images/image-meta.js';
import { fromExif, canvasMatrix } from '../images/image-transform.js';
import { jpegForPdf, jpegStream } from '../images/jpeg.js';

/** The PDF image and the transform that turns its stored pixels upright. */
export async function originalPicture(doc, bytes, type, info, signal) {
  const transform = fromExif(info.orientation);
  if (type === 'jpeg') {
    const jpeg = jpegForPdf(bytes);
    if (jpeg) {
      const ref = doc.context.register(jpegStream(doc.context, jpeg));
      return { ref, width: jpeg.width, height: jpeg.height, format: 'jpeg', transform };
    }
  }
  if (type === 'png' && info.width && info.height) {
    try {
      // Split the colour and opacity directly. A trip through a canvas can round
      // the colour of a translucent pixel when it is multiplied by the opacity.
      const { ref, width, height } = await doc.embedPng(bytes);
      return { ref, width, height, format: 'png', transform };
    } catch (error) {
      if (error instanceof RangeError) throw error;
      // The browser can also read a first frame from an animated PNG.
    }
  }
  const plain = withoutExifOrientation(bytes, type, info);
  const { bitmap } = await decodeBitmap(plain, type, { signal });
  try {
    checkCancelled(signal);
    const picture = embedImage(doc, bitmap, { format: 'png' });
    return picture ? { ...picture, transform } : null;
  } finally {
    bitmap.close();
  }
}

/**
 * The frame is in upright coordinates. Clip before mapping the whole picture into
 * it, including any extra space requested by a negative crop. The outer transform
 * still supplies the shape's rotation and flips.
 */
export function drawOriginal(canvas, image, frame, crop) {
  const [left, top, right, bottom] = crop ?? [0, 0, 0, 0];
  const x = 1 - left - right;
  const y = 1 - top - bottom;
  const w = x > 0 ? frame.width / x : frame.width;
  const h = y > 0 ? frame.height / y : frame.height;
  canvas.save();
  canvas.beginPath();
  canvas.rect(frame.x, frame.y, frame.width, frame.height);
  canvas.clip();
  canvas.translate(frame.x - (x > 0 ? w * left : 0), frame.y - (y > 0 ? h * top : 0));
  canvas.transform(...canvasMatrix(image.transform, 1, 1, w, h));
  canvas.drawImage(image, 0, 0, 1, 1);
  canvas.restore();
}
