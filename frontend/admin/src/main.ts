import { createApp } from 'vue'
import { Button, Input } from 'tdesign-vue-next'
import 'tdesign-vue-next/es/style/index.css'
import './style.css'
import App from './App.vue'
import { router } from './router'
createApp(App).use(router).use(Button).use(Input).mount('#app')
