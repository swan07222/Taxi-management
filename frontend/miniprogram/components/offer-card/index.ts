Component({
  options: { styleIsolation: 'apply-shared' },
  properties: { offer: Object, busy: Boolean },
  methods: {
    decline() {
      this.triggerEvent('decline', { id: (this.data.offer as { id: string }).id })
    },
    grab() {
      this.triggerEvent('grab', { id: (this.data.offer as { id: string }).id })
    },
  },
})
