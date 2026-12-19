<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { login } from '../api'
import { busy, run } from '../session'
const router = useRouter()
const username = ref(''),
  password = ref('')
function submit() {
  void run(async () => {
    try {
      await login(username.value, password.value)
    } finally {
      password.value = ''
    }
    await router.replace('/dashboard')
  })
}
</script>
<template>
  <main class="login">
    <form class="card" @submit.prevent="submit">
      <img src="/logo.png" alt="金达莱出行" />
      <h1>金达莱出行</h1>
      <p>运营管理后台</p>
      <label>管理员账号<t-input v-model="username" size="large" placeholder="请输入账号" /></label>
      <label>密码<t-input v-model="password" type="password" size="large" placeholder="请输入密码" /></label>
      <t-button block type="submit" size="large" :loading="busy">登录</t-button>
    </form>
  </main>
</template>
