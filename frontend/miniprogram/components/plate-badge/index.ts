// Looks like a Chinese blue number plate, so passengers match it to the car at a glance.
Component({
  options: { styleIsolation: 'apply-shared' },
  // `large` is for the moment the passenger looks for the car.
  properties: { plate: String, large: Boolean },
})
