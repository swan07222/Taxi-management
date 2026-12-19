Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    kind: { type: String, value: 'pickup' }, // pickup | destination
    label: String,
    value: String,
    placeholder: String,
    clearable: Boolean,
  },
  methods: {
    choose() {
      this.triggerEvent('choose', { kind: this.data.kind })
    },
    clear() {
      this.triggerEvent('clear', { kind: this.data.kind })
    },
  },
})
