// Driver status line: one coloured dot, what is happening, and the facts that matter.
Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    tone: { type: String, value: 'idle' }, // idle | live | warn
    text: String,
    meta: String,
    note: String,
  },
})
