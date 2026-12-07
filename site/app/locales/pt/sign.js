// sign strings in "pt", in the order of locales/en/sign.js. Strings with the Android app's
// keys come from its values-pt/strings.xml (node tools/import-strings.mjs pt); web_ strings are
// translated here by hand and kept when the import runs again. A missing key shows in English.
export default {
  pdf_sign_action: 'Assinar PDF',
  sign_signature: 'Assinatura',
  sign_draw: 'Desenhe sua assinatura',
  sign_change: 'Alterar assinatura',
  sign_note: 'Sua assinatura é adicionada à página como uma imagem. Esta não é uma assinatura digital certificada.',
  sign_pad: 'Área de assinatura',
  sign_pad_hint: 'Assine acima da linha com o dedo.',
  sign_ink: 'Tinta',
  sign_clear: 'Limpar',
  sign_page: 'Página para assinar',
  sign_place: 'Posicione sua assinatura',
  sign_place_hint: 'Arraste a assinatura ou toque onde ela deve ficar.',
  sign_preview_description: 'Sua assinatura na página {1}',
  sign_size_description: 'Tamanho da assinatura',
  sign_move_left: 'Mover assinatura para a esquerda',
  sign_move_up: 'Mover assinatura para cima',
  sign_move_down: 'Mover assinatura para baixo',
  sign_move_right: 'Mover assinatura para a direita',
  web_sign_pad_hint: 'Assine acima da linha com o mouse, a caneta ou o dedo.',
  web_sign_place_hint: 'Arraste a assinatura ou clique onde ela deve ficar.',
  web_sign_keys_hint: 'Use as teclas de seta para movê-la.',
  web_sign_size_value: '{1}%',
};
