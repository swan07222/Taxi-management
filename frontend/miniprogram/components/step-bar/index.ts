// 已接单 → 已到达 → 已上车. `step` is the index of the current stage.
Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    step: { type: Number, value: 0 },
    labels: { type: Array, value: ['已接单', '已到达', '已上车'] },
  },
})
