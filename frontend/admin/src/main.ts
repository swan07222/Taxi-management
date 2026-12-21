import { createApp } from 'vue'
import { Button, Input } from 'tdesign-vue-next'
import 'tdesign-vue-next/es/style/index.css'
import './style.css'
import App from './App.vue'
import { router } from './router'
import { startTheme } from './theme'
startTheme()
createApp(App).use(router).use(Button).use(Input).mount('#app')
// Browser validation bubbles follow the browser's language; show them in Chinese like the rest.
type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
document.addEventListener(
  'invalid',
  (event) => {
    const field = event.target as Field
    const v = field.validity
    const input = field as HTMLInputElement
    const text = v.valueMissing
      ? field instanceof HTMLSelectElement
        ? '请选择一项'
        : '请填写此项'
      : v.rangeUnderflow
        ? '不能小于 ' + input.min
        : v.rangeOverflow
          ? '不能大于 ' + input.max
          : v.stepMismatch
            ? '请输入有效的数值'
            : v.tooShort
              ? '至少输入 ' + input.minLength + ' 个字'
              : v.tooLong
                ? '最多输入 ' + input.maxLength + ' 个字'
                : v.typeMismatch || v.patternMismatch || v.badInput
                  ? '格式不正确'
                  : ''
    if (text) field.setCustomValidity(text)
  },
  true,
)
document.addEventListener('input', (event) => (event.target as Field).setCustomValidity?.(''), true)
