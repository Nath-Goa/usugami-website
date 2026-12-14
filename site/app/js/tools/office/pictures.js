// The four document converters and the reader share one choice. Images to PDF
// and scans keep their own switch and level.
import { getSetting, setSetting } from '../../core/settings.js';
import { pictureCompression } from '../../core/picture-compression.js';

export function documentPictures() {
  const level = getSetting('office.compression', 'recommended');
  return {
    compression: ['less', 'extreme'].includes(level) ? level : 'recommended',
    compressPictures: getSetting('office.compressPictures', true) !== false,
  };
}

/** A single group for the whole batch, including files added later. */
export function pictureOptions(choice) {
  return pictureCompression({
    enabled: choice.compressPictures, level: choice.compression, note: 'original_document_pictures',
    onChange(level, enabled) {
      choice.compression = level;
      choice.compressPictures = enabled;
      setSetting('office.compression', level);
      setSetting('office.compressPictures', enabled);
    },
  });
}
