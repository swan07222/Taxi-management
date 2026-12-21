// Full-screen new-call alert with the time left to accept the request.
Component({
  options: { styleIsolation: 'apply-shared' },
  properties: { sound: Boolean, offer: Object, area: { type: Object, value: null }, busy: Boolean },
  methods: {
    grab() {
      this.triggerEvent('grab', { id: (this.data.offer as { id: string }).id })
    },
    decline() {
      this.triggerEvent('decline', { id: (this.data.offer as { id: string }).id })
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
