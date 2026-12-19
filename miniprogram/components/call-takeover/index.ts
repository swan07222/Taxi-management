// Full-screen new-call alert with a ring that counts down to the call's expiry.
Component({
  options: { styleIsolation: 'apply-shared' },
  properties: { offer: Object, busy: Boolean },
  methods: {
    grab() {
      this.triggerEvent('grab', { id: (this.data.offer as { id: string }).id })
    },
    dismiss() {
      this.triggerEvent('dismiss')
    },
    touch() {
      this.triggerEvent('silence')
    },
    noop() {},
  },
})
