Component({
  options: { styleIsolation: 'apply-shared' },
  properties: { offer: Object, busy: Boolean },
  methods: {
    grab() {
      this.triggerEvent('grab', { id: (this.data.offer as { id: string }).id })
    },
  },
})
