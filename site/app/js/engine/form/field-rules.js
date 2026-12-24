// A form field's flags (/Ff, with inheritance), and which fields can be filled in (the app's
// core/form/FieldRules.kt).

/** The flags of /Ff (ISO 32000 numbers the bits from 1). */
export const Flags = Object.freeze({
  READ_ONLY: 1,
  // Text fields.
  MULTILINE: 1 << 12,
  PASSWORD: 1 << 13,
  FILE_SELECT: 1 << 20,
  // Buttons.
  NO_TOGGLE_TO_OFF: 1 << 14,
  RADIO: 1 << 15,
  PUSH_BUTTON: 1 << 16,
  RADIOS_IN_UNISON: 1 << 25,
  // Choice fields.
  COMBO: 1 << 17,
  EDIT: 1 << 18,
  MULTI_SELECT: 1 << 21,
});

/** A field's type (FieldRules.Type). */
export const FieldType = Object.freeze({
  TEXT: 'text', BUTTON: 'button', CHOICE: 'choice', SIGNATURE: 'signature', OTHER: 'other',
});

/**
 * Whether a field of `type` with `flags` is one to fill in (FieldRules.canFill). A choice field also
 * needs options or typing (readChoiceList), and every field a widget that can be tapped.
 * @param {string} type one of FieldType
 * @param {number} flags
 * @returns {boolean}
 */
export function canFill(type, flags) {
  if (flags & Flags.READ_ONLY) return false;
  switch (type) {
    case FieldType.TEXT: return !(flags & (Flags.PASSWORD | Flags.FILE_SELECT));
    case FieldType.BUTTON: return !(flags & Flags.PUSH_BUTTON);
    case FieldType.CHOICE: return true;
    default: return false;
  }
}

/**
 * How many fields can't be filled in (FieldRules.leftOut): those `visible` (terminal fields with a
 * widget to see, by number) but not `offered`, and the `ownerless` groups of widgets no field owns.
 * @param {Iterable<number>} visible
 * @param {Iterable<number>} offered
 * @param {number} ownerless
 * @returns {number}
 */
export function leftOut(visible, offered, ownerless) {
  const shown = new Set(offered);
  let count = ownerless;
  for (const id of new Set(visible)) if (!shown.has(id)) count++;
  return count;
}
