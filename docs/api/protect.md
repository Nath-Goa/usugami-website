# Protect PDF screen (`site/app/js/tools/protect/`)

The app's `ProtectOptions.kt` and `runProtectAll`. It is Compress PDF's screen (docs/api/batch-ui.md)
with controls of its own. The work is `engine/protect.js`; what a password may be is
`engine/password-rule.js`.

| File | What it is |
|---|---|
| `js/tools/protect/index.js` | `mount(ctx)`, `defaultProtectName(src, removing)`, the panel |
| `js/tools/protect/protect.css` | classes `protect-*` |
| `locales/en/protect.js` | its strings (with `document-info.js` for the signed note) |
| `tests/protect.test.mjs` | engine tests, then the screen's (Chromium) |

## The panel

- Two segments, **Add password** and **Remove password**. A change of mode empties the fields.
- Add password: **Password** and **Type it again**, one **Show password** button, the advice and the
  note. The button below is off until there is a PDF, the first field isn't empty, the rule takes
  it and both fields are equal. The rule's message shows under the first field; the mismatch under
  the second, once it isn't empty.
- Remove password: the note only, no password field. A locked PDF's own password is asked by the
  app's usual dialog as it is added.
- A signed PDF is said (checked one at a time, stopped by a run or its removal; never blocks).
- Enter: in the first field it goes to the second; in the second it closes the keyboard (the app's
  Next and Done). Nothing is submitted; there is no form.
- One password for every PDF of a run. Names: `_protected` / `_unlocked`; ZIP `Protected_PDFs` /
  `Unlocked_PDFs`. A protected result has no preview, watermark switch or Print.

## Where the password may be

The two inputs, the shown line while Show password is on, and the object `take()` gives a run, which
is emptied when the run ends (the strings themselves can't be wiped from memory). Nowhere else: no
variable that outlives a call, storage, address, history state, file name, attribute or log.

The inputs stay `type="password"`, with `autocomplete="off"`, `autocorrect="off"`,
`autocapitalize="off"`, `spellcheck="false"`, `translate="no"` and no `name`. Showing puts the first
field's text in a separate line (`translate="no"`, `dir="auto"`, no live region). The inputs
themselves follow the interface's direction, as the app's masked fields do.

| Event | Shown line | Fields |
|---|---|---|
| Run starts (then success, failure, cancel), change of mode, result shown, last PDF removed, Start over, tool left, `pagehide` | hidden and emptied | emptied |
| Page hidden (`visibilitychange`) | hidden and emptied | kept |

While the field shows, the text can be selected and copied, and a browser can't block screenshots.

## Manual check: password managers

What a password manager offers to save is not proven in any browser; `autocomplete="off"` is often
ignored by them. In Chrome, Edge, Firefox and Safari (desktop and phone), with saving passwords on,
and once with an extension such as Bitwarden or 1Password:

1. Add a PDF, type a password twice, press Add password. Look for a "Save password?" prompt, then
   and when leaving the tool.
2. Do the same, but leave the tool without pressing the button.
3. Focus each field before typing: nothing should be offered to fill in. In particular no
   suggestion of a strong password.
4. Look in the browser's saved passwords for an entry for this site.
5. On a phone, check the keyboard offers no words and, afterwards, that it hasn't learnt the
   password as a suggestion in another field.

Note any prompt here with the browser and its version.
