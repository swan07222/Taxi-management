import { createApp } from 'vue'
import { Button, Input } from 'tdesign-vue-next'
import 'tdesign-vue-next/es/style/index.css'
import './style.css'
import App from './App.vue'
createApp(App).use(Button).use(Input).mount('#app')
